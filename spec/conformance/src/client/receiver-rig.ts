import { Failure, Inbox, check, equal, fail, skip } from "../harness/check.ts";
import type { TestContext } from "../harness/runner.ts";
import * as P from "../protocol/index.ts";
import { type Body, Channel, type Message, identityPayload, readIdentity, unwrap } from "./channel.ts";
import { type DriverEvent, ask } from "./driver.ts";
import { DeviceSocket } from "./relay.ts";
import { type ClientEnv, Rig, identityFields } from "./rig.ts";

export const DEFAULT_CAPS = {
  modes: ["url", "mirror", "file"],
  video: [{ codec: "h264", width: 1920, height: 1080, fps: 30 }],
  audio: ["opus"],
  mime: ["video/mp4", "application/vnd.apple.mpegurl", "image/png"],
  screen: { width: 1920, height: 1080 },
  volume: true,
};

export interface ReceiverOptions {
  direct?: boolean;
  /** Without a relay. */
  offline?: boolean;
  identity?: P.Identity;
  policy?: Record<string, unknown>;
  caps?: Record<string, unknown>;
  state?: unknown;
  /** The receiver starts with its typed code hidden, because the budget is empty. */
  codeHidden?: boolean;
  /** Runs before the receiver starts, to set the relay up. */
  before?: (rig: ReceiverRig) => void;
}

/** A receiver under test, the relay it uses, and any number of senders. */
export class ReceiverRig extends Rig {
  identity!: P.Identity;
  deviceId = "";
  port: number | undefined;
  link!: P.PairingLink;
  code: P.TypedCode | null = null;
  readonly present = new Set<string>();
  private granted: string | undefined;

  static async start(env: ClientEnv, t: TestContext, o: ReceiverOptions = {}): Promise<ReceiverRig> {
    const rig = new ReceiverRig(await env.driver(), t);
    rig.identity = o.identity ?? P.newIdentity();
    rig.relay.behaviour.ready = () => ({ peers: [...rig.present] });
    rig.relay.behaviour.register = (body) => ({ status: 200, body: { code: rig.grant(body["renew"]), ttl: 600 } });
    o.before?.(rig);
    await rig.begin(o);
    return rig;
  }

  grant(renew: unknown): string {
    if (this.granted === undefined || renew !== this.granted) this.granted = P.randomCode(2);
    return this.granted;
  }

  /** Makes the relay forget the code, so that the receiver gets another. */
  forgetCode(): void {
    this.granted = undefined;
  }

  async begin(o: ReceiverOptions): Promise<void> {
    const answer = await ask(this.driver, "receiver.start", {
      relay: o.offline ? null : this.relay.host,
      direct: o.direct ?? false,
      identity: identityFields(this.identity),
      name: "Kitchen TV",
      policy: { approval: "onscreen", approvalMethod: "screen", rotateCode: false, remember: true, ...o.policy },
      caps: o.caps ?? DEFAULT_CAPS,
      ...(o.state === undefined ? {} : { state: o.state }),
    });
    this.handle = answer["handle"];
    this.port = answer["port"];
    this.deviceId = answer["deviceId"];
    let stopped = false;
    this.t.onEnd(async () => {
      if (!stopped) await this.driver.call("receiver.stop", { handle: this.handle }, 3000).catch(() => {});
      stopped = true;
    });
    equal(this.deviceId, this.identity.deviceId, "deviceId of receiver.start");
    if (!o.offline) {
      await this.relay.sockets.next(() => true, "the receiver's sign-in");
      await this.relay.calls.next((c) => c.method === "POST" && c.path === "/v1/pair/code", "POST /v1/pair/code");
    }
    await this.offer((e) => (e["code"] === null) === (o.codeHidden ?? false));
  }

  /** Waits for an offer that fits and makes it the current one. */
  async offer(fits: (e: DriverEvent) => boolean = () => true, timeout?: number): Promise<DriverEvent> {
    const wanted = (e: DriverEvent): boolean => {
      // Until the relay has answered, a receiver may show a code of its own.
      if (this.granted !== undefined && e["code"] !== null && this.tryCode(e["code"])?.public !== this.granted) return false;
      return fits(e);
    };
    const e = await this.event("offer", wanted, timeout);
    this.use(e);
    return e;
  }

  private tryCode(text: string): P.TypedCode | null {
    try {
      return P.parseCode(text);
    } catch {
      return null;
    }
  }

