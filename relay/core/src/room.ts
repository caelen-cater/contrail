import { isBytes, type CborInput } from "./cbor.ts";
import { TRAFFIC_UNIT, type RelayConfig } from "./config.ts";
import { MAX_ENVELOPE, PROTOCOLS, readEnvelope, readMap, relayEnvelope, type Envelope } from "./envelope.ts";
import type { Clock, LimitName, Log, MaybePromise, RateLimiter, RoomHost, Socket } from "./host.ts";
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
/** Bytes that may wait in memory for one socket, on their way in or out. 16 of the largest envelopes. */
const MAX_BACKLOG = 16 * MAX_ENVELOPE;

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
  /** Tells this socket from every other one. */
  readonly tag: string;
  readonly nonce: Uint8Array;
  readonly at: number;
  readonly seq: number;
}

interface SignedIn {
  readonly state: "in";
  readonly tag: string;
  readonly room: string;
  readonly client: string;
  readonly id: string;
  readonly role: Role;
  /** `Clock.ticks()` of the sign-in. */
  readonly at: number;
  /** Counts the envelopes the relay itself has written to this socket. */
  readonly seq: number;
  readonly bucket: Bucket;
  /** Envelopes that have arrived here. */
  readonly received: number;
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

/** Frames of one socket that wait for a limit kept elsewhere, so that their order holds. */
interface Queue {
  readonly bytes: number;
  readonly last: Promise<void>;
}

/**
 * One receiver and its senders (PROTOCOL.md section 5.2). The room itself holds
 * no state that matters: everything is in the sockets' attachments and in
 * `RoomHost.state`, so an adapter may drop the object and make another whenever
 * no call is under way.
 */
export class Room {
  /** By the socket's tag. One queue for the room would let any sender hold up all the others. */
  readonly #queues = new Map<string, Queue>();

  constructor(
    private readonly host: RoomHost,
    private readonly deps: RoomDeps,
  ) {}

  open(socket: Socket, admission: Admission): void {
    const { clock, config } = this.deps;
    const at = clock.ticks();
    const nonce = crypto.getRandomValues(new Uint8Array(32));
    socket.attachment = { state: "new", tag: crypto.randomUUID(), ...admission, nonce, at, seq: 0 };
    // Refusing the newcomer instead would let anyone lock a receiver out of its own room.
    const pending = this.#all("new");
    if (pending.length > config.limits.pendingSockets) {
      this.#drop(largestCrowd(pending)[0]!.socket, CLOSE.tooMany, "too many sockets");
    }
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
    const info = socket.attachment;
    if (info.state === "gone") return;
    if (info.state === "new" || typeof data === "string") return this.#inTurn(info.tag, 0, () => this.#handle(socket, data, false));

    // Counted on arrival. Counted after a wait, a flood would be forgiven while it waits.
    const { clock, config } = this.deps;
    const { burst, perSecond } = config.limits[info.role];
    const bucket = drain(info.bucket, burst, perSecond, clock.ticks());
    if (!bucket.ok) return this.#drop(socket, CLOSE.tooMany, "too many envelopes");
    if (data.length > MAX_ENVELOPE) return this.#drop(socket, CLOSE.tooLarge, "envelope too large");
    const waiting = this.#queues.get(info.tag)?.bytes ?? 0;
    if (waiting + data.length > MAX_BACKLOG) return this.#drop(socket, CLOSE.tooMany, "too much at once");
    const received = info.received + 1;
    socket.attachment = { ...info, received, bucket: { level: bucket.level, at: bucket.at } };
    return this.#inTurn(info.tag, data.length, () => this.#handle(socket, data, received % TRAFFIC_UNIT === 0));
  }

  /**
   * The socket closed or failed. What it sent before that still arrives. Calling
   * it twice, or after the relay closed the socket itself, is fine. If the platform
   * leaves it to the program to answer a Close frame, as Durable Objects do, the
   * adapter does that right after this call.
   */
  closed(socket: Socket): MaybePromise<void> {
    const { attachment } = socket;
    if (attachment.state === "gone") return;
    return this.#inTurn(attachment.tag, 0, () => {
      const info = socket.attachment;
      socket.attachment = GONE;
      if (info.state === "in") this.#left(info);
    });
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

    if (role === "sender" && !this.#makeRoom(id, info.client)) {
      log("warn", "room_full", { device: short(id) });
      return this.#drop(socket, CLOSE.tooMany, "too many sockets in this room");
    }
    const others = this.#all("in");
    const receivers = others.filter((other) => other.info.role === "receiver");
    const senders = others.filter((other) => other.info.role === "sender");
    const known = senders.some((other) => other.info.id === id);

