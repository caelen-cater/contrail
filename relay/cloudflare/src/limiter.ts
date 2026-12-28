import { DurableObject } from "cloudflare:workers";
import { drain, LIMIT_FLOOR, type Bucket, type LimitName, type RateLimiter } from "@contrail/relay-core";
import { clock, LIMITS, type Env } from "./env.ts";

type Buckets = Partial<Record<LimitName, Bucket>>;

const perSecond = (name: LimitName) => LIMITS.rates[name].limit / LIMITS.rates[name].per;

/**
 * How many uses may go unwritten. Every row costs, and an object that nobody asks
 * for 10 seconds forgets what it has not written. Even someone who waits for that
 * each time stays well below the ten times that section 16 of the protocol allows.
 */
const unwritten = (name: LimitName) => {
  const { limit, per } = LIMITS.rates[name];
  return Math.floor((((LIMIT_FLOOR.rates[name].limit * 10 - limit) / per) * 10) / 2);
};

/** Counts what one client address, or one device, may do in a while. */
export class ContrailLimiter extends DurableObject<Env> {
  #buckets: Buckets | null = null;

  async take(name: LimitName): Promise<number> {
    const capacity = LIMITS.rates[name].limit;
    this.#buckets ??= this.ctx.storage.kv.get<Buckets>("buckets") ?? {};
    const { ok, level, at } = drain(this.#buckets[name], capacity, perSecond(name), clock.ticks());
    this.#buckets[name] = { level, at };
    if (!ok) return Math.max(1, Math.ceil((1 - level) / perSecond(name)));
    if (capacity - level > unwritten(name)) {
      this.ctx.storage.kv.put("buckets", this.#buckets);
      if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(this.#fullAt());
    }
    return 0;
  }

  /** Leaves nothing behind once every bucket is full again. */
  override async alarm(): Promise<void> {
    this.#buckets ??= this.ctx.storage.kv.get<Buckets>("buckets") ?? {};
    const fullAt = this.#fullAt();
    if (fullAt > clock.ticks()) return this.ctx.storage.setAlarm(fullAt);
    this.#buckets = null;
    await this.ctx.storage.deleteAll();
  }

  #fullAt(): number {
    const times = Object.entries(this.#buckets ?? {}).map(([name, { level, at }]) => {
      const limit = name as LimitName;
      return at + ((LIMITS.rates[limit].limit - level) / perSecond(limit)) * 1000;
    });
    return Math.ceil(Math.max(0, ...times));
  }
}

/** The key is a client address or a device ID. The two cannot be mixed up. */
export function limiters({ CONTRAIL_LIMITERS: limiters }: Env): RateLimiter {
  return {
    take(name, key) {
      // Going through the ID leaves the name behind: no address is kept anywhere.
      const id = limiters.idFromString(limiters.idFromName(key).toString());
      return limiters.get(id).take(name);
    },
  };
}
