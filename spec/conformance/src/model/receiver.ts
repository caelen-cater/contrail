import type { Server, ServerWebSocket } from "bun";
import * as P from "../protocol/index.ts";
import { type Line, RelayLine, relayCall } from "./line.ts";

/**
 * A receiver that follows the protocol and shows nothing. `sender` mode runs
 * it for a real sender app to cast to, and the mutation tests break it on
 * purpose, one fault at a time.
 */
export type ReceiverFault =
  | "signs-the-challenge-host"
  | "accepts-replays"
  | "forged-seq-counts"
  | "never-replaces-the-code"
  | "budget-resets-with-the-code"
  | "budget-is-not-stored"
  | "counts-bad-shares"
  | "tries-twice-per-exchange"
  | "offer-survives-a-refusal"
  | "shows-two-prompts"
  | "acts-on-half-open-channels"
  | "skips-the-proof"
  | "answers-bye"
  | "trusts-bye"
  | "forgets-channels-with-the-socket"
  | "silent-to-version-2"
  | "silent-to-unknown-requests"
  | "status-before-the-answer"
  | "url-in-status"
  | "poster-for-everyone"
  | "anyone-loads"
  | "any-takeover"
  | "any-scheme"
  | "same-session-starts-again"
  | "same-gen-again"
  | "rev-stands-still"
  | "says-replaced-to-nobody"
  | "no-fresh-token"
  | "never-renews"
  | "drops-early-candidates";

type Body = Record<string, any>;

interface Budget {
  left: number;
  /** When the current wait for one more began. */
  at: number;
  /** Wrong guesses since the last right one. */
  wrong: number;
}

export interface Policy {
  approval: "open" | "onscreen" | "allowlist";
  rotateCode: boolean;
  remember: boolean;
  approvalMethod: "auto" | "screen" | "number";
}

interface Known {
  idk: P.Bytes;
  xpk: P.Bytes;
  name: string;
}
interface Guest extends Known {
  /** When it last owned a session, or was accepted. */
  since: number;
}

interface Channel {
  key: string;
  from: string;
  ch: P.Bytes;
  idk: P.Bytes;
  xpk: P.Bytes;
  keys: { send: P.Bytes; receive: P.Bytes };
  seq: number;
  highest: number;
  id: number;
  line: Line;
  state: "half" | "new" | "waiting" | "accepted";
  offer: number;
  name: string;
  made: number;
  heard: number;
  /** When its line dropped. */
  lost: number | null;
  /** An unconfirmed bye envelope: when to give the channel up. */
  doubt: number | null;
}

interface Exchange {
  key: string;
  psk: P.Bytes;
  at: number;
}

interface Session {
  sid: string;
  mode: string;
  owner: string;
  ownerName: string;
  state: string;
  media: Body | null;
  poster: string | undefined;
  url: string | undefined;
  position: number;
  error: Body | null;
  gen: number;
  rtc: string | null;
  opened: number;
  /** Since when it has been in this state. */
  since: number;
  early: Body[];
}

interface Prompt {
  id: string;
  device: string;
  name: string;
  method: "screen" | "number";
  number: string;
  until: number;
}

export interface ReceiverModelOptions {
  relay: string | null;
  direct?: boolean;
  identity: P.Identity;
  name?: string;
  policy?: Partial<Policy>;
  caps: Body;
  state?: string;
  faults?: Iterable<ReceiverFault>;
  /** Relay host to put in the link, when senders reach the relay at another address than the receiver does. */
  linkRelay?: string;
  /** Where a player that runs by itself is now. Without it, `player` says so. */
  position?: () => number;
  /** Sees every message that decrypts. */
  seen?: (from: string, message: P.Message) => void;
  emit(event: string, fields: Body): void;
}

const BUDGET = 10;
const REFILL = 15 * 60_000;
const SLOW_REFILL = 4 * 3_600_000;
const ACTIVE = new Set(["connecting", "loading", "playing", "paused", "buffering"]);

export class ModelReceiver {
  readonly id: string;
  readonly policy: Policy;
  port: number | undefined;
  private readonly faults: Set<ReceiverFault>;
  private relay: RelayLine | null = null;
  private server: Server<{ line: Line }> | null = null;
  private secret = P.random(16);
  private code = { public: P.randomCode(2), secret: P.randomCode(4) };
  private granted: string | null = null;
  private offerId = 1;
  private offerMade = Date.now();
  private wrongAtCode = 0;
  private wrongNumbers = 0;
  private budget: Budget = { left: BUDGET, at: Date.now(), wrong: 0 };
  private exchanges: Exchange[] = [];
  private readonly handshakes = new Map<string, { hs: P.Handshake; line: Line; at: number; offer: number }>();
  private readonly channels = new Map<string, Channel>();
  private readonly paired = new Map<string, Known>();
  private readonly guests = new Map<string, Guest>();
  private queue: string[] = [];
  private prompt: Prompt | null = null;
  private session: Session | null = null;
  private volume = { level: 50, muted: false };
  private rev = 0;
  private readonly told = new Map<string, number>();
  private readonly ticker: ReturnType<typeof setInterval>;
  private lastStatus = 0;
  private renewed = 0;
  private ttl = 600;

