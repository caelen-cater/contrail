/**
 * What the relay needs from the machine it runs on. An adapter implements these
 * once, for Bun or for Cloudflare Workers and Durable Objects.
 */

import type { Attachment } from "./room.ts";

export type MaybePromise<T> = T | Promise<T>;

export interface Clock {
  /** Unix milliseconds. For anything a peer or another server also reads. */
  now(): number;
  /**
   * Milliseconds for measuring how long something took. It should not jump when
   * the wall clock is set. It has to go on counting as long as a socket can stay
   * open, so a Durable Object uses `Date.now()`: it can sleep in between.
   */
  ticks(): number;
}

/**
 * One device socket. The adapter answers the text frame `ping` with `pong` by
 * itself and never passes it on, so that a sleeping room is not woken for it.
 */
export interface Socket {
  /**
   * Everything the room remembers about this socket. Reading gives what was last
   * written, also after the process was replaced (`serializeAttachment`). Under 1 KB.
   */
  attachment: Attachment;
  /** `Clock.ticks()` of the last answered `ping`, or null. */
  readonly lastPing: number | null;
  /** Bytes that were sent and that the network has not taken yet. */
  readonly backlog: number;
  /** Never throws. A frame for a socket that is going away is dropped. */
  send(frame: Uint8Array): void;
  /** Never throws, also when the socket is closed already. */
  close(code: number, reason: string): void;
}

/** What a room remembers when nobody's socket could hold it. */
export interface RoomState {
  /** `Clock.ticks()` when the receiver left, while senders have not been told yet. */
  readonly receiverLeft?: number;
}

export interface RoomHost {
  /** Every open socket of this room. May still include ones that `close` was called on. */
  sockets(): Iterable<Socket>;
  /** Has to survive as long as the sockets do. */
  state: RoomState;
  /**
   * Calls `Room.alarm()` at `ticks` or soon after. There is one alarm for a room:
   * when one is already set for an earlier time, that one stays.
   */
  wakeBy(ticks: number): void;
}

/**
 * What is counted: `codes` and `turns` for each device, everything else for each
 * client address. `addressCodes` are new codes too, and one of `traffic` is
 * `TRAFFIC_UNIT` envelopes.
 */
export type LimitName = "opens" | "lookups" | "pakes" | "codes" | "turns" | "addressCodes" | "traffic";

export interface RateLimiter {
  /** Counts one use. 0 when it is allowed, otherwise the seconds until the next one is. */
  take(limit: LimitName, key: string): MaybePromise<number>;
}

export interface CodeGrant {
  readonly code: string;
  /** Seconds. */
  readonly ttl: number;
}

/** The public halves of typed codes. Every method is one atomic step. */
export interface CodeStore {
  /** The code the device ends up with if it asks to keep `code`, or null when that takes a new one. */
  keep(device: string, code: string): MaybePromise<CodeGrant | null>;
  /** A new code. Without `replace`, only if the device has none. */
  pick(device: string, replace: boolean): MaybePromise<CodeGrant>;
  resolve(code: string): MaybePromise<string | null>;
  /** Characters in the longest public half in use, or in the next one to be picked if there is none. */
  longest(): MaybePromise<number>;
}

export interface IceServer {
  readonly urls: readonly string[];
  readonly username?: string;
  readonly credential?: string;
}

export interface TurnGrant {
  readonly iceServers: readonly IceServer[];
  /** Seconds, at most 3600. */
  readonly ttl: number;
}

export interface TurnProvider {
  /** Whether there is a TURN server behind this, and not STUN alone. Only then does the relay say that it has one. */
  readonly hasServer: boolean;
  /**
   * An empty list is a valid answer, for example when a budget is used up.
   * `client` is what rate limits count the client as, for a provider that has one.
   */
  issue(device: string, client: string): MaybePromise<TurnGrant>;
}

export interface Assets {
  /** A file of the web sender by its absolute path, or null. It sets the content type and handles `If-None-Match`. */
  get(path: string, request: Request): MaybePromise<Response | null>;
}

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Readonly<Record<string, string | number | boolean | undefined>>;

/** Nothing the core logs holds a code, a token, an address or a whole device ID. */
export type Log = (level: LogLevel, event: string, fields?: LogFields) => void;