  private use(e: DriverEvent): void {
    try {
      this.link = P.parseLink(e["url"]);
    } catch (error) {
      fail(`the url of the offer is not a pairing link: ${error instanceof Error ? error.message : error}`, "a link as in section 8.2", String(e["url"]));
    }
    this.code = null;
    if (e["code"] === null) return;
    try {
      this.code = P.parseCode(e["code"]);
    } catch (error) {
      fail(`the code of the offer is not a typed code: ${error instanceof Error ? error.message : error}`, "a code as in section 8.3", String(e["code"]));
    }
  }

  sender(name = "Ada's phone", identity = P.newIdentity()): SenderPeer {
    const peer = new SenderPeer(this, identity, name);
    peer.join();
    return peer;
  }

  /** A paired sender with an open channel. */
  async paired(name?: string): Promise<{ sender: SenderPeer; channel: Channel }> {
    const sender = this.sender(name);
    const channel = await sender.viaLink();
    await sender.greet(channel);
    await this.approve(sender, true);
    await sender.accepted(channel, true);
    return { sender, channel };
  }

  /** Waits for a sender's prompt and answers it. */
  async approve(sender: SenderPeer, remember: boolean): Promise<void> {
    const { approval } = await this.event("approval", (e) => e["name"] === sender.name);
    await this.do("receiver.approve", { approval, allow: true, remember });
  }

  /** A connection straight to the receiver (section 6). */
  async direct(): Promise<DirectLine> {
    if (this.port === undefined) return skip("receiver.start gave no port for direct connections");
    const line = new DirectLine(this, this.port);
    this.t.onEnd(() => line.ws.close());
    await line.opened;
    return line;
  }

  player(state: string, more: Body = {}): Promise<Body> {
    return this.do("receiver.player", { state, ...more });
  }

  order(name: string, fits: (e: DriverEvent) => boolean = () => true, timeout?: number): Promise<DriverEvent> {
    return this.driver.events.next(
      (e) => e.event === "player" && e.handle === this.handle && e["order"] === name && fits(e),
      `the player's order "${name}"`,
      timeout,
    );
  }

  noOrder(name: string, ms?: number): Promise<void> {
    return this.noEvent("player", ms, (e) => e["order"] === name);
  }

  /** Stops the receiver and starts it again with what it stored. */
  async restart(o: ReceiverOptions = {}): Promise<void> {
    const { state } = await this.do("receiver.stop");
    this.relay.current = null;
    this.driver.events.clear((e) => e.handle === this.handle);
    await this.begin({ ...o, state });
  }
}

export class DirectLine {
  readonly ws: WebSocket;
  readonly texts = new Inbox<string>("the receiver's direct socket");
  readonly opened: Promise<void>;
  /** Stands for this line in what arrives, to tell which way an envelope came. */
  readonly socket = new DeviceSocket(null, "a direct connection");

