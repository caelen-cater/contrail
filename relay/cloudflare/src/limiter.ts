import { DurableObject } from "cloudflare:workers";
import { drain, levelOf, LIMIT_FLOOR, type Bucket, type LimitName, type Rate, type RateLimiter } from "@contrail/relay-core";
import { clock, LIMITS, type Env } from "./env.ts";

/**
 * `sockets` are the open ones of an address. Each gives its place back when it closes. Should that ever go wrong,
 * the place is free again a day later at most, so nobody has to clear up.
 */
const RATES = { ...LIMITS.rates, sockets: { limit: 1_000, per: 86_400 } } satisfies Record<string, Rate>;
type Counted = keyof typeof RATES;
type Buckets = Partial<Record<Counted, Bucket>>;

const perSecond = (name: Counted) => RATES[name].limit / RATES[name].per;

/**
 * How many uses may go unwritten. Every row costs, and an object that nobody asks
 * for 10 seconds forgets what it has not written. Even someone who waits for that
 * each time stays well below the ten times that section 16 of the protocol allows.
 */
const unwritten = (name: Counted) => {
  if (name === "sockets") return 0;
  const { limit, per } = RATES[name];
  return Math.floor((((LIMIT_FLOOR.rates[name].limit * 10 - limit) / per) * 10) / 2);
};

/** Counts what one client address, or one device, may do in a while. */
export class ContrailLimiter extends DurableObject<Env> {
  #buckets: Buckets = this.ctx.storage.kv.get<Buckets>("buckets") ?? {};

  /** Counts one use. One of `opens` is also one of `sockets`. */
  async take(name: LimitName): Promise<number> {
    const wait = this.#use(name) || (name === "opens" ? this.#use("sockets") : 0);
    if (wait === 0) await this.#write(name === "opens" ? "sockets" : name);
    return wait;
  }

  /** A socket has closed. */
  async give(): Promise<void> {
    const at = clock.ticks();
    const { limit } = RATES.sockets;
    const level = Math.min(limit, levelOf(this.#buckets.sockets, limit, perSecond("sockets"), at) + 1);
    this.#buckets.sockets = { level, at };
    await this.#write("sockets");
  }

  /** No new sockets for an hour. */
  async ban(): Promise<void> {
    this.#buckets.opens = { level: -3600 * perSecond("opens"), at: clock.ticks() };
    await this.#write("opens");
  }

  /** Leaves nothing behind once every bucket is full again. */
  override async alarm(): Promise<void> {
    const fullAt = this.#fullAt();
    if (fullAt > clock.ticks()) return this.ctx.storage.setAlarm(fullAt);
    this.#buckets = {};
    await this.ctx.storage.deleteAll();
  }

  #use(name: Counted): number {
    const { ok, level, at } = drain(this.#buckets[name], RATES[name].limit, perSecond(name), clock.ticks());
    this.#buckets[name] = { level, at };
    return ok ? 0 : Math.max(1, Math.ceil((1 - level) / perSecond(name)));
  }

  async #write(name: Counted): Promise<void> {
    if (RATES[name].limit - this.#buckets[name]!.level <= unwritten(name)) return;
    this.ctx.storage.kv.put("buckets", this.#buckets);
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(this.#fullAt());
  }

  #fullAt(): number {
    const times = Object.entries(this.#buckets).map(([name, { level, at }]) => {
      const counted = name as Counted;
      return at + ((RATES[counted].limit - level) / perSecond(counted)) * 1000;
    });
    return Math.ceil(Math.max(0, ...times));
  }
}

/** Stands for a client address or a device ID wherever something is kept. The two cannot be mixed up. */
export function numberOf({ CONTRAIL_LIMITERS: limiters }: Env, key: string): string {
  return limiters.idFromName(key).toString();
}

const isNumber = (key: string) => /^[0-9a-f]{64}$/.test(key);

function counterOf(env: Env, key: string): DurableObjectStub<ContrailLimiter> {
  const { CONTRAIL_LIMITERS: limiters } = env;
  return limiters.get(limiters.idFromString(isNumber(key) ? key : numberOf(env, key)));
}

/** Until when somebody was refused something. Every question costs, and a flood would ask with every step. */
const refusals = new Map<string, number>();
const MOST_REFUSALS = 10_000;

/** The keys are addresses, device IDs, or the numbers that stand for them. */
export function limiters(env: Env): RateLimiter {
  return {
    take(name, key) {
      const what = `${name} ${isNumber(key) ? key : numberOf(env, key)}`;
      const left = (refusals.get(what) ?? 0) - clock.ticks();
      if (left > 0) return Math.ceil(left / 1000);
      return counterOf(env, key).take(name).then((wait) => {
        refusals.delete(what);
        if (wait > 0) refusals.set(what, clock.ticks() + wait * 1000);
        if (refusals.size > MOST_REFUSALS) refusals.delete(refusals.keys().next().value!);
        return wait;
      });
    },
  };
}

export async function ban(env: Env, client: string): Promise<void> {
  await counterOf(env, client).ban();
}

/** The socket of this client has closed. If that gets lost, its place is free again a day later. */
export async function giveBack(env: Env, client: string): Promise<void> {
  await counterOf(env, client).give().catch(() => {});
}
