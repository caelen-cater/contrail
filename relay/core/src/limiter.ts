import type { Rate } from "./config.ts";
import type { Clock, LimitName, RateLimiter } from "./host.ts";

export interface Bucket {
  readonly level: number;
  readonly at: number;
}

/** What is in a bucket by now. A new one is full. */
export function levelOf(bucket: Bucket | undefined, capacity: number, perSecond: number, now: number): number {
  return bucket ? Math.min(capacity, bucket.level + (Math.max(0, now - bucket.at) / 1000) * perSecond) : capacity;
}

/**
 * A token bucket. A client that never goes over `capacity` in any stretch of
 * `capacity / perSecond` seconds is never refused.
 */
export function drain(bucket: Bucket | undefined, capacity: number, perSecond: number, now: number): Bucket & { ok: boolean } {
  const level = levelOf(bucket, capacity, perSecond, now);
  return level >= 1 ? { ok: true, level: level - 1, at: now } : { ok: false, level, at: now };
}

/** Keeps its counts in memory. Good for one process, or for one Durable Object. */
export class MemoryLimiter implements RateLimiter {
  readonly #buckets = new Map<string, Bucket>();

  constructor(
    private readonly rates: Readonly<Record<LimitName, Rate>>,
    private readonly clock: Clock,
    private readonly maxClients = 100_000,
  ) {}

  take(limit: LimitName, key: string): number {
    const rate = this.rates[limit];
    const perSecond = rate.limit / rate.per;
    const name = `${limit} ${key}`;
    const { ok, level, at } = drain(this.#buckets.get(name), rate.limit, perSecond, this.clock.ticks());
    // Deleting first moves the entry to the end, so the oldest are the least used.
    this.#buckets.delete(name);
    this.#buckets.set(name, { level, at });
    if (this.#buckets.size > this.maxClients) this.#shrink();
    return ok ? 0 : Math.max(1, Math.ceil((1 - level) / perSecond));
  }

  /** Forgets clients whose bucket has filled up again. */
  sweep(): void {
    const now = this.clock.ticks();
    for (const [name, bucket] of this.#buckets) {
      const { limit, per } = this.rates[name.slice(0, name.indexOf(" ")) as LimitName];
      if (levelOf(bucket, limit, limit / per, now) >= limit) this.#buckets.delete(name);
    }
  }

  get size(): number {
    return this.#buckets.size;
  }

  #shrink(): void {
    this.sweep();
    let excess = this.#buckets.size - Math.floor(this.maxClients * 0.9);
    for (const name of this.#buckets.keys()) {
      if (excess-- <= 0) break;
      this.#buckets.delete(name);
    }
  }
}
