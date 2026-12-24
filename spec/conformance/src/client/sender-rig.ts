import { check, equal, fail } from "../harness/check.ts";
import { show } from "../harness/match.ts";
import type { TestContext } from "../harness/runner.ts";
import * as P from "../protocol/index.ts";
import { type Body, Channel, type Message, identityPayload, readIdentity, unwrap } from "./channel.ts";
import { ask } from "./driver.ts";
import { type Arrival, FakeRelay } from "./relay.ts";
import { type ClientEnv, Rig, identityFields } from "./rig.ts";

export type Target = "link" | "code" | { pairing: unknown } | { link: string } | { code: string; relay: string };

export interface SenderOptions {
  target?: Target | ((rig: SenderRig) => Target);
  identity?: P.Identity;
  /** Whether the receiver is in the room when the sender signs in. */
  online?: boolean;
  /** Runs before the sender starts, to set the relay up. */
  before?: (rig: SenderRig) => void;
}

export interface Accepted {
  ch: P.Bytes;
  hs: P.Handshake;
  first: Arrival;
}

/** A sender under test, the relay it uses, and a receiver that the suite plays by hand. */
export class SenderRig extends Rig {
  readonly tv = P.newIdentity();
  readonly secret = P.random(16);
  readonly code: P.TypedCode = { public: P.randomCode(2), secret: P.randomCode(4) };
  readonly identity: P.Identity;
  /** What the handshake proved about the sender. */
  sender: { idk: P.Bytes; xpk: P.Bytes } | null = null;
  transmit: (raw: P.Bytes) => void = (raw) => this.relay.send(raw);
  rev = 1;

  private constructor(driver: Awaited<ReturnType<ClientEnv["driver"]>>, t: TestContext, o: SenderOptions) {
    super(driver, t);
    this.identity = o.identity ?? P.newIdentity();
    const online = o.online ?? true;
    this.relay.behaviour.ready = () => ({ online });
    this.relay.behaviour.codes.set(this.code.public, this.tv.deviceId);
  }

  static async start(env: ClientEnv, t: TestContext, o: SenderOptions = {}): Promise<SenderRig> {
    const rig = new SenderRig(await env.driver(), t, o);
    o.before?.(rig);
    await rig.begin(typeof o.target === "function" ? o.target(rig) : (o.target ?? "link"));
    return rig;
  }

  get typed(): string {
    return `${this.code.public} ${this.code.secret}`;
  }

  link(direct: string[] = [], relay: string | null = this.relay.host): string {
    return P.buildLink({ deviceId: this.tv.deviceId, relay, direct, secret: this.secret });
  }

  async begin(target: Target): Promise<void> {
    const wanted = target === "link" ? { link: this.link() } : target === "code" ? { code: this.typed, relay: this.relay.host } : target;
    const { handle } = await ask(this.driver, "sender.start", { target: wanted, identity: identityFields(this.identity), name: "Ada's phone" });
    this.handle = handle;
    this.t.onEnd(() => this.driver.call("sender.stop", { handle }, 3000).catch(() => {}));
  }

  async stopSender(): Promise<void> {
    await this.do("sender.stop");
    this.relay.current = null;
  }

  send(type: string, ch: P.Bytes, body: Body | P.Bytes, over: Partial<P.Envelope> = {}): P.Bytes {
    const raw = P.encode({
      v: 1,
      from: this.tv.deviceId,
      to: this.identity.deviceId,
      type,
      seq: 0,
      ch,
      body: body instanceof Uint8Array ? body : P.encode(body as never),
      ...over,
    } as never);
    this.t.log(`suite  -> ${type}`);
    this.transmit(raw);
    return raw;
  }

  bye(ch: P.Bytes, reason: string, more: Body = {}): void {
    this.send("bye", ch, { reason, ...more });
  }

  count(type: string): number {
    return this.relay.arrivals.count((a) => a.envelope.type === type);
  }

  // ------------------------------------------------------------ handshakes

  private responder(p: P.HandshakeKind, ch: P.Bytes, psk?: P.Bytes): P.Handshake {
    return new P.Handshake({
      pattern: P.patternFor(p),
      initiator: false,
      prologue: P.prologue(p, this.identity.deviceId, this.tv.deviceId, ch),
      s: this.tv.staticKey,
      psks: psk ? [psk] : [],
    });
  }

  /** Waits for an hs.1 of a kind and reads it. */
  async first(p: P.HandshakeKind, psk?: P.Bytes, timeout?: number): Promise<Accepted> {
    const first = await this.envelope("hs.1", () => true, timeout);
    const { envelope: e } = first;
    equal(e.to, this.tv.deviceId, "to of hs.1");
    const body = unwrap(first, "hs.1");
    equal(body["p"], p, "p of hs.1");
    const hs = this.responder(p, e.ch!, psk);
    let payload: P.Bytes;
    try {
      payload = hs.read(body["n"]);
    } catch (error) {
      return fail(`the sender's hs.1 is not right: ${error instanceof Error ? error.message : error}`, `a Noise message for p "${p}" that decrypts`, show(body));
    }
    if (p === "ik") this.meet(payload, hs);
    else equal(payload.length, 0, "the length of the payload of hs.1");
    return { ch: e.ch!, hs, first };
  }

