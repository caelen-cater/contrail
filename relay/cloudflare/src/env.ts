import {
  DEFAULT_LIMITS,
  Tokens,
  TOKEN_TTL,
  type Clock,
  type Limits,
  type RelayConfig,
} from "@contrail/relay-core";
import manifest from "../package.json" with { type: "json" };
import type { ContrailLimiter } from "./limiter.ts";
import type { ContrailRegistry } from "./registry.ts";
import type { ContrailRoom } from "./room.ts";

declare global {
  namespace Cloudflare {
    interface Env {
      ASSETS: Fetcher;
      CONTRAIL_ROOMS: DurableObjectNamespace<ContrailRoom>;
      CONTRAIL_REGISTRY: DurableObjectNamespace<ContrailRegistry>;
      CONTRAIL_LIMITERS: DurableObjectNamespace<ContrailLimiter>;
      CONTRAIL_GUARD: RateLimit;

      HOSTS: string;
      LOG_LEVEL: string;
      SWITCHED_OFF: boolean | string;
      APPLE_APP_SITE_ASSOCIATION?: unknown;
      ANDROID_ASSET_LINKS?: unknown;
      /** For the measured traffic of TURN, which belongs to an account. */
      ACCOUNT_ID: string;
      STUN_URLS: string;
      TURN_API: string;
      TURN_ANALYTICS_API: string;
      TURN_CREDENTIALS_PER_DEVICE_AND_DAY: number;
      TURN_CREDENTIALS_PER_ADDRESS_AND_DAY: number;
      TURN_CREDENTIALS_PER_DAY: number;
      TURN_CREDENTIALS_PER_MONTH: number;
      TURN_GIGABYTES_PER_MONTH: number;

      /** Secrets. Only the first is needed. */
      TOKEN_SECRET?: string;
      TURN_KEY_ID?: string;
      TURN_KEY_API_TOKEN?: string;
      TURN_ANALYTICS_TOKEN?: string;
    }
  }
}

export type Env = Cloudflare.Env;

/** A Durable Object sleeps between two events, so nothing but the wall clock goes on counting. */
export const clock: Clock = { now: () => Date.now(), ticks: () => Date.now() };

/**
 * Twice as long as on a relay of one's own: every third interval wakes the room
 * to look for silent devices, and that is most of what an idle display costs.
 * Cloudflare drops a socket that has been quiet for 100 seconds, so not longer.
 */
const PING = 60;

/** Generous to a school behind one address, and close to what the protocol promises to a single socket. */
export const LIMITS: Limits = {
  rates: DEFAULT_LIMITS.rates,
  sender: { perSecond: 60, burst: 300 },
  receiver: { perSecond: 300, burst: 1200 },
  roomSockets: 64,
  senderSockets: 8,
  pendingSockets: 64,
};

export function relayConfig(env: Env): RelayConfig {
  return {
    software: `contrail-relay-cloudflare/${manifest.version}`,
    names: env.HOSTS.split(/[\s,]+/).filter((host) => host !== ""),
    acceptHost: (host) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host),
    ping: PING,
    limits: LIMITS,
  };
}

/** `--var SWITCHED_OFF:true` gives text, and wrangler.toml a boolean. */
export const isSwitchedOff = ({ SWITCHED_OFF }: Env): boolean => String(SWITCHED_OFF) === "true";

/** Cloudflare's analytics keep the names that objects are called by for 90 days. By its number, the same one has none. */
export function unnamed<T extends Rpc.DurableObjectBranded>(objects: DurableObjectNamespace<T>, name: string): DurableObjectStub<T> {
  return objects.get(objects.idFromString(objects.idFromName(name).toString()));
}

export function relayTokens({ TOKEN_SECRET }: Env): Tokens {
  if (!TOKEN_SECRET) throw new Error("TOKEN_SECRET is not set: wrangler secret put TOKEN_SECRET, or .dev.vars");
  return new Tokens(new TextEncoder().encode(TOKEN_SECRET), clock, TOKEN_TTL);
}