  constructor(private readonly o: ReceiverModelOptions) {
    this.id = o.identity.deviceId;
    this.faults = new Set(o.faults);
    this.policy = { approval: "onscreen", rotateCode: true, remember: true, approvalMethod: "auto", ...o.policy };
    if (o.state) {
      const s = JSON.parse(o.state) as { paired: [string, Body][]; budget: Budget };
      for (const [id, k] of s.paired) this.paired.set(id, { idk: P.unhex(k["idk"]), xpk: P.unhex(k["xpk"]), name: k["name"] });
      if (!this.has("budget-is-not-stored")) this.budget = s.budget;
    }
    if (o.direct) this.listen();
    if (o.relay !== null) this.join(o.relay);
    else this.showOffer();
    this.ticker = setInterval(() => this.tick(), 200);
  }

  private has = (fault: ReceiverFault): boolean => this.faults.has(fault);

  stop(): string {
    for (const c of this.channels.values()) this.send(c, "bye", { reason: "shutdown" });
    clearInterval(this.ticker);
    this.relay?.stop();
    void this.server?.stop(true);
    const paired = [...this.paired].map(([id, k]) => [id, { idk: P.hex(k.idk), xpk: P.hex(k.xpk), name: k.name }]);
    return JSON.stringify({ paired, budget: this.budget });
  }

  // -------------------------------------------------------------- ways in

  private join(relay: string): void {
    this.relay = new RelayLine({
      relay,
      room: this.id,
      role: "receiver",
      identity: this.o.identity,
      signHost: this.has("signs-the-challenge-host") ? (challenge) => challenge : undefined,
      ready: (line, ready) => {
        this.o.emit("online", { online: true });
        void this.register(line);
        const here = new Set(ready.peers);
        for (const c of this.channels.values()) {
          if (c.line.kind !== "relay") continue;
          c.lost = here.has(c.from) ? null : (c.lost ?? Date.now());
          if (c.lost === null && c.state !== "half") {
            this.sendPairState(c);
            if (c.state === "accepted") this.sendStatus(c);
          }
        }
      },
      peer: (id, online) => {
        for (const c of this.channels.values()) if (c.from === id && c.line.kind === "relay") c.lost = online ? null : Date.now();
      },
      envelope: (line, e) => this.envelope(line, e),
      down: () => {
        this.o.emit("online", { online: false });
        if (this.has("forgets-channels-with-the-socket")) this.channels.clear();
      },
    }).start();
  }

  private async register(line: RelayLine): Promise<void> {
    this.renewed = Date.now();
    const post = (token: string) => relayCall(this.o.relay!, "POST", "/v1/pair/code", token, this.granted ? { renew: this.granted } : {});
    try {
      let answer = await post(line.ready!.token);
      if (answer.status === 401 && !this.has("no-fresh-token")) answer = await post(await line.freshToken());
      if (answer.status !== 200) return;
      const { code, ttl } = answer.body;
      if (typeof ttl === "number") this.ttl = ttl;
      if (code !== this.granted) {
        this.granted = code;
        this.newCode();
      }
    } catch {
      this.showOffer();
    }
  }

  private listen(): void {
    const server = Bun.serve<{ line: Line }>({
      port: 0,
      hostname: "0.0.0.0",
      fetch: (request, s) => {
        const line: Line = { kind: "direct", open: true, send: () => {} };
        if (new URL(request.url).pathname === "/v1/ws" && s.upgrade(request, { data: { line } })) return undefined;
        return Response.json({ error: { code: "not_found", message: "No such route" } }, { status: 404 });
      },
      websocket: {
        idleTimeout: 90,
        open: (ws: ServerWebSocket<{ line: Line }>) => {
          ws.data.line.send = (raw) => void ws.sendBinary(raw);
        },
        message: (ws, data) => {
          if (typeof data === "string") {
            if (data === "ping") ws.send("pong");
            return;
          }
          try {
            this.envelope(ws.data.line, P.decodeEnvelope(new Uint8Array(data)));
          } catch {}
        },
        close: (ws) => {
          ws.data.line.open = false;
          for (const c of this.channels.values()) if (c.line === ws.data.line) c.lost = Date.now();
        },
      },
    });
    this.server = server;
    this.port = server.port;
  }

