import * as P from "../protocol/index.ts";
import { type Line, RelayLine, relayCall } from "./line.ts";

/** A sender that follows the protocol. `receiver` mode casts with it, and the mutation tests break it on purpose. */
export type SenderFault =
  | "signs-the-challenge-host"
  | "retries-the-code"
  | "sends-the-whole-code"
  | "takes-every-pake-b"
  | "accepts-the-identity-share"
  | "skips-the-proof"
  | "forgets-on-a-bye-envelope"
  | "trusts-bye"
  | "answers-bye"
  | "accepts-replays"
  | "accepts-an-older-rev"
  | "never-says-hello-again"
  | "hurries-back"
  | "old-candidates"
  | "silent-to-version-2"
  | "silent-to-unknown-requests"
  | "comes-back-after-4003"
  | "gives-up-on-a-lost-channel"
  | "believes-peer-offline";

type Body = Record<string, any>;

export type SenderTarget = { link: string } | { code: string; relay: string } | { pairing: Pairing };

export interface Pairing {
  deviceId: string;
  idk: string;
  xpk: string;
  name: string;
  relay: string | null;
  direct: string[];
}

interface Channel {
  ch: P.Bytes;
  keys: { send: P.Bytes; receive: P.Bytes };
  seq: number;
  highest: number;
  id: number;
  line: Line;
  accepted: boolean;
  rev: number;
  doubt: ReturnType<typeof setTimeout> | null;
}

interface Request {
  type: string;
  resolve: (m: P.Message) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface SenderModelOptions {
  target: SenderTarget;
  identity: P.Identity;
  name?: string;
  faults?: Iterable<SenderFault>;
  tls?: { rejectUnauthorized?: boolean; ca?: string } | undefined;
  /** Sees every message that decrypts. */
  seen?: (message: P.Message) => void;
  emit(event: string, fields: Body): void;
}

export class ModelSender {
  readonly id: string;
  receiver: string;
  private readonly relayHost: string | null;
  private readonly direct: string[];
  private readonly secret: P.Bytes | null;
  private code: P.TypedCode | null;
  private pairing: Pairing | null = null;
  private keys: { idk: P.Bytes; xpk: P.Bytes } | null = null;
  private readonly faults: Set<SenderFault>;
  private relay: RelayLine | null = null;
  private readonly sockets = new Set<WebSocket>();
  private line: Line | null = null;
  private channel: Channel | null = null;
  private attempt: { ch: P.Bytes; p: P.HandshakeKind; hs: P.Handshake | null; input: P.CpaceInput | null; line: Line; timer: ReturnType<typeof setTimeout> } | null = null;
  private readonly requests = new Map<number, Request>();
  private over = false;
  private online: boolean | null = null;
  private gens = new Map<string, number>();
  private pinger: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly o: SenderModelOptions) {
    this.id = o.identity.deviceId;
    this.faults = new Set(o.faults);
    const t = o.target;
    this.secret = null;
    this.code = null;
    if ("link" in t) {
      const link = P.parseLink(t.link);
      this.receiver = link.deviceId;
      this.relayHost = link.relay;
      this.direct = link.direct;
      this.secret = link.secret;
    } else if ("code" in t) {
      this.receiver = "";
      this.relayHost = t.relay;
      this.direct = [];
      this.code = P.parseCode(t.code);
    } else {
      this.pairing = t.pairing;
      this.keys = { idk: P.unhex(t.pairing.idk), xpk: P.unhex(t.pairing.xpk) };
      this.receiver = t.pairing.deviceId;
      this.relayHost = t.pairing.relay;
      this.direct = t.pairing.direct;
    }
    void this.begin();
  }

  private has = (fault: SenderFault): boolean => this.faults.has(fault);

  private async begin(): Promise<void> {
    if (this.code) {
      const asked = this.has("sends-the-whole-code") ? this.code.public + this.code.secret : this.code.public;
      try {
        const { status, body } = await relayCall(this.relayHost!, "GET", `/v1/pair/code/${asked}`, undefined, undefined, this.o.tls);
        if (status !== 200) return this.fail("bad_code");
        this.receiver = body.deviceId;
      } catch {
        return this.fail("relay");
      }
    }
    for (const a of this.direct) this.dial(a);
    if (this.relayHost !== null) setTimeout(() => !this.over && !this.line && this.join(), this.direct.length > 0 ? 300 : 0);
  }

