import { Failure, Inbox, check, equal, fail, sleep, within } from "../harness/check.ts";
import * as P from "../protocol/index.ts";
import { ApiChecker } from "../schema/openapi.ts";

export interface TlsOptions {
  rejectUnauthorized?: boolean;
  ca?: string;
}

export interface Answer {
  status: number;
  headers: Headers;
  body: any;
  text: string;
}

export interface Closed {
  code: number;
  reason: string;
}

export interface Got {
  envelope: P.Envelope;
  raw: P.Bytes;
}

export const describeEnvelope = (e: P.Envelope): string => {
  const ids = `${e.type} ${e.from} -> ${e.to} seq ${e.seq}`;
  if (!e.type.startsWith("relay.") && e.type !== "bye" && !e.type.startsWith("pake")) return `${ids}, ${e.body.length} bytes`;
  try {
    return `${ids} ${JSON.stringify(P.toJson(P.decode(e.body)))}`;
  } catch {
    return `${ids}, body is not CBOR`;
  }
};

export class RelaySocket {
  readonly frames = new Inbox<Got>("the relay", (g) => describeEnvelope(g.envelope));
  readonly texts = new Inbox<string>("the relay");
  readonly closed: Promise<Closed>;
  closedWith: Closed | null = null;
  closedAt = 0;
  challenge!: { nonce: P.Bytes; host: string; time: number; proto: number[] };
  challengeAt = 0;
  ready!: { id: string; online: boolean; peers?: string[]; token: string; expires: number; ping: number };
  private seq = 1;
  private pinger: ReturnType<typeof setInterval> | undefined;

  constructor(
    readonly ws: WebSocket,
    readonly room: string,
    readonly host: string,
  ) {
    ws.binaryType = "arraybuffer";
    this.closed = new Promise((resolve) => {
      ws.addEventListener("close", (e) => {
        this.closedWith = { code: e.code, reason: e.reason };
        this.closedAt = performance.now();
        clearInterval(this.pinger);
        const gone = new Failure("the relay closed the socket", "an open socket", `close code ${e.code} ${e.reason}`);
        this.frames.break(gone);
        this.texts.break(gone);
        resolve(this.closedWith);
      });
    });
    ws.addEventListener("message", (e) => {
      if (typeof e.data === "string") {
        this.texts.push(e.data);
        return;
      }
      const raw = new Uint8Array(e.data as ArrayBuffer);
      try {
        this.frames.push({ envelope: P.decodeEnvelope(raw), raw });
      } catch (error) {
        this.frames.break(new Failure(`the relay sent a frame that is not an envelope: ${error}`, "an envelope", P.hex(raw.subarray(0, 100))));
      }
    });
  }

  send(raw: P.Bytes | string): void {
    this.ws.send(raw as never);
  }

  envelope(from: string, to: string, type: string, over: Partial<P.Envelope> & P.CborMap = {}): P.Envelope {
    return { v: 1, from, to, type, seq: this.seq++, body: P.encode({}), ...over };
  }

  sendEnvelope(from: string, to: string, type: string, over: Partial<P.Envelope> & P.CborMap = {}): P.Envelope {
    const e = this.envelope(from, to, type, over);
    this.send(P.encode(e as never));
    return e;
  }

  async receive(type: string, timeout = 5000): Promise<{ got: Got; body: Record<string, any> }> {
    const got = await this.frames.next((g) => g.envelope.type === type, type, timeout);
    return { got, body: P.decodeMap(got.envelope.body) as Record<string, any> };
  }

  async readChallenge(): Promise<void> {
    const { got, body } = await this.receive("relay.challenge");
    this.challengeAt = performance.now();
    equal(got.envelope.from, "relay", "from of relay.challenge");
    this.challenge = body as RelaySocket["challenge"];
    check(this.challenge.nonce instanceof Uint8Array, "relay.challenge has no nonce", "32 bytes", this.challenge.nonce);
  }

  auth(identity: P.Identity, role: string, over: P.CborMap = {}, envelope: Partial<P.Envelope> = {}): P.Bytes {
    const sig = P.signRelayAuth(identity.idSeed, this.host, this.room, role, this.challenge.nonce);
    const body = P.encode({ key: identity.idk, role, host: this.host, sig, app: "contrail-conformance/0.1.0", ...over });
    return P.encode(this.envelope(identity.deviceId, "relay", "relay.auth", { body, ...envelope }) as never);
  }

  async waitReady(): Promise<void> {
    const { got, body } = await this.receive("relay.ready");
    equal(got.envelope.from, "relay", "from of relay.ready");
    this.ready = body as RelaySocket["ready"];
    const every = Math.max(1, Math.min(this.ready.ping, 25)) * 1000;
    this.pinger = setInterval(() => this.ws.readyState === WebSocket.OPEN && this.ws.send("ping"), every);
  }

  stopPinging(): void {
    clearInterval(this.pinger);
  }

  async close(code = 1000): Promise<void> {
    clearInterval(this.pinger);
    if (this.closedWith) return;
    this.ws.close(code);
    await within(3000, "closing", this.closed).catch(() => {});
  }

  async expectClose(codes: number[], why: string, timeout = 4000): Promise<Closed> {
    const c = await Promise.race([this.closed, sleep(timeout).then(() => null)]);
    const wanted = `close code ${codes.join(" or ")}`;
    if (c === null) return fail(`the socket stayed open after ${why}`, `${wanted} within ${timeout / 1000} s`, "an open socket");
    if (!codes.includes(c.code)) fail(`the socket closed with the wrong code after ${why}`, wanted, `close code ${c.code} ${c.reason}`);
    return c;
  }
}