  // -------------------------------------------------------------- the offer

  private showOffer(): void {
    const direct = this.port === undefined ? [] : [`127.0.0.1:${this.port}`];
    const url = P.buildLink({ deviceId: this.id, relay: this.o.linkRelay ?? this.o.relay, direct, secret: this.secret });
    this.o.emit("offer", { code: this.guessesLeft() >= 1 ? `${this.code.public} ${this.code.secret}` : null, url });
  }

  private newCode(): void {
    this.code = { public: this.granted ?? P.randomCode(2), secret: P.randomCode(4) };
    this.wrongAtCode = 0;
    this.exchanges = [];
    if (this.has("budget-resets-with-the-code")) this.budget = { left: BUDGET, at: Date.now(), wrong: 0 };
    this.showOffer();
  }

  rotate(): void {
    this.secret = P.random(16);
    this.offerId++;
    this.offerMade = Date.now();
    this.wrongNumbers = 0;
    this.newCode();
  }

  private guessesLeft(): number {
    const every = this.budget.wrong >= 100 ? SLOW_REFILL : REFILL;
    const gained = Math.floor((Date.now() - this.budget.at) / every);
    if (gained > 0) {
      this.budget.left = Math.min(BUDGET, this.budget.left + gained);
      this.budget.at += gained * every;
    }
    return this.budget.left;
  }

  private spend(): void {
    if (this.budget.left === BUDGET) this.budget.at = Date.now();
    this.budget.left--;
  }

  // -------------------------------------------------------------- envelopes

  private write(line: Line, to: string, type: string, ch: P.Bytes, body: P.Bytes | Body, seq = 0): void {
    line.send(P.encode({ v: 1, from: this.id, to, type, seq, ch, body: body instanceof Uint8Array ? body : P.encode(body as never) } as never));
  }

  private bye(line: Line, to: string, ch: P.Bytes, reason: string, more: Body = {}): void {
    this.write(line, to, "bye", ch, { reason, ...more });
  }

  private envelope(line: Line, e: P.Envelope): void {
    if (e.to !== this.id || !P.isDeviceId(e.from) || !e.ch || e.type.startsWith("relay.")) return;
    if (e.v !== 1) {
      if (e.type !== "bye" && !this.has("silent-to-version-2")) this.bye(line, e.from, e.ch, "unsupported", { proto: [1] });
      return;
    }
    const key = `${e.from} ${P.hex(e.ch)}`;
    try {
      if (e.type === "msg") this.message(line, e, key);
      else if (e.type === "pake.a") this.pake(line, e, key, P.decodeMap(e.body));
      else if (e.type === "hs.1") this.first(line, e, key, P.decodeMap(e.body));
      else if (e.type === "hs.3") this.third(e, key, P.decodeMap(e.body));
      else if (e.type === "bye") this.hint(line, e, key);
    } catch {
      // Whatever is malformed is dropped.
    }
  }

  private hint(line: Line, e: P.Envelope, key: string): void {
    if (this.has("answers-bye")) return this.bye(line, e.from, e.ch!, "unknown_channel");
    const c = this.channels.get(key);
    if (!c) return;
    if (this.has("trusts-bye")) this.close(c);
    else if (c.doubt === null) {
      c.doubt = Date.now() + 5000;
      this.send(c, "ping", {}, { id: c.id++ });
    }
  }

  private pake(line: Line, e: P.Envelope, key: string, { y, code }: Body): void {
    if (this.exchanges.some((x) => x.key === key) || this.handshakes.has(key) || this.channels.has(key)) return;
    if (this.guessesLeft() < 1) return this.limited(line, e);
    if (code !== this.code.public) return this.bye(line, e.from, e.ch!, "bad_code");
    const input = { prs: P.utf8(this.code.secret), sid: e.ch!, ci: P.cpaceCi(e.from, this.id, this.code.public), scalar: P.sampleScalar() };
    let out: { share: P.Bytes; isk: P.Bytes };
    try {
      out = P.cpaceIsk("b", input, y);
    } catch {
      if (this.has("counts-bad-shares")) this.wrong();
      return;
    }
    if (this.exchanges.length >= 4) this.exchanges.shift();
    this.exchanges.push({ key, psk: P.psk("code", out.isk), at: Date.now() });
    this.write(line, e.from, "pake.b", e.ch!, { y: out.share });
  }

  private limited(line: Line, e: P.Envelope): void {
    const every = this.budget.wrong >= 100 ? SLOW_REFILL : REFILL;
    this.bye(line, e.from, e.ch!, "rate_limited", { retryAfter: Math.max(1, Math.ceil((this.budget.at + every - Date.now()) / 1000)) });
  }