  private dial(address: string): void {
    const ws = new WebSocket(`ws://${address}/v1/ws`);
    ws.binaryType = "arraybuffer";
    this.sockets.add(ws);
    const line: Line = { kind: "direct", open: false, send: (raw) => ws.readyState === WebSocket.OPEN && ws.send(raw as never) };
    ws.addEventListener("open", () => {
      if (this.over || (this.line && this.line !== line)) return ws.close();
      line.open = true;
      this.relay?.stop();
      this.pinger = setInterval(() => ws.send("ping"), 25_000);
      this.up(line);
    });
    ws.addEventListener("message", (e) => {
      if (typeof e.data === "string") return;
      try {
        this.envelope(line, P.decodeEnvelope(new Uint8Array(e.data as ArrayBuffer)));
      } catch {}
    });
    ws.addEventListener("close", () => {
      this.sockets.delete(ws);
      line.open = false;
      clearInterval(this.pinger);
      if (this.line === line) this.down();
      if (!this.over) setTimeout(() => !this.over && !this.line?.open && this.dial(address), 1000);
    });
  }

  private join(): void {
    this.relay = new RelayLine({
      relay: this.relayHost!,
      room: this.receiver,
      role: "sender",
      identity: this.o.identity,
      tls: this.o.tls,
      hurry: this.has("hurries-back"),
      signHost: this.has("signs-the-challenge-host") ? (challenge) => challenge : undefined,
      ready: (line, ready) => {
        if (this.line?.kind === "direct" && this.line.open) return line.stop();
        this.presence(ready.online);
        if (ready.online) this.up(line);
      },
      peer: (id, online) => {
        if (id !== this.receiver) return;
        this.presence(online);
        if (online && this.relay) this.up(this.relay);
      },
      envelope: (line, e) => this.envelope(line, e),
      error: (code, ch) => {
        if (code === "peer_offline" && this.has("believes-peer-offline")) this.presence(false);
        if (code === "rate_limited" && this.attempt && ch && P.equal(ch, this.attempt.ch)) this.fail("rate_limited");
      },
      down: () => this.line === this.relay && this.down(),
      refused: () => {
        if (this.has("comes-back-after-4003")) this.join();
        else this.fail("relay");
      },
    }).start();
  }

  private presence(online: boolean): void {
    if (this.online !== online) this.o.emit("presence", { online });
    this.online = online;
  }

  /** A way to the receiver is ready. */
  private up(line: Line): void {
    this.line = line;
    if (this.over) return;
    if (this.channel) {
      if (!this.has("never-says-hello-again")) void this.again(this.channel, line);
    } else if (!this.attempt) this.handshake(line);
  }

  private down(): void {
    // One typing is one hs.1, whatever became of it.
    if (this.attempt?.p === "code" && this.attempt.hs && !this.has("retries-the-code")) return this.fail("bad_code");
    if (this.attempt) {
      clearTimeout(this.attempt.timer);
      this.attempt = null;
    }
  }

  private async again(c: Channel, line: Line): Promise<void> {
    c.line = line;
    try {
      await this.ask(c, "hello", this.hello(), 5000);
    } catch {
      if (this.channel === c && !this.over && line.open) this.renew(line);
    }
  }

  /** The channel is gone: another one, for a device that has met this receiver. */
  private renew(line: Line): void {
    this.dropChannel();
    if (this.has("gives-up-on-a-lost-channel")) return;
    if (!this.attempt) this.handshake(line);
  }

  private dropChannel(): void {
    if (this.channel?.doubt) clearTimeout(this.channel.doubt);
    this.channel = null;
    for (const r of this.requests.values()) {
      clearTimeout(r.timer);
      r.reject(new Error("the channel is gone"));
    }
    this.requests.clear();
  }

  // -------------------------------------------------------------- handshakes

  private write(line: Line, type: string, ch: P.Bytes, body: P.Bytes | Body, seq = 0): void {
    line.send(P.encode({ v: 1, from: this.id, to: this.receiver, type, seq, ch, body: body instanceof Uint8Array ? body : P.encode(body as never) } as never));
  }

  private get payload(): P.Bytes {
    return P.encode({ key: this.o.identity.idk, proof: this.o.identity.proof });
  }

  private initiator(p: P.HandshakeKind, ch: P.Bytes, psk?: P.Bytes): P.Handshake {
    return new P.Handshake({
      pattern: P.patternFor(p),
      initiator: true,
      prologue: P.prologue(p, this.id, this.receiver, ch),
      s: this.o.identity.staticKey,
      rs: p === "ik" ? this.keys!.xpk : undefined,
      psks: psk ? [psk] : [],
    });
  }

