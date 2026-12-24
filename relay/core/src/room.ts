import { isBytes, type CborInput } from "./cbor.ts";
import type { RelayConfig } from "./config.ts";
import { MAX_ENVELOPE, PROTOCOLS, readEnvelope, readMap, relayEnvelope, type Envelope } from "./envelope.ts";
import type { Clock, Log, MaybePromise, RateLimiter, RoomHost, Socket } from "./host.ts";
import { deviceIdOf, verifySignIn, type Role } from "./identity.ts";
import { drain, type Bucket } from "./limiter.ts";
import type { Tokens } from "./tokens.ts";

export const CLOSE = {
  goingAway: 1001,
  badRequest: 4000,
  replaced: 4001,
  timedOut: 4002,
  signInFailed: 4003,
  tooMany: 4008,
  tooLarge: 4009,
} as const;

const SIGN_IN_MS = 10_000;
const ABSENCE_MS = 2_000;

/** What `/v1/ws` found out about a request before the upgrade. Plain data, so it can cross to another server. */
export interface Admission {
  readonly room: string;
  /** The host value the client asked for, or null when there was none that makes sense. */
  readonly host: string | null;
  /** What rate limits count the client as. */
  readonly client: string;
}

interface NewSocket extends Admission {
  readonly state: "new";
  readonly nonce: Uint8Array;
  readonly at: number;
  readonly seq: number;
}

interface SignedIn {
  readonly state: "in";
  readonly room: string;
  readonly client: string;
  readonly id: string;
  readonly role: Role;
  /** `Clock.ticks()` of the sign-in. */
  readonly at: number;
  /** Counts the envelopes the relay itself has written to this socket. */
  readonly seq: number;
  readonly bucket: Bucket;
}

/** On its way out. The relay has decided to close it, or has seen it close. */
interface Gone {
  readonly state: "gone";
}

export type Attachment = NewSocket | SignedIn | Gone;

const GONE: Gone = { state: "gone" };

export interface RoomDeps {
  readonly config: RelayConfig;
  readonly clock: Clock;
  readonly limiter: RateLimiter;
  readonly tokens: Tokens;
  readonly log: Log;
}

type Body = { readonly [key: string]: CborInput };

/**
 * One receiver and its senders (PROTOCOL.md section 5.2). The room itself holds
 * no state that matters: everything is in the sockets' attachments and in
 * `RoomHost.state`, so an adapter may drop the object and make another whenever
 * no call is under way.
 */
export class Room {
  /** Frames that wait for a rate limit kept elsewhere, so that the order of frames holds. */
  #waiting: Promise<void> | null = null;

  constructor(
    private readonly host: RoomHost,
    private readonly deps: RoomDeps,
  ) {}