  private wrong(): void {
    this.budget.wrong++;
    this.wrongAtCode++;
    if (this.wrongAtCode >= 5 && !this.has("never-replaces-the-code")) this.newCode();
    else if (this.guessesLeft() < 1) this.showOffer();
  }

  private responder(p: P.HandshakeKind, e: P.Envelope, psk?: P.Bytes): P.Handshake {
    return new P.Handshake({
      pattern: P.patternFor(p),
      initiator: false,
      prologue: P.prologue(p, e.from, this.id, e.ch!),
      s: this.o.identity.staticKey,
      psks: psk ? [psk] : [],
    });
  }

  private identityOf(payload: P.Bytes, xpk: P.Bytes, from: string): Known | null {
    const { key, proof } = P.decodeMap(payload) as Body;
    if (!(key instanceof Uint8Array && proof instanceof Uint8Array)) return null;
    if (!this.has("skips-the-proof") && (!P.verifyProof(key, xpk, proof) || P.deviceIdOf(key) !== from)) return null;
    return { idk: key, xpk, name: "" };
  }

  private first(line: Line, e: P.Envelope, key: string, { p, n }: Body): void {
    if (this.handshakes.has(key) || this.channels.has(key)) return;
    if (p === "ik") return this.firstIk(line, e, key, n);
    let psk: P.Bytes;
    if (p === "qr") psk = P.psk("qr", this.secret);
    else if (p === "code") {
      const x = this.exchanges.find((x) => x.key === key);
      if (!x) return this.bye(line, e.from, e.ch!, "bad_code");
      if (this.guessesLeft() < 1) return this.limited(line, e);
      if (!this.has("tries-twice-per-exchange")) this.exchanges = this.exchanges.filter((other) => other !== x);
      psk = x.psk;
      this.spend();
    } else return this.bye(line, e.from, e.ch!, "unsupported", { proto: [1] });
    const hs = this.responder(p, e, psk);
    try {
      hs.read(n);
    } catch {
      if (p === "code") this.wrong();
      return this.bye(line, e.from, e.ch!, "bad_code");
    }
    if (p === "code") {
      this.budget.left++;
      this.budget.wrong = 0;
      this.exchanges = this.exchanges.filter((x) => x.key !== key);
    }
    this.write(line, e.from, "hs.2", e.ch!, { n: hs.write(P.encode({ key: this.o.identity.idk, proof: this.o.identity.proof })) });
    this.handshakes.set(key, { hs, line, at: Date.now(), offer: this.offerId });
  }

  private firstIk(line: Line, e: P.Envelope, key: string, n: P.Bytes): void {
    const known = this.paired.get(e.from) ?? this.guests.get(e.from);
    if (!known) return this.bye(line, e.from, e.ch!, "unpaired");
    const hs = this.responder("ik", e);
    const who = this.identityOf(hs.read(n), hs.rs!, e.from);
    if (!who || !P.equal(who.idk, known.idk) || !P.equal(who.xpk, known.xpk)) return;
    const half = [...this.channels.values()].filter((c) => c.state === "half");
    if (half.length >= 8) this.channels.delete(half.sort((a, b) => a.made - b.made)[0]!.key);
    this.write(line, e.from, "hs.2", e.ch!, { n: hs.write(new Uint8Array(0)) });
    const c = this.channel(key, e, hs, { ...who, name: known.name }, line, "half", this.offerId);
    if (this.has("acts-on-half-open-channels")) this.sendStatus(c);
  }

  private third(e: P.Envelope, key: string, { n }: Body): void {
    const h = this.handshakes.get(key);
    if (!h) return;
    this.handshakes.delete(key);
    const who = this.identityOf(h.hs.read(n), h.hs.rs!, e.from);
    if (!who) return;
    this.channel(key, e, h.hs, who, h.line, "new", h.offer);
    this.limitChannels(key, e.from);
  }

  private channel(key: string, e: P.Envelope, hs: P.Handshake, who: Known, line: Line, state: Channel["state"], offer: number): Channel {
    const now = Date.now();
    const c: Channel = { key, from: e.from, ch: e.ch!, ...who, keys: hs.split(), seq: 0, highest: -1, id: 1, line, state, offer, made: now, heard: now, lost: null, doubt: null };
    this.channels.set(key, c);
    return c;
  }

  private limitChannels(newest: string, from: string): void {
    const mine = [...this.channels.values()].filter((c) => c.from === from && c.state !== "half");
    if (mine.length <= 4) return;
    const oldest = mine.filter((c) => c.key !== newest && c.key !== this.session?.rtc).sort((a, b) => a.heard - b.heard)[0]!;
    this.send(oldest, "bye", { reason: "done" });
    this.close(oldest);
  }

