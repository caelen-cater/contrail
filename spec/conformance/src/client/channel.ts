import { Failure, Inbox, equal, fail } from "../harness/check.ts";
import { show } from "../harness/match.ts";
import * as P from "../protocol/index.ts";
import { messageProblem } from "../schema/messages.ts";
import type { Arrival, DeviceSocket } from "./relay.ts";

export type Body = Record<string, any>;
export type Message = P.Message & { body: Body; seq: number; socket: DeviceSocket };

export const describeMessage = (m: P.Message): string =>
  `${m.type}${m.id === undefined ? "" : ` id ${m.id}`}${m.re === undefined ? "" : ` re ${m.re}`} ${show(P.toJson(m.body))}`;

export interface ChannelOptions {
  ch: P.Bytes;
  me: string;
  peer: string;
  /** What the suite plays here. */
  role: "sender" | "receiver";
  keys: { send: P.Bytes; receive: P.Bytes };
  transmit: (raw: P.Bytes) => void;
  problem: (text: string) => void;
  log: (line: string) => void;
}

const NONE = new Uint8Array(0);

/** Milliseconds that a message on another socket may be ahead of the ones before it. */
const OVERTAKING = 250;

/** The suite's end of one Noise channel. */
export class Channel {
  readonly inbox = new Inbox<Message>("the device on this channel", describeMessage);
  /** The next seq this side uses. */
  seq = 0;
  highest = -1;
  lastSocket: DeviceSocket | null = null;
  /** Messages with a handler do not reach the inbox. */
  readonly handlers = new Map<string, (m: Message) => void>([["ping", (m) => void (m.id !== undefined && this.send("ok", {}, { re: m.id }))]]);
  private nextId = 1;

  constructor(readonly o: ChannelOptions) {}

  get ch(): P.Bytes {
    return this.o.ch;
  }

  envelope(plaintext: P.Bytes, seq: number = this.seq++): P.Envelope {
    return { v: 1, from: this.o.me, to: this.o.peer, type: "msg", seq, ch: this.o.ch, body: P.seal(this.o.keys.send, seq, NONE, plaintext) };
  }

  /** An encoded frame, for tests that hold it back, change it or send it twice. */
  frame(type: string, body: Body = {}, more: Body = {}, seq?: number): P.Bytes {
    this.o.log(`suite  -> ${type} ${show(P.toJson({ ...more, body }))}`);
    return P.encode(this.envelope(P.encode({ type, body, ...more } as never), seq) as never);
  }

  transmit = (raw: P.Bytes): void => this.o.transmit(raw);

  send(type: string, body: Body = {}, more: Body = {}): void {
    this.o.transmit(this.frame(type, body, more));
  }

  sendPlain(plaintext: P.Bytes): void {
    this.o.transmit(P.encode(this.envelope(plaintext) as never));
  }

  id = (): number => this.nextId++;

  async answer(id: number, what: string, timeout = 5000): Promise<Message> {
    return this.inbox.next((m) => m.re === id, `an answer to ${what}`, timeout);
  }

  async request(type: string, body: Body = {}, timeout?: number): Promise<Message> {
    const id = this.id();
    this.send(type, body, { id });
    return this.answer(id, type, timeout);
  }

  /** A request that has to be answered with `ok`. */
  async ok(type: string, body: Body = {}): Promise<Message> {
    const a = await this.request(type, body);
    if (a.type !== "ok") fail(`${type} ${show(P.toJson(body))} was refused`, "ok", describeMessage(a));
    return a;
  }

  /** A request that has to be answered with `error`. */
  async refused(type: string, body: Body, codes: string | string[] | null, why: string): Promise<Body> {
    const a = await this.request(type, body);
    const wanted = codes === null ? "error" : `error with code ${[codes].flat().join(" or ")}`;
    if (a.type !== "error" || (codes !== null && ![codes].flat().includes(a.body["code"]))) fail(`${type} got the wrong answer: ${why}`, wanted, describeMessage(a));
    return a.body;
  }

  next(type: string, what: string = type, timeout?: number): Promise<Message> {
    return this.inbox.next((m) => m.type === type, what, timeout);
  }