/** Keeps the suite below the rates that section 16 promises to every client address. */
class Gate {
  private readonly times: number[] = [];
  private turn: Promise<void> = Promise.resolve();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  pass(): Promise<void> {
    this.turn = this.turn.then(async () => {
      for (;;) {
        const now = performance.now();
        while (this.times.length > 0 && now - this.times[0]! > this.windowMs) this.times.shift();
        if (this.times.length < this.limit) break;
        await sleep(this.windowMs - (now - this.times[0]!) + 50);
      }
      this.times.push(performance.now());
    });
    return this.turn;
  }
}

export interface TargetOptions {
  tls?: TlsOptions;
  /** The host value to sign with, when it is not the one in the URL. */
  host?: string;
  log?: (line: string) => void;
}

export class RelayTarget {
  readonly origin: URL;
  readonly host: string;
  readonly sockets = new Gate(58, 61_000);
  readonly lookups = new Gate(58, 61_000);
  private readonly open = new Set<RelaySocket>();
  api!: ApiChecker;
  info!: { features: string[]; host: string; protocol: number[]; maxEnvelope: number; software: string };

  constructor(
    url: string,
    private readonly options: TargetOptions = {},
  ) {
    this.origin = new URL(P.relayOrigin(url).origin);
    this.host = options.host ?? this.origin.host;
  }

  async prepare(): Promise<void> {
    this.api = await ApiChecker.load("relay");
    let answer: Answer;
    try {
      answer = await this.request("GET", "/.well-known/contrail", { unchecked: true });
    } catch (e) {
      throw new Error(`Cannot reach ${this.origin.origin}: ${e instanceof Error ? e.message : e}`);
    }
    if (answer.status !== 200 || !Array.isArray(answer.body?.features))
      throw new Error(`${this.origin.origin}/.well-known/contrail does not look like a Contrail relay (status ${answer.status})`);
    this.info = answer.body;
  }

  has(feature: string): boolean {
    return this.info.features.includes(feature);
  }

  async request(
    method: string,
    path: string,
    o: { token?: string | undefined; body?: unknown; rawBody?: string; headers?: Record<string, string>; unchecked?: boolean; ungated?: boolean } = {},
  ): Promise<Answer> {
    if (path.startsWith("/v1/pair/code/") && !o.ungated) await this.lookups.pass();
    const headers: Record<string, string> = { ...o.headers };
    if (o.token !== undefined) headers["Authorization"] = `Bearer ${o.token}`;
    const body = o.rawBody ?? (o.body === undefined ? undefined : JSON.stringify(o.body));
    if (body !== undefined) headers["Content-Type"] ??= "application/json";
    const response = await fetch(new URL(path, this.origin), {
      method,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      ...(body === undefined ? {} : { body }),
      ...(this.options.tls ? { tls: this.options.tls } : {}),
    } as RequestInit);
    const text = await response.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    const answer = { status: response.status, headers: response.headers, body: json as any, text };
    if (!o.unchecked && method !== "OPTIONS") {
      const wrong = this.api.problem(method, path.split("?")[0]!, answer.status, response.headers.get("content-type"), json, response.headers);
      if (wrong)
        fail(`${method} ${path} does not match openapi/relay.yaml: ${wrong}`, "an answer as in the OpenAPI file", `${answer.status} ${text.slice(0, 300)}`);
    }
    return answer;
  }

  /** Opens a socket and waits until it is up. Null when the relay refused it. */
  async tryOpen(room: string): Promise<RelaySocket | null> {
    const url = `${this.origin.protocol === "https:" ? "wss" : "ws"}://${this.origin.host}/v1/ws?room=${room}`;
    const Socket = WebSocket as unknown as new (url: string, options?: unknown) => WebSocket;
    const ws = new Socket(url, this.options.tls ? { tls: this.options.tls } : undefined);
    const socket = new RelaySocket(ws, room, this.host);
    const opened = await new Promise<boolean>((resolve) => {
      ws.addEventListener("open", () => resolve(true));
      ws.addEventListener("error", () => resolve(false));
      ws.addEventListener("close", () => resolve(false));
    });
    if (!opened) return null;
    this.open.add(socket);
    void socket.closed.then(() => this.open.delete(socket));
    return socket;
  }

  async connect(room: string): Promise<RelaySocket> {
    for (let attempt = 0; ; attempt++) {
      await this.sockets.pass();
      const socket = await this.tryOpen(room);
      if (socket) {
        await socket.readChallenge();
        return socket;
      }
      const probe = await this.request("GET", `/v1/ws?room=${room}`, { unchecked: true });
      if (probe.status !== 429 || attempt === 2)
        fail("the relay refused a WebSocket", "101 Switching Protocols", `a refusal. The same request without an upgrade gets ${probe.status} ${probe.text.slice(0, 200)}`);
      const wait = Math.min(65, Number(probe.headers.get("retry-after")) || 5);
      this.options.log?.(`The relay limits this address. Waiting ${wait} s, as it asks.`);
      await sleep(wait * 1000 + 200);
    }
  }

  async signIn(identity: P.Identity, room: string, role: "receiver" | "sender" = identity.deviceId === room ? "receiver" : "sender"): Promise<RelaySocket> {
    const socket = await this.connect(room);
    socket.send(socket.auth(identity, role));
    await socket.waitReady();
    return socket;
  }

  receiver = (identity: P.Identity): Promise<RelaySocket> => this.signIn(identity, identity.deviceId, "receiver");
  sender = (identity: P.Identity, receiver: P.Identity): Promise<RelaySocket> => this.signIn(identity, receiver.deviceId, "sender");

  async closeAll(): Promise<void> {
    await Promise.all([...this.open].map((s) => s.close()));
  }
}