  // -------------------------------------------------------------- messages

  private send(c: Channel, type: string, body: Body = {}, more: Body = {}): void {
    const seq = c.seq++;
    const plaintext = P.encode({ type, body, ...more } as never);
    this.write(c.line, c.from, "msg", c.ch, P.seal(c.keys.send, seq, new Uint8Array(0), plaintext), seq);
  }

  private message(line: Line, e: P.Envelope, key: string): void {
    const c = this.channels.get(key);
    const now = Date.now();
    if (!c) {
      if (now - (this.told.get(e.from) ?? 0) < 1000) return;
      this.told.set(e.from, now);
      return this.bye(line, e.from, e.ch!, "unknown_channel");
    }
    if (e.seq <= c.highest && !this.has("accepts-replays")) return;
    if (this.has("forged-seq-counts")) c.highest = Math.max(c.highest, e.seq);
    const plaintext = P.open(c.keys.receive, e.seq, new Uint8Array(0), e.body);
    c.highest = Math.max(c.highest, e.seq);
    c.line = line;
    c.lost = null;
    c.doubt = null;
    c.heard = now;
    if (c.state === "half") {
      c.state = "accepted";
      this.limitChannels(key, c.from);
    }
    const m = P.decodeMessage(plaintext);
    this.o.seen?.(c.from, m);
    const late: (() => void)[] = [];
    const reply = (type: string, body: Body = {}): void => {
      if (m.id === undefined) return;
      const send = (): void => this.send(c, type, body, { re: m.id });
      if (this.has("status-before-the-answer")) late.push(send);
      else send();
    };
    const before = this.rev;
    try {
      this.handle(c, m.type, m.body as Body, reply, m.id !== undefined);
    } catch (error) {
      reply("error", { code: "bad_request", message: error instanceof Error ? error.message : "malformed" });
    }
    if (this.rev !== before) this.broadcast();
    for (const send of late) send();
  }

  private handle(c: Channel, type: string, b: Body, reply: (type: string, body?: Body) => void, isRequest: boolean): void {
    const no = (code: string, more: Body = {}): void => reply("error", { code, message: code.replaceAll("_", " "), ...more });
    const ok = (): void => reply("ok");
    if (type === "hello") {
      if (typeof b["name"] === "string") c.name = b["name"];
      reply("hello", { name: this.o.name ?? "Conformance receiver", kind: "tv", app: "contrail-conformance/0.1.0", proto: [1] });
      return this.opening(c);
    }
    if (type === "ping") return ok();
    if (type === "bye") {
      this.close(c);
      return;
    }
    if (type === "ok" || type === "error") return;
    if (type === "pair.answer") return this.number(c, b, ok, no);
    if (c.state !== "accepted") return no("not_approved");
    switch (type) {
      case "caps":
        return;
      case "pair.forget":
        this.paired.delete(c.from);
        this.guests.delete(c.from);
        ok();
        for (const other of this.of(c.from)) {
          if (other !== c) this.send(other, "bye", { reason: "forgotten" });
          this.close(other);
        }
        return;
      case "status.get":
        return reply("status", this.statusFor(c));
      case "session.open":
        return this.open(c, b, ok, no);
      case "session.close":
      case "media.load":
      case "rtc.offer":
      case "rtc.ice":
        return this.owners(c, type, b, reply, ok, no);
      case "play":
      case "pause":
      case "stop":
      case "seek":
      case "volume":
        return this.control(type, c, b, ok, no);
      default:
        if (isRequest && !this.has("silent-to-unknown-requests")) no("unsupported");
    }
  }

  // -------------------------------------------------------------- approval

  private of = (device: string): Channel[] => [...this.channels.values()].filter((c) => c.from === device && c.state !== "half");

  private opening(c: Channel): void {
    if (this.paired.has(c.from) || this.guests.has(c.from)) c.state = "accepted";
    if (c.state === "accepted") {
      this.sendPairState(c);
      this.send(c, "caps", this.o.caps);
      this.sendStatus(c);
      return;
    }
    if (this.policy.approval === "allowlist") return this.deny(c.from, "policy");
    if (this.policy.approval === "open") return this.accept(c.from, false);
    c.state = "waiting";
    if (!this.queue.includes(c.from)) this.queue.push(c.from);
    this.nextPrompt();
    this.sendPairState(c);
  }

  private pendingBody(device: string): Body {
    const p = this.prompt?.device === device ? this.prompt : null;
    return { state: "pending", ...(p ? { method: p.method, timeout: Math.max(0, Math.ceil((p.until - Date.now()) / 1000)) } : {}) };
  }