    for (const { socket: old } of receivers) {
      if (role === "receiver") this.#close(old, CLOSE.replaced, "another receiver signed in with this identity");
    }
    const wasOnline = receivers.length > 0 || this.host.state.receiverLeft !== undefined;
    if (role === "receiver" && this.host.state.receiverLeft !== undefined) this.host.state = {};

    socket.attachment = {
      state: "in",
      tag: info.tag,
      room,
      client: info.client,
      id,
      role,
      at: now,
      seq: info.seq,
      bucket: { level: config.limits[role].burst, at: now },
      received: 0,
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

  /**
   * Whether one more socket of this sender may stay. In a full room, the address
   * with the most seats gives one up to an address that has fewer. Otherwise
   * anyone who knows a receiver's ID could take all of them and keep them.
   */
  #makeRoom(id: string, client: string): boolean {
    const { roomSockets, senderSockets } = this.deps.config.limits;
    const senders = this.#all("in").filter(({ info }) => info.role === "sender");
    if (senders.filter(({ info }) => info.id === id).length >= senderSockets) return false;
    if (senders.length < roomSockets) return true;
    const crowd = largestCrowd(senders);
    if (senders.filter(({ info }) => info.client === client).length >= crowd.length) return false;
    this.#drop(crowd[0]!.socket, CLOSE.tooMany, "the room is full, and most of it is from this address");
    return true;
  }

  // -------------------------------------------------------------- routing

  #handle(socket: Socket, data: string | Uint8Array, countsForAddress: boolean): MaybePromise<void> {
    const info = socket.attachment;
    if (info.state === "gone") return;
    if (typeof data === "string") return this.#drop(socket, CLOSE.badRequest, "unexpected text frame");
    if (info.state === "new") return this.#signIn(socket, info, data);
    if (!countsForAddress) return this.#route(socket, info, data);
    return this.#ask("traffic", info.client, (wait) => {
      if (socket.attachment.state !== "in") return;
      if (wait) return this.#drop(socket, CLOSE.tooMany, "too many envelopes from this address");
      return this.#route(socket, info, data);
    });
  }

  #route(socket: Socket, info: SignedIn, data: Uint8Array): MaybePromise<void> {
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
      return this.#ask("pakes", info.client, (wait) => {
        if (socket.attachment.state !== "in") return;
        if (wait === null) return this.#refuse(socket, envelope, "internal", "the relay could not count this, try again");
        if (wait > 0) return this.#refuse(socket, envelope, "rate_limited", `too many codes tried from here, wait ${wait} seconds`);
        this.#forward(socket, envelope, data);
      });
    }
    this.#forward(socket, envelope, data);
  }

  /** Counts one use, and goes on with the seconds to wait, 0 if there are none, or null when nobody could say. */
  #ask(limit: LimitName, client: string, next: (wait: number | null) => MaybePromise<void>): MaybePromise<void> {
    const wait = this.deps.limiter.take(limit, client);
    if (typeof wait === "number") return next(wait);
    return wait.then(next, (error: unknown) => {
      this.deps.log("error", "limit_unknown", { limit, error: String(error) });
      return next(null);
    });
  }

  #forward(socket: Socket, envelope: Envelope, frame: Uint8Array): void {
    const addressees = this.#all("in").filter((other) => other.info.id === envelope.to);
    if (addressees.length === 0) return this.#refuse(socket, envelope, "peer_offline", "the addressee is not in the room");
    for (const addressee of addressees) this.#send(addressee.socket, frame);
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
    this.#send(socket, relayEnvelope(info.state === "in" ? info.id : info.room, type, info.seq, body));
  }

  #send(socket: Socket, frame: Uint8Array): void {
    socket.send(frame);
    if (socket.backlog > MAX_BACKLOG) this.#drop(socket, CLOSE.tooMany, "does not read what it is sent");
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

  /** Does the work at once, or after what this socket is still waiting for. */
  #inTurn(tag: string, bytes: number, work: () => MaybePromise<void>): MaybePromise<void> {
    const queue = this.#queues.get(tag);
    const done = queue ? queue.last.then(work) : work();
    if (done === undefined) return;
    const last = done.catch((error: unknown) => {
      this.deps.log("error", "room_failed", { error: String(error) });
    });
    this.#queues.set(tag, { bytes: (queue?.bytes ?? 0) + bytes, last });
    return last.then(() => {
      if (this.#queues.get(tag)?.last === last) this.#queues.delete(tag);
    });
  }
}

interface Seat {
  readonly socket: Socket;
  readonly info: NewSocket | SignedIn;
}

/** The sockets of the address that has the most of these, the oldest first. Between equals, the one that came first. */
function largestCrowd(seats: readonly Seat[]): readonly Seat[] {
  const crowds = Map.groupBy(seats.toSorted((a, b) => a.info.at - b.info.at), ({ info }) => info.client);
  return [...crowds.values()].reduce((most, some) => (some.length > most.length ? some : most));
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