  private handshake(line: Line): void {
    const ch = P.random(16);
    const p: P.HandshakeKind = this.keys ? "ik" : this.code ? "code" : "qr";
    const timer = setTimeout(() => this.lateHandshake(), 10_000);
    this.attempt = { ch, p, hs: null, input: null, line, timer };
    if (p === "code") {
      const ci = P.cpaceCi(this.id, this.receiver, this.code!.public);
      this.attempt.input = { prs: P.utf8(this.code!.secret), sid: ch, ci, scalar: P.sampleScalar() };
      return this.write(line, "pake.a", ch, { y: P.cpaceShare(this.attempt.input), code: this.code!.public });
    }
    const hs = this.initiator(p, ch, p === "qr" ? P.psk("qr", this.secret!) : undefined);
    this.attempt.hs = hs;
    this.write(line, "hs.1", ch, { n: hs.write(p === "ik" ? this.payload : new Uint8Array(0)), p });
  }

  private lateHandshake(): void {
    const a = this.attempt;
    if (!a) return;
    this.attempt = null;
    if (a.p === "code" && !this.has("retries-the-code")) this.fail("timeout");
    else if (this.line?.open) this.handshake(this.line);
  }

  private envelope(line: Line, e: P.Envelope): void {
    if (this.over || e.to !== this.id || e.from !== this.receiver || !e.ch) return;
    if (e.v !== 1) {
      if (e.type !== "bye" && !this.has("silent-to-version-2")) this.write(line, "bye", e.ch, { reason: "unsupported", proto: [1] });
      return;
    }
    if (e.type === "bye") return this.hint(line, e);
    if (e.type === "msg") {
      if (this.channel && P.equal(this.channel.ch, e.ch)) this.message(this.channel, line, e);
      return;
    }
    const a = this.attempt;
    if (!a || !P.equal(a.ch, e.ch)) return;
    if (e.type === "pake.b") this.share(a, P.decodeMap(e.body) as Body);
    else if (e.type === "hs.2") this.second(a, line, P.decodeMap(e.body) as Body);
  }

  private share(a: NonNullable<ModelSender["attempt"]>, { y }: Body): void {
    if (!a.input || (a.hs && !this.has("takes-every-pake-b"))) return;
    let isk: P.Bytes;
    try {
      isk = P.cpaceIsk("a", a.input, y).isk;
    } catch {
      if (!this.has("accepts-the-identity-share")) return this.fail("bad_code");
      isk = P.random(64);
    }
    a.hs = this.initiator("code", a.ch, P.psk("code", isk));
    this.write(a.line, "hs.1", a.ch, { n: a.hs.write(new Uint8Array(0)), p: "code" });
  }

  private second(a: NonNullable<ModelSender["attempt"]>, line: Line, { n }: Body): void {
    if (!a.hs || !(n instanceof Uint8Array)) return;
    let payload: P.Bytes;
    try {
      payload = a.hs.read(n);
    } catch {
      return this.fail("identity");
    }
    if (a.p !== "ik") {
      let key: unknown;
      let proof: unknown;
      try {
        ({ key, proof } = P.decodeMap(payload));
      } catch {
        return this.fail("identity");
      }
      const good = key instanceof Uint8Array && proof instanceof Uint8Array && P.verifyProof(key, a.hs.rs!, proof) && P.deviceIdOf(key) === this.receiver;
      if (!good && !this.has("skips-the-proof")) return this.fail("identity");
      this.keys = { idk: key as P.Bytes, xpk: a.hs.rs! };
      this.write(line, "hs.3", a.ch, { n: a.hs.write(this.payload) });
    }
    clearTimeout(a.timer);
    this.attempt = null;
    this.channel = { ch: a.ch, keys: a.hs.split(), seq: 0, highest: -1, id: 1, line, accepted: false, rev: -1, doubt: null };
    void this.again(this.channel, line);
  }

  private hint(line: Line, e: P.Envelope): void {
    if (this.has("answers-bye")) this.write(line, "bye", e.ch!, { reason: "unknown_channel" });
    let reason: unknown;
    try {
      reason = P.decodeMap(e.body)["reason"];
    } catch {
      return;
    }
    const c = this.channel;
    if (c && P.equal(c.ch, e.ch!)) {
      if (this.has("trusts-bye")) return this.fail("offline");
      if (reason === "unknown_channel" && [...this.requests.values()].some((r) => r.type === "hello")) return this.renew(line);
      c.doubt ??= setTimeout(() => {
        if (this.channel === c) this.renew(line);
      }, 5000);
      this.send(c, "ping", {}, { id: c.id++ });
      return;
    }
    const a = this.attempt;
    if (!a || !P.equal(a.ch, e.ch!)) return;
    if (this.has("retries-the-code") && a.p === "code") {
      clearTimeout(a.timer);
      this.attempt = null;
      return this.handshake(line);
    }
    if (reason === "unpaired" && this.has("forgets-on-a-bye-envelope")) this.o.emit("forgotten", {});
    this.fail(["bad_code", "rate_limited", "unpaired", "busy", "unsupported"].includes(String(reason)) ? String(reason) : "offline");
  }

  // -------------------------------------------------------------- messages