  open(socket: Socket, admission: Admission): void {
    const { clock, config } = this.deps;
    const at = clock.ticks();
    const pending = this.#all("new");
    const nonce = crypto.getRandomValues(new Uint8Array(32));
    socket.attachment = { state: "new", ...admission, nonce, at, seq: 0 };
    // A newcomer pushes out the socket that has waited longest. Refusing it
    // instead would let anyone lock a receiver out of its own room.
    const excess = pending.length + 1 - config.limits.pendingSockets;
    pending
      .sort((a, b) => a.info.at - b.info.at)
      .slice(0, Math.max(0, excess))
      .forEach(({ socket: oldest }) => this.#drop(oldest, CLOSE.tooMany, "too many sockets"));
    this.#tell(socket, "relay.challenge", {
      nonce,
      host: relayName(config, admission.host) ?? admission.host ?? "",
      time: clock.now(),
      proto: PROTOCOLS,
    });
    this.host.wakeBy(at + SIGN_IN_MS);
  }

  /** Everything but `ping`. The promise matters only to a host that has to be told when work is finished. */
  message(socket: Socket, data: string | Uint8Array): MaybePromise<void> {
    const work = this.#waiting ? this.#waiting.then(() => this.#handle(socket, data)) : this.#handle(socket, data);
    return work === undefined ? undefined : this.#wait(work);
  }

  /**
   * The socket closed or failed. Calling it twice, or after the relay closed the
   * socket itself, is fine. If the platform leaves it to the program to answer a
   * Close frame, as Durable Objects do, the adapter does that afterwards.
   */
  closed(socket: Socket): void {
    const info = socket.attachment;
    socket.attachment = GONE;
    if (info.state === "in") this.#left(info);
  }

  alarm(): void {
    const now = this.deps.clock.ticks();
    const interval = this.deps.config.ping * 1000;
    let next = Infinity;

    const { receiverLeft } = this.host.state;
    if (receiverLeft !== undefined) {
      if (now >= receiverLeft + ABSENCE_MS) {
        this.host.state = {};
        for (const { socket, info } of this.#all("in")) {
          if (info.role === "sender") this.#tell(socket, "relay.peer", { id: info.room, online: false });
        }
      } else {
        next = receiverLeft + ABSENCE_MS;
      }
    }

    for (const { socket, info } of this.#all("new")) {
      if (now >= info.at + SIGN_IN_MS) this.#drop(socket, CLOSE.timedOut, "no sign-in within 10 seconds");
      else next = Math.min(next, info.at + SIGN_IN_MS);
    }
    for (const { socket, info } of this.#all("in")) {
      const last = Math.max(info.at, socket.lastPing ?? 0);
      if (now >= last + interval * 3) this.#drop(socket, CLOSE.timedOut, "no ping");
      else next = Math.min(next, last + interval * 3.5);
    }
    if (next !== Infinity) this.host.wakeBy(next);
  }

  // -------------------------------------------------------------- signing in

  #signIn(socket: Socket, info: NewSocket, frame: Uint8Array): void {
    const { clock, config, log, tokens } = this.deps;
    const now = clock.ticks();
    if (now >= info.at + SIGN_IN_MS) return this.#drop(socket, CLOSE.timedOut, "no sign-in within 10 seconds");

    const envelope = frame.length <= MAX_ENVELOPE ? readEnvelope(frame) : null;
    const auth = envelope?.to === "relay" && envelope.type === "relay.auth" && envelope.v === 1 ? readAuth(envelope) : null;
    if (!envelope || !auth) return this.#drop(socket, CLOSE.badRequest, "expected relay.auth");

    const { room, nonce } = info;
    const { key, role, host, sig } = auth;
    const id = deviceIdOf(key);
    const refuse = (reason: string) => {
      log("warn", "sign_in_refused", { reason, role, device: short(id), app: auth.app, dialled: host.slice(0, 100) });
      this.#drop(socket, CLOSE.signInFailed, reason);
    };
    if (!relayAnswersTo(config, host, info.host)) return refuse("this relay does not go by that host");
    if (envelope.from !== id) return refuse("from is not the device ID of key");
    if ((role === "receiver") !== (id === room)) return refuse("role does not fit the room");
    if (!verifySignIn(sig, { host, room, role, nonce }, key)) return refuse("bad signature");

    const others = this.#all("in");
    const receivers = others.filter((other) => other.info.role === "receiver");
    const senders = others.filter((other) => other.info.role === "sender");
    const known = senders.some((other) => other.info.id === id);
    if (role === "sender") {
      const { roomSockets, senderSockets } = config.limits;
      if (senders.length >= roomSockets || senders.filter((other) => other.info.id === id).length >= senderSockets) {
        log("warn", "room_full", { device: short(id), sockets: senders.length });
        return this.#drop(socket, CLOSE.tooMany, "too many sockets in this room");
      }
    }

    for (const { socket: old } of receivers) {
      if (role === "receiver") this.#close(old, CLOSE.replaced, "another receiver signed in with this identity");
    }
    const wasOnline = receivers.length > 0 || this.host.state.receiverLeft !== undefined;
    if (role === "receiver" && this.host.state.receiverLeft !== undefined) this.host.state = {};

    socket.attachment = {
      state: "in",
      room,
      client: info.client,
      id,
      role,
      at: now,
      seq: info.seq,
      bucket: { level: config.limits[role].burst, at: now },
    };
    this.#tell(socket, "relay.ready", {
      id,
      online: role === "receiver" || wasOnline,
      peers: role === "receiver" ? [...new Set(senders.map((other) => other.info.id))] : undefined,
      ...tokens.issue({ id, role, room }),
      ping: config.ping,
    });
    log("info", "signed_in", { role, device: short(id), room: short(room), app: auth.app });

    if (role === "receiver" && !wasOnline) {
      for (const sender of senders) this.#tell(sender.socket, "relay.peer", { id, online: true });
    } else if (role === "sender" && !known) {
      for (const receiver of receivers) this.#tell(receiver.socket, "relay.peer", { id, online: true });
    }
    this.host.wakeBy(now + config.ping * 3500);
  }

  // -------------------------------------------------------------- routing

  #handle(socket: Socket, data: string | Uint8Array): MaybePromise<void> {
    const info = socket.attachment;
    if (info.state === "gone") return;
    if (typeof data === "string") return this.#drop(socket, CLOSE.badRequest, "unexpected text frame");
    if (info.state === "new") return this.#signIn(socket, info, data);

    const { clock, config, limiter } = this.deps;
    const { burst, perSecond } = config.limits[info.role];
    const bucket = drain(info.bucket, burst, perSecond, clock.ticks());
    if (!bucket.ok) return this.#drop(socket, CLOSE.tooMany, "too many envelopes");
    socket.attachment = { ...info, bucket: { level: bucket.level, at: bucket.at } };

    if (data.length > MAX_ENVELOPE) return this.#drop(socket, CLOSE.tooLarge, "envelope too large");
    const envelope = readEnvelope(data);
    if (!envelope) return this.#drop(socket, CLOSE.badRequest, "not an envelope");

    if (envelope.from !== info.id) return this.#refuse(socket, envelope, "not_allowed", "from is not this device");
    if (envelope.to === "relay") {
      if (envelope.type === "relay.token") this.#tell(socket, "relay.token", { ...this.deps.tokens.issue(info) });
      return;
    }
    if (envelope.type.startsWith("relay.")) {
      return this.#refuse(socket, envelope, "not_allowed", "only the relay sends relay.* envelopes");
    }
    if ((info.role === "sender") !== (envelope.to === info.room)) {
      return this.#refuse(socket, envelope, "not_allowed", "envelopes go between a sender and the receiver of the room");
    }
    if (envelope.type === "pake.a" && info.role === "sender") {
      const wait = limiter.take("pakes", info.client);
      if (typeof wait === "number") return this.#forward(socket, envelope, data, wait);
      return wait.then((seconds) => this.#forward(socket, envelope, data, seconds));
    }
    this.#forward(socket, envelope, data, 0);
  }

  #forward(socket: Socket, envelope: Envelope, frame: Uint8Array, wait: number): void {
    if (socket.attachment.state !== "in") return;
    if (wait > 0) return this.#refuse(socket, envelope, "rate_limited", `too many codes tried from here, wait ${wait} seconds`);
    const addressees = this.#all("in").filter((other) => other.info.id === envelope.to);
    if (addressees.length === 0) return this.#refuse(socket, envelope, "peer_offline", "the addressee is not in the room");
    for (const addressee of addressees) addressee.socket.send(frame);
  }

  #refuse(socket: Socket, { to, seq, ch }: Envelope, code: string, message: string): void {
    // A real `to` is 20 characters. Cutting an absurd one keeps the answer within the size of an envelope.
    this.#tell(socket, "relay.error", { code, message, re: { to: to.slice(0, 256), seq, ch } });
  }

  // -------------------------------------------------------------- plumbing

  #all<S extends "new" | "in">(state: S) {
    const found: { socket: Socket; info: Extract<Attachment, { state: S }> }[] = [];
    for (const socket of this.host.sockets()) {
      const info = socket.attachment;
      if (info?.state === state) found.push({ socket, info: info as Extract<Attachment, { state: S }> });
    }
    return found;
  }

  #tell(socket: Socket, type: string, body: Body): void {
    const info = socket.attachment;
    if (info.state === "gone") return;
    socket.attachment = { ...info, seq: info.seq + 1 };
    socket.send(relayEnvelope(info.state === "in" ? info.id : info.room, type, info.seq, body));
  }

  /** Closes a socket and lets the others know that its device has left. */
  #drop(socket: Socket, code: number, reason: string): void {
    const info = socket.attachment;
    this.#close(socket, code, reason);
    if (info.state === "in") this.#left(info);
  }

  #close(socket: Socket, code: number, reason: string): void {
    const info = socket.attachment;
    socket.attachment = GONE;
    this.deps.log(code === CLOSE.timedOut || code === CLOSE.replaced ? "info" : "warn", "closed", {
      code,
      reason,
      device: info.state === "in" ? short(info.id) : undefined,
    });
    socket.close(code, reason);
  }

  #left(info: SignedIn): void {
    this.deps.log("info", "left", { role: info.role, device: short(info.id), room: short(info.room) });
    const others = this.#all("in");
    if (info.role === "receiver") {
      if (others.some((other) => other.info.role === "receiver")) return;
      const now = this.deps.clock.ticks();
      this.host.state = { receiverLeft: now };
      this.host.wakeBy(now + ABSENCE_MS);
    } else if (!others.some((other) => other.info.id === info.id)) {
      for (const { socket, info: other } of others) {
        if (other.role === "receiver") this.#tell(socket, "relay.peer", { id: info.id, online: false });
      }
    }
  }

  #wait(work: Promise<void>): Promise<void> {
    const settled = work.catch((error: unknown) => {
      this.deps.log("error", "room_failed", { error: String(error) });
    });
    this.#waiting = settled;
    void settled.then(() => {
      if (this.#waiting === settled) this.#waiting = null;
    });
    return settled;
  }
}

function readAuth({ body }: Envelope) {
  const map = readMap(body);
  const key = map?.get("key");
  const role = map?.get("role");
  const host = map?.get("host");
  const sig = map?.get("sig");
  const app = map?.get("app");
  if (!isBytes(key, 32) || !isBytes(sig, 64) || typeof host !== "string") return null;
  if (role !== "receiver" && role !== "sender") return null;
  if (app !== undefined && typeof app !== "string") return null;
  return { key, role: role as Role, host, sig, app: app?.replace(/\p{C}/gu, "").slice(0, 64) };
}

/** What this relay calls itself to a client that asked for `requested`. */
export function relayName({ names, acceptHost }: RelayConfig, requested: string | null): string | null {
  if (names.length > 0) return requested !== null && names.includes(requested) ? requested : names[0]!;
  return requested !== null && acceptHost(requested) ? requested : null;
}

function relayAnswersTo(config: RelayConfig, signed: string, requested: string | null): boolean {
  if (config.names.length > 0) return config.names.includes(signed);
  return signed === requested && config.acceptHost(signed);
}

/** Enough of a device ID to follow one device through a log. */
export function short(device: string): string {
  return device.slice(0, 6);
}