  /** The next status that fits. Earlier ones are passed over. */
  status(fits: (body: Body) => boolean, what: string, timeout?: number): Promise<Message> {
    return this.inbox.next((m) => m.type === "status" && fits(m.body), `a status with ${what}`, timeout);
  }

  /**
   * Two sockets have no order between them. When a channel has just moved, the first
   * message on the new one can overtake the last on the old one, so it waits a moment.
   */
  deliver(arrival: Arrival): void {
    const { seq } = arrival.envelope;
    if (seq > this.highest + 1 && arrival.socket !== this.lastSocket) {
      this.#early.set(seq, arrival);
      setTimeout(() => this.#early.delete(seq) && this.#take(arrival), OVERTAKING);
      return;
    }
    this.#take(arrival);
    for (let next = this.#early.get(this.highest + 1); next; next = this.#early.get(this.highest + 1)) {
      this.#early.delete(this.highest + 1);
      this.#take(next);
    }
  }

  readonly #early = new Map<number, Arrival>();

  #take({ envelope, socket }: Arrival): void {
    let plaintext: P.Bytes;
    try {
      plaintext = P.open(this.o.keys.receive, envelope.seq, NONE, envelope.body);
    } catch {
      this.o.problem(`the device sent a msg with seq ${envelope.seq} that does not decrypt`);
      return;
    }
    if (envelope.seq !== this.highest + 1) this.o.problem(`the device sent seq ${envelope.seq} after ${this.highest}: seq starts at 0 and goes up by one`);
    this.highest = Math.max(this.highest, envelope.seq);
    this.lastSocket = socket;
    if (plaintext.length > P.MAX_PLAINTEXT) this.o.problem(`the device sent a message of ${plaintext.length} bytes, more than 65,000`);
    let m: P.Message;
    try {
      m = P.decodeMessage(plaintext);
    } catch (e) {
      this.o.problem(`the device sent a message that is not right (${e instanceof Error ? e.message : e}): ${P.hex(plaintext.subarray(0, 100))}`);
      return;
    }
    this.o.log(`device -> ${describeMessage(m)}`);
    const plain = P.encode({ type: m.type, id: m.id, re: m.re, body: m.body } as never);
    if (!P.equal(plain, plaintext)) this.o.problem(`the device's ${m.type} is not in deterministic encoding, or has fields that version 1 does not have`);
    const wrong = messageProblem(m, this.o.role === "sender" ? "receiver" : "sender");
    if (wrong) this.o.problem(`the device's ${m.type} is not as in section 10: ${wrong}. It was ${describeMessage(m)}`);
    const message: Message = { ...m, seq: envelope.seq, socket };
    const handler = this.handlers.get(m.type);
    if (handler) handler(message);
    else this.inbox.push(message);
  }
}

/** Checks the identity in a handshake payload (section 9.2) and gives the peer's keys. */
export function readIdentity(payload: P.Bytes, xpk: P.Bytes, from: string): { idk: P.Bytes; xpk: P.Bytes } {
  let body: Body;
  try {
    body = P.decodeMap(payload);
  } catch {
    return fail("the identity payload of the handshake is not a CBOR map", "key and proof", P.hex(payload.subarray(0, 60)));
  }
  const { key, proof } = body;
  if (!(key instanceof Uint8Array && key.length === 32 && proof instanceof Uint8Array && proof.length === 64))
    return fail("the identity payload of the handshake is not right", "key (32 bytes) and proof (64 bytes)", show(body));
  if (!P.verifyProof(key, xpk, proof)) fail("the proof in the handshake is not a signature over the static key", "a valid proof", P.hex(proof));
  equal(P.deviceIdOf(key), from, "the device ID of the key in the handshake");
  return { idk: key, xpk };
}

export const identityPayload = (id: P.Identity, over: Body = {}): P.Bytes => P.encode({ key: id.idk, proof: id.proof, ...over } as never);

export function unwrap(frame: Arrival, what: string): Body {
  try {
    return P.decodeMap(frame.envelope.body);
  } catch {
    throw new Failure(`the body of ${what} is not a CBOR map`, "a CBOR map", P.hex(frame.envelope.body.subarray(0, 60)));
  }
}
