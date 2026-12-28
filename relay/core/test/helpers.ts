import { ed25519 } from "@noble/curves/ed25519.js";
import {
  DEFAULT_LIMITS,
  decodeMap,
  deviceIdOf,
  encode,
  isBytes,
  MemoryLimiter,
  readEnvelope,
  Room,
  signInInput,
  Tokens,
  type Admission,
  type Attachment,
  type CborInput,
  type CborMap,
  type Clock,
  type Envelope,
  type Limits,
  type LogFields,
  type RateLimiter,
  type RelayConfig,
  type Role,
  type RoomHost,
  type RoomState,
  type Socket,
} from "../src/index.ts";

export class FakeClock implements Clock {
  /** The two clocks start far apart so that a mix-up shows. */
  constructor(
    public wall = 1_800_000_000_000,
    public elapsed = 5_000,
  ) {}
  now = () => this.wall;
  ticks = () => this.elapsed;
  advance(ms: number): void {
    this.wall += ms;
    this.elapsed += ms;
  }
}

export class Device {
  readonly secret = ed25519.utils.randomSecretKey();
  readonly key = ed25519.getPublicKey(this.secret);
  readonly id = deviceIdOf(this.key);
  sign(input: Uint8Array): Uint8Array {
    return ed25519.sign(input, this.secret);
  }
}

export function envelope(fields: {
  from: string;
  to: string;
  type?: string;
  seq?: number | bigint;
  v?: number;
  ch?: Uint8Array | undefined;
  body?: Uint8Array;
  [extra: string]: CborInput;
}): Uint8Array {
  return encode({ v: 1, type: "msg", seq: 0, ch: new Uint8Array(16).fill(7), body: new Uint8Array(3), ...fields });
}

/** Behaves like a hibernating socket: attachments are copies, and it lingers after `close`. */
export class FakeSocket implements Socket {
  #attachment: Attachment | null = null;
  readonly sent: Uint8Array[] = [];
  closedWith: { code: number; reason: string } | null = null;
  lastPing: number | null = null;
  /** Set by a test to a socket that does not read. */
  backlog = 0;

  get attachment(): Attachment {
    return structuredClone(this.#attachment) as Attachment;
  }
  set attachment(value: Attachment) {
    this.#attachment = structuredClone(value);
  }
  send(frame: Uint8Array): void {
    if (!this.closedWith) this.sent.push(frame.slice());
  }
  close(code: number, reason: string): void {
    this.closedWith ??= { code, reason };
  }

  /** Takes the frames that arrived since the last call. */
  take(): Uint8Array[] {
    return this.sent.splice(0);
  }
  /** The same, as relay envelopes. */
  read(): { envelope: Envelope; body: CborMap }[] {
    return this.take().map((frame) => {
      const parsed = readEnvelope(frame)!;
      return { envelope: parsed, body: decodeMap(parsed.body) };
    });
  }
  /** The same, in a form that is easy to compare. */
  told(): Record<string, unknown>[] {
    return this.read().map(({ envelope: { type }, body }) => ({ type, ...Object.fromEntries(body as Map<string, unknown>) }));
  }
}

export interface WorldOptions {
  names?: string[];
  acceptHost?: (host: string) => boolean;
  limits?: Partial<Limits>;
  limiter?: (clock: FakeClock) => RateLimiter;
  ping?: number;
}

/**
 * One room on an imaginary host that forgets everything it is allowed to forget:
 * every call goes to a new `Room`, as if the server had slept in between.
 */
export class World implements RoomHost {
  readonly clock = new FakeClock();
  readonly logs: { level: string; event: string; fields: LogFields }[] = [];
  readonly config: RelayConfig;
  readonly tokens: Tokens;
  readonly limiter: RateLimiter;
  readonly receiver = new Device();
  readonly open: FakeSocket[] = [];
  state: RoomState = {};
  alarmAt: number | null = null;

  constructor(options: WorldOptions = {}) {
    const limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.config = {
      software: "test/1",
      names: options.names ?? ["relay.test"],
      acceptHost: options.acceptHost ?? (() => false),
      ping: options.ping ?? 30,
      limits,
    };
    this.tokens = new Tokens(new Uint8Array(32).fill(1), this.clock, 3600);
    this.limiter = options.limiter?.(this.clock) ?? new MemoryLimiter(limits.rates, this.clock);
  }

  get room(): Room {
    return new Room(this, {
      config: this.config,
      clock: this.clock,
      limiter: this.limiter,
      tokens: this.tokens,
      log: (level, event, fields = {}) => this.logs.push({ level, event, fields }),
    });
  }

  /** Newest first: a host promises no order. */
  sockets(): FakeSocket[] {
    return this.open.toReversed();
  }
  wakeBy(ticks: number): void {
    this.alarmAt = this.alarmAt === null ? ticks : Math.min(this.alarmAt, ticks);
  }

  /** Lets time pass, and the alarm go off when it is due. */
  advance(ms: number): void {
    const end = this.clock.elapsed + ms;
    while (this.alarmAt !== null && this.alarmAt <= end) {
      this.clock.advance(Math.max(0, this.alarmAt - this.clock.elapsed));
      this.alarmAt = null;
      this.room.alarm();
    }
    this.clock.advance(end - this.clock.elapsed);
  }

  /** A socket that has got its challenge. */
  dial(admission: Partial<Admission> = {}): FakeSocket {
    const socket = new FakeSocket();
    this.open.push(socket);
    this.room.open(socket, { room: this.receiver.id, host: "relay.test", client: "192.0.2.1", ...admission });
    return socket;
  }

  authFrame(socket: FakeSocket, device: Device, role: Role, over: Record<string, CborInput> = {}, outer: Record<string, CborInput> = {}): Uint8Array {
    const [challenge] = socket.read();
    const nonce = challenge!.body.get("nonce");
    if (!isBytes(nonce, 32)) throw new Error("no nonce in the challenge");
    const host = typeof over["host"] === "string" ? over["host"] : "relay.test";
    const sig = device.sign(signInInput({ host, room: this.receiver.id, role, nonce }));
    const body = encode({ key: device.key, role, host, sig, app: "test/1", ...over });
    return encode({ v: 1, from: device.id, to: "relay", type: "relay.auth", seq: 0, body, ...outer });
  }

  /** Signs in and takes `relay.ready` off the socket. */
  join(device: Device, admission: Partial<Admission> = {}): FakeSocket & { ready: Record<string, unknown> } {
    const socket = this.dial(admission);
    const role = device === this.receiver ? "receiver" : "sender";
    void this.room.message(socket, this.authFrame(socket, device, role));
    const [ready] = socket.told();
    return Object.assign(socket, { ready: ready ?? {} });
  }

  send(socket: FakeSocket, frame: Uint8Array | string): void | Promise<void> {
    return this.room.message(socket, frame);
  }

  /** The device's side of the connection is gone. */
  hangUp(socket: FakeSocket): void {
    this.open.splice(this.open.indexOf(socket), 1);
    void this.room.closed(socket);
  }
}