  private hello = (): Body => ({ name: this.o.name ?? "Conformance sender", kind: "laptop", app: "contrail-conformance/0.1.0", proto: [1] });

  private send(c: Channel, type: string, body: Body, more: Body = {}): void {
    const seq = c.seq++;
    this.write(c.line, "msg", c.ch, P.seal(c.keys.send, seq, new Uint8Array(0), P.encode({ type, body, ...more } as never)), seq);
  }

  private ask(c: Channel, type: string, body: Body, timeout = 10_000): Promise<P.Message> {
    const id = c.id++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.requests.delete(id);
        reject(new Error("timeout"));
      }, timeout);
      this.requests.set(id, { type, resolve, reject, timer });
      this.send(c, type, body, { id });
    });
  }

  /** What the app wants. */
  async request(type: string, body: Body): Promise<P.Message> {
    if (!this.channel) throw new Error("not connected");
    if (type === "rtc.offer") this.gens.set(body["sid"], body["gen"]);
    if (type === "rtc.ice") {
      this.send(this.channel, type, body);
      return { type: "ok", body: {} };
    }
    const answer = this.ask(this.channel, type, body);
    if (type === "pair.forget") {
      this.pairing = null;
      this.o.emit("forgotten", {});
    }
    return answer;
  }

  private message(c: Channel, line: Line, e: P.Envelope): void {
    if (e.seq <= c.highest && !this.has("accepts-replays")) return;
    let m: P.Message;
    try {
      m = P.decodeMessage(P.open(c.keys.receive, e.seq, new Uint8Array(0), e.body));
    } catch {
      return;
    }
    this.o.seen?.(m);
    const gap = e.seq > c.highest + 1;
    c.highest = Math.max(c.highest, e.seq);
    c.line = line;
    if (c.doubt) clearTimeout(c.doubt);
    c.doubt = null;
    if (gap && !this.has("never-says-hello-again")) void this.again(c, line);
    const b = m.body as Body;
    if (m.re !== undefined) {
      const r = this.requests.get(m.re);
      this.requests.delete(m.re);
      if (r) {
        clearTimeout(r.timer);
        r.resolve(m);
      }
      if (m.type === "ok" || m.type === "error") return;
    }
    switch (m.type) {
      case "pair.state":
        return this.pairState(c, b);
      case "status":
        if (b["rev"] < c.rev && !this.has("accepts-an-older-rev")) return;
        c.rev = b["rev"];
        this.o.emit("status", { body: P.toJson(b) as Body });
        return;
      case "rtc.answer":
      case "rtc.ice":
        if (b["gen"] !== this.gens.get(b["sid"]) && !this.has("old-candidates")) return;
        this.o.emit(m.type, { body: P.toJson(b) as Body });
        return;
      case "caps":
      case "session.close":
        this.o.emit(m.type, { body: P.toJson(b) as Body });
        if (m.id !== undefined) this.send(c, "ok", {}, { re: m.id });
        return;
      case "bye":
        if (b["reason"] === "forgotten") {
          this.pairing = null;
          this.o.emit("forgotten", {});
          return this.fail("unpaired");
        }
        return this.fail("offline");
      case "ping":
        if (m.id !== undefined) this.send(c, "ok", {}, { re: m.id });
        return;
      default:
        if (m.id !== undefined && m.type !== "hello" && !this.has("silent-to-unknown-requests"))
          this.send(c, "error", { code: "unsupported", message: "Unknown request" }, { re: m.id });
    }
  }

  private pairState(c: Channel, b: Body): void {
    this.o.emit("pair.state", { body: b });
    if (b["state"] === "denied") return this.fail("denied");
    if (b["state"] !== "accepted" || c.accepted) return;
    c.accepted = true;
    this.code = null;
    this.pairing = {
      deviceId: this.receiver,
      idk: P.hex(this.keys!.idk),
      xpk: P.hex(this.keys!.xpk),
      name: "",
      relay: this.relayHost,
      direct: this.direct,
    };
    this.o.emit("paired", { pairing: this.pairing });
    this.send(c, "caps", { modes: ["url", "mirror", "file"], video: [{ codec: "h264", width: 1920, height: 1080, fps: 30 }], audio: ["opus"] });
  }

  private fail(reason: string): void {
    if (this.over) return;
    this.o.emit("failed", { reason });
    this.finish();
  }

  private finish(): void {
    this.over = true;
    if (this.attempt) clearTimeout(this.attempt.timer);
    this.attempt = null;
    this.dropChannel();
    clearInterval(this.pinger);
    this.relay?.stop();
    for (const ws of this.sockets) ws.close();
  }

  stop(): void {
    if (this.channel && !this.over) this.send(this.channel, "bye", { reason: "done" });
    this.finish();
  }
}