  constructor(rig: ReceiverRig, port: number) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/v1/ws`);
    this.ws.binaryType = "arraybuffer";
    this.opened = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", () => reject(new Failure("the receiver refused a direct connection", `a WebSocket on port ${port}, path /v1/ws`, "a refusal")));
    });
    this.ws.addEventListener("message", (e) => {
      if (typeof e.data === "string") this.texts.push(e.data);
      else rig.relay.take(this.socket, new Uint8Array(e.data as ArrayBuffer));
    });
  }

  send = (raw: P.Bytes): void => this.ws.send(raw as never);
}

export interface Exchange {
  ch: P.Bytes;
  input: P.CpaceInput;
  y: P.Bytes;
}

export class SenderPeer {
  receiver: { idk: P.Bytes; xpk: P.Bytes } | null = null;
  transmit: (raw: P.Bytes) => void;

  constructor(
    readonly rig: ReceiverRig,
    readonly identity: P.Identity,
    readonly name: string,
  ) {
    this.transmit = (raw) => rig.relay.send(raw);
  }

  get id(): string {
    return this.identity.deviceId;
  }

  join(): void {
    this.rig.present.add(this.id);
    this.rig.relay.current?.relay("relay.peer", { id: this.id, online: true });
  }

  leave(): void {
    this.rig.present.delete(this.id);
    this.rig.relay.current?.relay("relay.peer", { id: this.id, online: false });
  }

  send(type: string, ch: P.Bytes, body: Body | P.Bytes, over: Partial<P.Envelope> = {}): P.Bytes {
    const raw = P.encode({
      v: 1,
      from: this.id,
      to: this.rig.deviceId,
      type,
      seq: 0,
      ch,
      body: body instanceof Uint8Array ? body : P.encode(body as never),
      ...over,
    } as never);
    this.rig.t.log(`suite  -> ${type}`);
    this.transmit(raw);
    return raw;
  }

  handshake(p: P.HandshakeKind, ch: P.Bytes, psk?: P.Bytes, e?: P.Bytes): P.Handshake {
    if (p === "ik" && !this.receiver) throw new Error("the sender has not met this receiver");
    return new P.Handshake({
      pattern: P.patternFor(p),
      initiator: true,
      prologue: P.prologue(p, this.id, this.rig.deviceId, ch),
      s: this.identity.staticKey,
      e,
      rs: p === "ik" ? this.receiver!.xpk : undefined,
      psks: psk ? [psk] : [],
    });
  }

  /** Any envelope from the receiver to this sender on a channel. */
  reply(ch: P.Bytes, what: string, timeout?: number) {
    return this.rig.relay.arrivals.next((a) => a.envelope.to === this.id && a.envelope.ch !== undefined && P.equal(a.envelope.ch, ch), what, timeout);
  }

  silence(ch: P.Bytes, what: string, ms?: number): Promise<void> {
    return this.rig.relay.arrivals.none((a) => a.envelope.ch !== undefined && P.equal(a.envelope.ch, ch), what, ms);
  }

  async bye(ch: P.Bytes, reasons: string | string[], why: string, timeout?: number): Promise<Body> {
    const wanted = [reasons].flat();
    const a = await this.reply(ch, `a bye envelope (${wanted.join(" or ")}) after ${why}`, timeout);
    if (a.envelope.type !== "bye") fail(`${why} got the wrong answer`, `bye with reason ${wanted.join(" or ")}`, a.envelope.type);
    const body = unwrap(a, "bye");
    check(wanted.includes(body["reason"]), `bye has the wrong reason after ${why}`, wanted.join(" or "), body["reason"]);
    return body;
  }

  // ------------------------------------------------------------ handshakes

  /** Goes on from hs.1 with the receiver's hs.2. Checks who the receiver is. */
  async finish(p: P.HandshakeKind, ch: P.Bytes, hs: P.Handshake, o: { payload?: P.Bytes; hold?: boolean } = {}): Promise<Channel> {
    const second = await this.reply(ch, "hs.2");
    if (second.envelope.type !== "hs.2") fail("the receiver did not answer hs.1 with hs.2", "hs.2", `${second.envelope.type} ${JSON.stringify(P.toJson(unwrap(second, second.envelope.type)))}`);
    const { n } = unwrap(second, "hs.2");
    let payload: P.Bytes;
    try {
      payload = hs.read(n);
    } catch (e) {
      return fail(`the receiver's hs.2 is not right: ${e instanceof Error ? e.message : e}`, "a Noise message that decrypts", P.hex(n));
    }
    if (p === "ik") equal(payload.length, 0, "the length of the hs.2 payload of an ik handshake");
    else {
      const keys = readIdentity(payload, hs.rs!, this.rig.deviceId);
      equal(keys.idk, this.rig.identity.idk, "the receiver's identity key");
      equal(keys.xpk, this.rig.identity.xpk, "the receiver's static key");
      this.receiver = keys;
      this.send("hs.3", ch, { n: hs.write(o.payload ?? identityPayload(this.identity)) });
    }
    return this.channel(ch, hs);
  }

  channel(ch: P.Bytes, hs: P.Handshake): Channel {
    return this.rig.addChannel({ ch, me: this.id, peer: this.rig.deviceId, role: "sender", keys: hs.split(), transmit: (raw) => this.transmit(raw) });
  }

  startLink(secret = this.rig.link.secret, ch = P.random(16)): { ch: P.Bytes; hs: P.Handshake; raw: P.Bytes } {
    const hs = this.handshake("qr", ch, P.psk("qr", secret));
    const raw = this.send("hs.1", ch, { n: hs.write(new Uint8Array(0)), p: "qr" });
    return { ch, hs, raw };
  }

  async viaLink(secret?: P.Bytes): Promise<Channel> {
    const { ch, hs } = this.startLink(secret);
    return this.finish("qr", ch, hs);
  }

  pakeA(code: P.TypedCode, o: { ch?: P.Bytes; y?: P.Bytes; public?: string } = {}): Exchange {
    const ch = o.ch ?? P.random(16);
    const input = { prs: P.utf8(code.secret), sid: ch, ci: P.cpaceCi(this.id, this.rig.deviceId, code.public), scalar: P.sampleScalar() };
    const y = o.y ?? P.cpaceShare(input);
    this.send("pake.a", ch, { y, code: o.public ?? code.public });
    return { ch, input, y };
  }

  async pakeB(x: Exchange): Promise<P.Bytes> {
    const a = await this.reply(x.ch, "pake.b");
    if (a.envelope.type !== "pake.b") fail("the receiver did not answer pake.a with pake.b", "pake.b", `${a.envelope.type} ${JSON.stringify(P.toJson(unwrap(a, a.envelope.type)))}`);
    const { y } = unwrap(a, "pake.b");
    check(y instanceof Uint8Array && y.length === 32, "pake.b has no share", "y, 32 bytes", y);
    return y;
  }

  startCode(x: Exchange, peer: P.Bytes): P.Handshake {
    const { isk } = P.cpaceIsk("a", x.input, peer);
    const hs = this.handshake("code", x.ch, P.psk("code", isk));
    this.send("hs.1", x.ch, { n: hs.write(new Uint8Array(0)), p: "code" });
    return hs;
  }

  async viaCode(code: P.TypedCode): Promise<Channel> {
    const x = this.pakeA(code);
    return this.finish("code", x.ch, this.startCode(x, await this.pakeB(x)));
  }

  /** A whole try at a code whose secret half is wrong. */
  async wrongGuess(code = this.rig.code!): Promise<void> {
    const wrong = { public: code.public, secret: [...code.secret].map((c) => P.ALPHABET[(P.ALPHABET.indexOf(c) + 1) % 27]).join("") };
    const x = this.pakeA(wrong);
    this.startCode(x, await this.pakeB(x));
    await this.bye(x.ch, "bad_code", "an hs.1 with the wrong code");
  }

  startIk(o: { ch?: P.Bytes; payload?: P.Bytes; e?: P.Bytes } = {}): { ch: P.Bytes; hs: P.Handshake; raw: P.Bytes } {
    const ch = o.ch ?? P.random(16);
    const hs = this.handshake("ik", ch, undefined, o.e);
    const raw = this.send("hs.1", ch, { n: hs.write(o.payload ?? identityPayload(this.identity)), p: "ik" });
    return { ch, hs, raw };
  }

  async viaIk(): Promise<Channel> {
    const { ch, hs } = this.startIk();
    return this.finish("ik", ch, hs);
  }

  // ------------------------------------------------------------ opening

  /** hello and its answer, then the pair.state that follows. */
  async greet(channel: Channel, over: Body = {}): Promise<Message> {
    const hello = await channel.request("hello", { name: this.name, kind: "phone", app: "contrail-conformance/0.1.0", proto: [1], ...over });
    if (hello.type !== "hello") fail("hello was not answered with hello", "hello", hello.type);
    return channel.next("pair.state");
  }

  /** The rest of the opening once the sender is accepted. */
  async accepted(channel: Channel, remember: boolean, state?: Message): Promise<{ caps: Body; status: Body }> {
    let s = state ?? (await channel.next("pair.state"));
    while (s.body["state"] === "pending") s = await channel.next("pair.state");
    equal(s.body, { state: "accepted", remember }, "pair.state");
    const caps = await channel.next("caps");
    const status = await channel.next("status");
    channel.send("caps", { modes: ["url", "mirror", "file"], video: [{ codec: "h264", width: 1280, height: 720, fps: 30 }] });
    return { caps: caps.body, status: status.body };
  }

  /** A new channel for a sender the receiver knows. */
  async reconnect(remember = true): Promise<Channel> {
    const channel = await this.viaIk();
    await this.accepted(channel, remember, await this.greet(channel));
    return channel;
  }

  // ------------------------------------------------------------ casting

  async open(channel: Channel, mode = "url", more: Body = {}): Promise<string> {
    const sid = `t${P.hex(P.random(6))}`;
    await channel.ok("session.open", { sid, mode, ...more });
    await this.rig.order("open");
    return sid;
  }

  /** A URL cast that plays. */
  async cast(channel: Channel, more: Body = {}): Promise<string> {
    const sid = await this.open(channel);
    await channel.ok("media.load", { sid, url: "https://media.example/film.mp4", mime: "video/mp4", title: "Film", ...more });
    await this.rig.order("load");
    await this.rig.player("playing", { position: 0, duration: 600_000, seekable: true, live: false });
    await channel.status((b) => b["state"] === "playing", "state playing");
    return sid;
  }
}