  private sendPairState(c: Channel): void {
    if (c.state === "accepted") this.send(c, "pair.state", { state: "accepted", remember: this.paired.has(c.from) });
    else this.send(c, "pair.state", this.pendingBody(c.from));
  }

  private nextPrompt(): void {
    if (this.has("shows-two-prompts")) {
      for (const device of this.queue.slice(1)) this.o.emit("approval", { approval: `extra-${device}`, name: this.of(device)[0]?.name, method: "screen" });
    }
    const device = this.queue[0];
    if (this.prompt || device === undefined) return;
    const method = this.policy.approvalMethod === "screen" ? "screen" : "number";
    this.prompt = {
      id: P.hex(P.random(4)),
      device,
      name: this.of(device).at(-1)?.name ?? "",
      method,
      number: String(P.littleEndian(P.random(4)) % 100n).padStart(2, "0"),
      until: Date.now() + 60_000,
    };
    this.o.emit("approval", { approval: this.prompt.id, name: this.prompt.name, method, ...(method === "number" ? { number: this.prompt.number } : {}) });
    for (const c of this.of(device)) if (c.state === "waiting") this.sendPairState(c);
  }

  private closePrompt(device: string): void {
    this.queue = this.queue.filter((d) => d !== device);
    if (this.prompt?.device !== device) return;
    this.o.emit("approval.closed", { approval: this.prompt.id });
    this.prompt = null;
    setTimeout(() => this.nextPrompt(), 100);
  }

  approve(approval: string, allow: boolean, remember: boolean): boolean {
    if (this.prompt?.id !== approval) return false;
    const { device } = this.prompt;
    if (allow) this.accept(device, remember);
    else this.turnDown(device, "declined");
    return true;
  }

  private number(c: Channel, b: Body, ok: () => void, no: (code: string) => void): void {
    if (typeof b["number"] !== "string") return no("bad_request");
    if (c.state === "accepted") return ok();
    if (this.prompt?.device !== c.from || this.prompt.method !== "number") return no("wrong_number");
    if (b["number"] === this.prompt.number) {
      ok();
      return this.accept(c.from, this.policy.remember);
    }
    no("wrong_number");
    if (++this.wrongNumbers >= 3) this.turnDown(c.from, "wrong_number");
  }

  private accept(device: string, remember: boolean): void {
    const channels = this.of(device);
    const last = channels.at(-1);
    if (!last) return;
    const { idk, xpk, name } = last;
    if (remember) this.paired.set(device, { idk, xpk, name });
    else this.guests.set(device, { idk, xpk, name, since: Date.now() });
    for (const c of channels) {
      c.state = "accepted";
      this.sendPairState(c);
      this.send(c, "caps", this.o.caps);
      this.sendStatus(c);
    }
    this.closePrompt(device);
  }

  private deny(device: string, reason: string): void {
    for (const c of this.of(device)) {
      this.send(c, "pair.state", { state: "denied", reason });
      this.close(c);
    }
    this.closePrompt(device);
  }

  private turnDown(device: string, reason: string): void {
    const old = this.offerId;
    this.deny(device, reason);
    if (this.has("offer-survives-a-refusal")) return;
    for (const c of [...this.channels.values()]) if (c.state === "waiting" && c.offer <= old) this.deny(c.from, "expired");
    this.rotate();
  }

  private close(c: Channel): void {
    this.channels.delete(c.key);
    if (this.queue.includes(c.from) && this.of(c.from).length === 0) this.closePrompt(c.from);
  }

  // -------------------------------------------------------------- sessions

  private statusFor(c: Channel): Body {
    const s = this.session;
    const owner = s?.owner === c.from;
    const media = s?.media && {
      ...s.media,
      ...(s.poster !== undefined && (owner || this.has("poster-for-everyone")) ? { poster: s.poster } : {}),
      ...(this.has("url-in-status") && s.url ? { url: s.url } : {}),
      position: this.o.position?.() ?? s.position,
    };
    return {
      rev: this.rev,
      state: s?.state ?? "idle",
      ...(s ? { session: { sid: s.sid, mode: s.mode, owner: { id: s.owner, name: s.ownerName } } } : {}),
      ...(media ? { media } : {}),
      volume: { ...this.volume },
      ...(s?.error ? { error: s.error } : {}),
    };
  }

  private sendStatus = (c: Channel): void => this.send(c, "status", this.statusFor(c));

  private changed(): void {
    this.rev++;
  }

  private broadcast(): void {
    if (this.has("rev-stands-still")) this.rev = 1;
    this.lastStatus = Date.now();
    for (const c of this.channels.values()) if (c.state === "accepted") this.sendStatus(c);
  }

