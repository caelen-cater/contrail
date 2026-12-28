import type { LimitName } from "./host.ts";

export interface Rate {
  readonly limit: number;
  /** Seconds. */
  readonly per: number;
}

export interface EnvelopeRate {
  readonly perSecond: number;
  readonly burst: number;
}

export interface Limits {
  readonly rates: Readonly<Record<LimitName, Rate>>;
  /** Envelopes a second for one socket, and how many at once. */
  readonly sender: EnvelopeRate;
  /** A receiver answers everybody in the room, so the same change costs it one envelope for each of them. */
  readonly receiver: EnvelopeRate;
  /** Signed-in senders in one room, sockets of one sender in it, and sockets that have not signed in. */
  readonly roomSockets: number;
  readonly senderSockets: number;
  readonly pendingSockets: number;
}

/** One use of the limit `traffic` is this many envelopes, so that a limit kept elsewhere is seldom asked. */
export const TRAFFIC_UNIT = 100;

/**
 * The rates PROTOCOL.md section 16 promises to clients. A relay may allow more,
 * but for all except the numbers of sockets not more than ten times as much.
 */
export const LIMIT_FLOOR: Limits = {
  rates: {
    opens: { limit: 60, per: 60 },
    lookups: { limit: 60, per: 60 },
    pakes: { limit: 60, per: 3600 },
    codes: { limit: 30, per: 600 },
    turns: { limit: 10, per: 60 },
    addressCodes: { limit: 150, per: 600 },
    traffic: { limit: 5_000, per: 3600 },
  },
  sender: { perSecond: 50, burst: 200 },
  receiver: { perSecond: 250, burst: 1000 },
  roomSockets: 64,
  senderSockets: 8,
  pendingSockets: 64,
};

/** Room for a school class behind one address, with everybody retrying. */
export const DEFAULT_LIMITS: Limits = {
  rates: {
    opens: { limit: 300, per: 60 },
    lookups: { limit: 120, per: 60 },
    pakes: { limit: 120, per: 3600 },
    codes: { limit: 60, per: 600 },
    turns: { limit: 30, per: 60 },
    addressCodes: { limit: 300, per: 600 },
    traffic: { limit: 10_000, per: 3600 },
  },
  sender: { perSecond: 100, burst: 400 },
  receiver: { perSecond: 500, burst: 2000 },
  roomSockets: 256,
  senderSockets: 16,
  pendingSockets: 256,
};

export interface RelayConfig {
  /** Name and version, for `/.well-known/contrail`. */
  readonly software: string;
  /** The host values this relay goes by (PROTOCOL.md section 5.1), the main one first. */
  readonly names: readonly string[];
  /**
   * Used only when `names` is empty: whether to accept the `Host` a client asked
   * for as a name of this relay. That is for development and closed networks.
   */
  readonly acceptHost: (host: string) => boolean;
  /** The longest time between keepalives, in seconds. */
  readonly ping: number;
  readonly limits: Limits;
}

export const DEFAULT_PING = 30;
export const TOKEN_TTL = 3600;
export const TURN_TTL = 3600;
export const CODE_TTL = 600;
export const CODE_REST = 600;