  private meet(payload: P.Bytes, hs: P.Handshake): void {
    this.sender = readIdentity(payload, hs.rs!, this.identity.deviceId);
    equal(this.sender.idk, this.identity.idk, "the sender's identity key");
    equal(this.sender.xpk, this.identity.xpk, "the sender's static key");
  }

  answerHandshake({ ch, hs }: Accepted, payload = identityPayload(this.tv)): void {
    this.send("hs.2", ch, { n: hs.write(payload) });
  }

  async third({ ch, hs }: Accepted): Promise<Channel> {
    const third = await this.envelope("hs.3", (e) => P.equal(e.ch!, ch));
    let payload: P.Bytes;
    try {
      payload = hs.read(unwrap(third, "hs.3")["n"]);
    } catch (error) {
      return fail(`the sender's hs.3 is not right: ${error instanceof Error ? error.message : error}`, "a Noise message that decrypts");
    }
    this.meet(payload, hs);
    return this.channel(ch, hs);
  }

  channel(ch: P.Bytes, hs: P.Handshake): Channel {
    return this.addChannel({ ch, me: this.tv.deviceId, peer: this.identity.deviceId, role: "receiver", keys: hs.split(), transmit: (raw) => this.transmit(raw) });
  }

  async acceptLink(): Promise<Channel> {
    const a = await this.first("qr", P.psk("qr", this.secret));
    this.answerHandshake(a);
    return this.third(a);
  }

  /** Answers the pake.a of the sender. Gives the psk that a right code leads to. */
  async pake(secret = this.code.secret): Promise<{ ch: P.Bytes; psk: P.Bytes; y: P.Bytes }> {
    const a = await this.envelope("pake.a");
    const body = unwrap(a, "pake.a");
    equal(body["code"], this.code.public, "code of pake.a");
    check(body["y"] instanceof Uint8Array && body["y"].length === 32, "pake.a has no share", "y, 32 bytes", body["y"]);
    const ch = a.envelope.ch!;
    const input = { prs: P.utf8(secret), sid: ch, ci: P.cpaceCi(this.identity.deviceId, this.tv.deviceId, this.code.public), scalar: P.sampleScalar() };
    const { share, isk } = P.cpaceIsk("b", input, body["y"]);
    this.send("pake.b", ch, { y: share });
    return { ch, psk: P.psk("code", isk), y: share };
  }

  async acceptCode(): Promise<Channel> {
    const { psk } = await this.pake();
    const a = await this.first("code", psk);
    this.answerHandshake(a);
    return this.third(a);
  }

  async acceptIk(timeout?: number): Promise<Channel> {
    const a = await this.first("ik", undefined, timeout);
    this.answerHandshake(a, new Uint8Array(0));
    return this.channel(a.ch, a.hs);
  }

  // ------------------------------------------------------------ opening

  async hello(channel: Channel, timeout?: number): Promise<Message> {
    const m = await channel.next("hello", "hello", timeout);
    check(m.id !== undefined, "the sender's hello has no id", "an id, because it wants an answer", m);
    channel.send("hello", { name: "Kitchen TV", kind: "tv", app: "contrail-conformance/0.1.0", proto: [1] }, { re: m.id });
    return m;
  }

  status(over: Body = {}): Body {
    return { rev: this.rev++, state: "idle", volume: { level: 50, muted: false }, ...over };
  }

  playing(sid: string, over: Body = {}): Body {
    return this.status({
      state: "playing",
      session: { sid, mode: "url", owner: { id: this.identity.deviceId, name: "Ada's phone" } },
      media: { position: 0, live: false, seekable: true, duration: 600_000 },
      ...over,
    });
  }

  accept(channel: Channel, remember = true): void {
    channel.send("pair.state", { state: "accepted", remember });
    channel.send("caps", { modes: ["url", "mirror", "file"], video: [{ codec: "h264", width: 1920, height: 1080, fps: 30 }], audio: ["opus"], mime: ["video/mp4"], volume: true });
    channel.send("status", this.status());
  }

  /** The opening of section 10.2 for a sender that is welcome. */
  async greet(channel: Channel, remember = true): Promise<void> {
    await this.hello(channel);
    this.accept(channel, remember);
    await channel.next("caps", "the sender's caps");
  }

  /** From nothing to a paired sender with an open channel. */
  async connected(): Promise<{ channel: Channel; pairing: unknown }> {
    const channel = await this.acceptLink();
    await this.greet(channel);
    const { pairing } = await this.event("paired");
    await this.event("status");
    return { channel, pairing };
  }

  /** Runs a request of the app and answers it. */
  async exchange(channel: Channel, type: string, body: Body, reply: { type: string; body?: Body }): Promise<{ got: Message; answer: Body }> {
    const asked = this.do("sender.send", { type, body });
    const got = await Promise.race([channel.next(type), asked.then((a) => fail(`the driver answered ${type} before the receiver did`, "an answer from the receiver", show(a)))]);
    check(got.id !== undefined, `${type} has no id`, "an id, because it wants an answer", got);
    channel.send(reply.type, reply.body ?? {}, { re: got.id });
    return { got, answer: (await asked)["answer"] };
  }

  /** Makes the suite's receiver reachable without the relay too. */
  addDirect(): FakeRelay {
    return this.addServer(new FakeRelay("direct", this.relay.arrivals));
  }
}