  private open(c: Channel, b: Body, ok: () => void, no: (code: string, more?: Body) => void): void {
    const { sid, mode, takeover } = b;
    if (typeof sid !== "string" || !/^[A-Za-z0-9_-]{8,32}$/.test(sid) || typeof mode !== "string") return no("bad_request");
    const s = this.session;
    if (s?.sid === sid && s.owner === c.from && !this.has("same-session-starts-again")) return ok();
    if (!["url", "mirror", "file"].includes(mode) || !this.o.caps["modes"].includes(mode)) return no("not_supported");
    if (s && s.owner !== c.from && ACTIVE.has(s.state)) {
      const named = this.has("any-takeover") ? takeover !== undefined : takeover === s.sid;
      if (!named) return no("busy", { owner: s.ownerName });
    }
    ok();
    if (s) this.end(s.owner === c.from ? null : "replaced", false);
    const now = Date.now();
    this.session = {
      sid,
      mode,
      owner: c.from,
      ownerName: c.name,
      state: "connecting",
      media: null,
      poster: undefined,
      url: undefined,
      position: 0,
      error: null,
      gen: 0,
      rtc: null,
      opened: now,
      since: now,
      early: [],
    };
    this.o.emit("player", { order: "open", sid, mode });
    this.changed();
  }

  /** `reason` is null when the owner asked for it, who then needs no telling. */
  end(reason: string | null, toIdle = true): void {
    const s = this.session;
    if (!s) return;
    this.session = null;
    this.o.emit("player", { order: "close", sid: s.sid });
    const guest = this.guests.get(s.owner);
    if (guest) guest.since = Date.now();
    if (reason !== null && !(reason === "replaced" && this.has("says-replaced-to-nobody")))
      for (const c of this.of(s.owner)) if (c.state === "accepted") this.send(c, "session.close", { sid: s.sid, reason });
    if (toIdle) this.changed();
    if (reason === "receiver" && guest) {
      this.guests.delete(s.owner);
      for (const c of this.of(s.owner)) {
        this.send(c, "bye", { reason: "expired" });
        this.close(c);
      }
    }
    if (toIdle && this.policy.rotateCode) this.rotate();
  }

  endByReceiver(): void {
    this.end("receiver");
    this.broadcast();
  }

  private owners(c: Channel, type: string, b: Body, reply: (type: string, body?: Body) => void, ok: () => void, no: (code: string, more?: Body) => void): void {
    const s = this.session;
    if (!s || b["sid"] !== s.sid) return no("no_session");
    if (s.owner !== c.from && !(type === "media.load" && this.has("anyone-loads"))) return no("busy", { owner: s.ownerName });
    if (type === "session.close") {
      ok();
      return this.end(null);
    }
    if (type === "rtc.ice") {
      const { gen, candidate, mid, mline } = b;
      if (gen > s.gen) {
        if (!this.has("drops-early-candidates")) s.early.push(b);
      } else if (gen === s.gen) this.o.emit("player", { order: "rtc.ice", sid: s.sid, gen, candidate, mid, mline });
      return;
    }
    if (type === "rtc.offer") {
      const { gen, sdp } = b;
      if (!P.isUint(gen) || typeof sdp !== "string") return no("bad_request");
      if (gen < s.gen || (gen === s.gen && !this.has("same-gen-again"))) return no("bad_request");
      if (s.mode === "url") return no("not_supported");
      s.gen = gen;
      s.rtc = c.key;
      this.answers.set(gen, (sdpOut) => reply("rtc.answer", { sid: s.sid, gen, sdp: sdpOut }));
      this.o.emit("player", { order: "rtc.offer", sid: s.sid, gen, sdp });
      const early = s.early.filter((x) => x["gen"] === gen);
      s.early = s.early.filter((x) => x["gen"] > gen);
      for (const x of early) this.owners(c, "rtc.ice", x, reply, ok, no);
      return;
    }
    const { url, file, mime, title, poster, startAt, paused } = b;
    if ((url === undefined) === (file === undefined)) return no("bad_request");
    if (s.mode === "mirror" || (url !== undefined && s.mode !== "url") || (file !== undefined && s.mode !== "file")) return no("bad_request");
    const web = (u: unknown): boolean => typeof u === "string" && u.length <= 8192 && URL.canParse(u) && /^https?:$/.test(new URL(u).protocol);
    if (!this.has("any-scheme") && ((url !== undefined && !web(url)) || (poster !== undefined && !web(poster)))) return no("bad_request");
    if (mime !== undefined && !(this.o.caps["mime"] ?? []).includes(mime)) return no("format");
    ok();
    const image = typeof mime === "string" && mime.startsWith("image/");
    s.media = { ...(title === undefined ? {} : { title }), ...(mime === undefined ? {} : { mime }), live: false, seekable: !image };
    s.poster = poster;
    s.url = url;
    s.position = startAt ?? 0;
    s.error = null;
    this.to(s, "loading");
    this.o.emit("player", { order: "load", sid: s.sid, url, file, mime, title, poster, startAt, paused });
    this.changed();
  }

  private readonly answers = new Map<number, (sdp: string) => void>();

  rtcAnswer(gen: number, sdp: string): void {
    this.answers.get(gen)?.(sdp);
    this.answers.delete(gen);
  }

  /** A candidate that the receiver's own WebRTC found. */
  rtcIce(candidate: string): void {
    const s = this.session;
    const c = s?.rtc ? this.channels.get(s.rtc) : undefined;
    if (s && c) this.send(c, "rtc.ice", { sid: s.sid, gen: s.gen, candidate });
  }

  private control(type: string, c: Channel, b: Body, ok: () => void, no: (code: string) => void): void {
    const s = this.session;
    if (type === "volume") {
      const { level, muted } = b;
      if (level !== undefined && !(P.isUint(level) && level <= 100)) return no("bad_request");
      if (muted !== undefined && typeof muted !== "boolean") return no("bad_request");
      if (this.o.caps["volume"] !== true) return no("not_supported");
      ok();
      this.volume = { level: level ?? this.volume.level, muted: muted ?? this.volume.muted };
      this.o.emit("player", { order: "volume", ...this.volume });
      return this.changed();
    }
    if (type === "seek" && !P.isUint(b["position"])) return no("bad_request");
    if (!s || (b["sid"] !== undefined && b["sid"] !== s.sid)) return no("no_session");
    if (type === "stop") {
      ok();
      return this.end(s.owner === c.from ? null : "stopped");
    }
    if (s.mode === "mirror") return no("not_supported");
    if (!s.media || s.state === "ended" || s.state === "error" || s.state === "connecting") return no("no_session");
    if (type === "seek") {
      if (!s.media["seekable"]) return no("not_supported");
      ok();
      s.position = b["position"];
      this.o.emit("player", { order: "seek", position: s.position });
      return this.changed();
    }
    ok();
    const wanted = type === "play" ? "playing" : "paused";
    if (s.state === wanted) return;
    this.o.emit("player", { order: type });
    if (s.state === "playing" || s.state === "paused") {
      this.to(s, wanted);
      this.changed();
    }
  }

  private to(s: Session, state: string): void {
    if (s.state !== state) s.since = Date.now();
    s.state = state;
  }

  /** What the media player says. */
  player(state: string, b: Body): void {
    const s = this.session;
    if (!s) return;
    this.to(s, state);
    if (b["position"] !== undefined) s.position = b["position"];
    if (b["error"] !== undefined) s.error = b["error"];
    if (state === "error") s.error ??= { code: "internal", message: "It failed" };
    if (s.media) for (const k of ["duration", "live", "seekable"]) if (b[k] !== undefined) s.media[k] = b[k];
    this.changed();
    this.broadcast();
  }

  // -------------------------------------------------------------- time

  private tick(): void {
    const now = Date.now();
    this.exchanges = this.exchanges.filter((x) => now - x.at < 10_000);
    for (const [key, h] of this.handshakes) if (now - h.at > 10_000) this.handshakes.delete(key);
    for (const c of [...this.channels.values()]) {
      if (c.state === "half" && now - c.made > 10_000) this.close(c);
      else if (c.lost !== null && now - c.lost > 60_000) this.close(c);
      else if (c.doubt !== null && now > c.doubt) this.close(c);
    }
    if (this.prompt && now > this.prompt.until) this.turnDown(this.prompt.device, "timeout");
    for (const [id, g] of this.guests)
      if (this.session?.owner === id) g.since = now;
      else if (now - g.since > 600_000) {
        this.guests.delete(id);
        for (const c of this.of(id)) {
          this.send(c, "bye", { reason: "expired" });
          this.close(c);
        }
      }
    if (this.policy.rotateCode && now - this.offerMade > 3_600_000) this.rotate();
    if (this.relay?.open && now - this.renewed > this.ttl * 500 && !this.has("never-renews")) void this.register(this.relay);
    const s = this.session;
    const before = this.rev;
    if (s) {
      const held = now - s.since;
      if (s.state === "ended" && held > 3000) this.end("ended");
      else if (s.state === "error" && held > 10_000) this.end("error");
      else if (s.state === "connecting" && !s.media && s.gen === 0 && now - s.opened > 30_000) this.end("timeout");
      else if (s.state === "paused" && held > 3_600_000) this.end("timeout");
      else if (s.state === "playing" && now - this.lastStatus > 9000) this.broadcast();
    }
    if (this.rev !== before) this.broadcast();
  }
}
