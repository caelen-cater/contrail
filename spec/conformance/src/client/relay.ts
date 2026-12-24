import type { Server, ServerWebSocket } from "bun";
import { Failure, Inbox } from "../harness/check.ts";
import * as P from "../protocol/index.ts";
import { describeEnvelope } from "../relay/client.ts";

export interface HttpCall {
  method: string;
  path: string;
  token: string | undefined;
  body: string;
  at: number;
}

export interface Arrival {
  envelope: P.Envelope;
  raw: P.Bytes;
  socket: DeviceSocket;
}

interface Data {
  room: string | null;
  socket: DeviceSocket;
}

/** One socket of the device under test, seen from the other end. */
export class DeviceSocket {
  ws!: ServerWebSocket<Data>;
  nonce = P.random(32);
  id: string | null = null;
  role: string | null = null;
  auth: Record<string, unknown> | null = null;
  readonly openedAt = performance.now();
  readonly pings: number[] = [];
  closedWith: { code: number; at: number } | null = null;
  readonly closed: Promise<void>;
  private readonly end: () => void;

  constructor(
    /** null for a direct connection. */
    readonly room: string | null,
    readonly path: string,
  ) {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.closed = promise;
    this.end = resolve;
  }

  send(raw: P.Bytes | string): void {
    if (typeof raw === "string") this.ws.send(raw);
    else this.ws.sendBinary(raw);
  }

  /** Something in the relay's name. */
  relay(type: string, body: P.CborMap, over: Partial<P.Envelope> = {}): void {
    const to = this.id ?? this.room ?? "";
    this.send(P.encode({ v: 1, from: "relay", to, type, seq: 0, body: P.encode(body), ...over } as never));
  }

  close(code = 1001): void {
    this.ws.close(code);
  }

  over(code: number): void {
    this.closedWith = { code, at: performance.now() };
    this.end();
  }
}

export interface Behaviour {
  /** host in relay.challenge. A device must not trust it. */
  challengeHost?: string;
  /** Fields of relay.ready that differ. */
  ready?: () => P.CborMap;
  /** Takes over after relay.auth. True: nothing else happens. */
  onAuth?: (socket: DeviceSocket) => boolean;
  ping?: number;
  pong?: boolean;
  /** Answers POST /v1/pair/code. */
  register?: (body: Record<string, unknown>, token: string | undefined) => { status: number; body: unknown };
  /** Public halves the relay knows. */
  codes: Map<string, string>;
}

/**
 * The relay that client tests use. It is as honest as each test wants it to
 * be. It also takes direct connections (section 6), which start without
 * relay.challenge.
 */
export class FakeRelay {
  readonly server: Server<Data>;
  readonly host: string;
  readonly calls = new Inbox<HttpCall>("the device's HTTP calls");
  /** Sockets, once signed in. Direct ones at once. */
  readonly sockets = new Inbox<DeviceSocket>("the device's sockets", (s) => `a socket on ${s.path}`);
  readonly auths = new Inbox<DeviceSocket>("the device's sign-ins", (s) => `${s.role} ${s.id}`);
  readonly arrivals: Inbox<Arrival>;
  readonly behaviour: Behaviour = { codes: new Map() };
  readonly problems: string[] = [];
  /** Everything the relay can see, to look for secrets in. */
  readonly seen: P.Bytes[] = [];
  current: DeviceSocket | null = null;
  onArrival: ((a: Arrival) => boolean) | null = null;
  private readonly tokens = new Map<string, DeviceSocket>();

  /** Servers of one test share their arrivals, since a channel may move between them. */
  constructor(
    private readonly kind: "relay" | "direct" = "relay",
    arrivals?: Inbox<Arrival>,
  ) {
    this.arrivals = arrivals ?? new Inbox<Arrival>("the device", (a) => describeEnvelope(a.envelope));
    this.server = Bun.serve<Data>({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request, server) => this.http(request, server),
      websocket: {
        idleTimeout: 0,
        maxPayloadLength: 1 << 20,
        open: (ws) => {
          ws.data.socket.ws = ws;
          this.opened(ws.data.socket);
        },
        message: (ws, data) => this.frame(ws.data.socket, data),
        close: (ws, code) => {
          ws.data.socket.over(code);
          if (this.current === ws.data.socket) this.current = null;
        },
      },
    });
    this.host = `127.0.0.1:${this.server.port}`;
  }

  problem(text: string): void {
    if (this.problems.length < 20) this.problems.push(text);
  }

  private async http(request: Request, server: Server<Data>): Promise<Response | undefined> {
    const url = new URL(request.url);
    const path = url.pathname + url.search;
    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const room = url.searchParams.get("room");
      if (url.pathname !== "/v1/ws") {
        this.problem(`the device opened a socket on ${path}, not on /v1/ws`);
        return new Response(null, { status: 404 });
      }
      if (this.kind === "relay" && !P.isDeviceId(room)) this.problem(`the device opened ${path} without a room`);
      const socket = new DeviceSocket(this.kind === "relay" ? room : null, path);
      server.upgrade(request, { data: { room, socket } });
      return undefined;
    }
    const token = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
    const body = await request.text();
    this.calls.push({ method: request.method, path, token, body, at: performance.now() });
    this.seen.push(P.utf8(`${path} ${JSON.stringify([...request.headers])} ${body}`));
    const json = (status: number, value: unknown): Response =>
      Response.json(value, { status, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "Retry-After" } });
    const error = (status: number, code: string): Response => json(status, { error: { code, message: code } });
    if (url.pathname === "/.well-known/contrail")
      return json(200, { software: "contrail-conformance/0.1.0", protocol: [1], host: this.host, features: ["pair-code", "turn"], maxEnvelope: 65_536 });
    const code = /^\/v1\/pair\/code\/([^/]+)$/.exec(url.pathname)?.[1];
    if (code !== undefined) {
      const deviceId = this.behaviour.codes.get(decodeURIComponent(code));
      return deviceId === undefined ? error(404, "not_found") : json(200, { deviceId });
    }
    if (request.method !== "POST") return error(404, "not_found");
    if (token === undefined || !this.tokens.has(token)) return error(401, "unauthorized");
    if (url.pathname === "/v1/turn") return json(200, { iceServers: [], ttl: 3600 });
    if (url.pathname === "/v1/pair/code") {
      let parsed: Record<string, unknown>;
      try {
        parsed = body === "" ? {} : JSON.parse(body);
      } catch {
        return error(400, "bad_request");
      }
      const answer = this.behaviour.register?.(parsed, token) ?? { status: 200, body: { code: "K7", ttl: 600 } };
      return json(answer.status, answer.body);
    }
    return error(404, "not_found");
  }

  private opened(socket: DeviceSocket): void {
    if (this.kind === "direct") {
      this.current = socket;
      this.sockets.push(socket);
      return;
    }
    socket.relay("relay.challenge", { nonce: socket.nonce, host: this.behaviour.challengeHost ?? this.host, time: Date.now(), proto: [1] });
  }

  private frame(socket: DeviceSocket, data: string | Buffer): void {
    if (typeof data === "string") {
      if (data === "ping") {
        socket.pings.push(performance.now());
        if (this.behaviour.pong !== false) socket.send("pong");
      } else this.problem(`the device sent the text frame ${JSON.stringify(data.slice(0, 100))}, and only ping is allowed`);
      return;
    }
    this.take(socket, new Uint8Array(data));
  }

  /** One binary frame from the device under test. */
  take(socket: DeviceSocket, raw: P.Bytes): void {
    this.seen.push(raw);
    let envelope: P.Envelope;
    try {
      envelope = P.decodeEnvelope(raw);
    } catch (e) {
      this.problem(`the device sent a frame that is not an envelope (${e instanceof Error ? e.message : e}): ${P.hex(raw.subarray(0, 60))}`);
      return;
    }
    this.inspect(socket, envelope, raw);
    if (socket.room !== null && socket.id === null) this.signIn(socket, envelope);
    else if (envelope.to === "relay") {
      if (envelope.type === "relay.token") this.token(socket, (token, expires) => socket.relay("relay.token", { token, expires }));
      else this.problem(`the device sent ${envelope.type} to the relay`);
    } else {
      const arrival = { envelope, raw, socket };
      if (!this.onArrival?.(arrival)) this.arrivals.push(arrival);
    }
  }

  /** What holds for every envelope a version 1 device writes. */
  private inspect(socket: DeviceSocket, e: P.Envelope, raw: P.Bytes): void {
    const what = `the device's ${e.type}`;
    if (!P.equal(P.encode(e as never), raw)) this.problem(`${what} is not in deterministic encoding, or has fields that version 1 does not have: ${P.hex(raw.subarray(0, 80))}`);
    if (e.v !== 1) this.problem(`${what} has v ${e.v}, not 1`);
    if (socket.id !== null && e.from !== socket.id) this.problem(`${what} is from ${e.from}, not from the device's own ID`);
    if (e.type.startsWith("relay.")) {
      if (e.to !== "relay") this.problem(`the device sent ${e.type} to ${e.to}`);
      if (e.ch) this.problem(`${what} has ch, which relay envelopes do not have`);
      if (socket.room === null) this.problem(`the device sent ${e.type} on a direct connection`);
      return;
    }
    if (!/^(pake\.[ab]|hs\.[123]|msg|bye)$/.test(e.type)) this.problem(`version 1 has no envelope type ${e.type}`);
    if (!e.ch) this.problem(`${what} has no ch`);
    if (/^(pake|hs)\./.test(e.type) && e.seq !== 0) this.problem(`${what} has seq ${e.seq}, not 0`);
    if (e.type === "bye") {
      const body = P.decodeMap(e.body);
      if (typeof body["reason"] !== "string") this.problem("the device sent a bye envelope without a reason");
    }
  }

  private token(socket: DeviceSocket, give: (token: string, expires: number) => void): void {
    const token = P.base64url(P.random(16));
    this.tokens.set(token, socket);
    give(token, Date.now() + 3_600_000);
  }

  private signIn(socket: DeviceSocket, e: P.Envelope): void {
    const wrong = (text: string): void => {
      this.problem(`the device's sign-in is wrong: ${text}`);
      socket.close(4003);
    };
    if (e.type !== "relay.auth" || e.to !== "relay") return wrong(`the first envelope is ${e.type} to ${e.to}, not relay.auth to relay`);
    const body = P.decodeMap(e.body);
    const { key, role, host, sig } = body as Record<string, any>;
    if (!(key instanceof Uint8Array && key.length === 32) || !(sig instanceof Uint8Array)) return wrong("key or sig is missing");
    socket.auth = body;
    socket.role = role;
    const id = P.deviceIdOf(key);
    if (e.from !== id) return wrong("from is not the device ID of key");
    if (host !== this.host) return wrong(`host is ${JSON.stringify(host)}, not the ${this.host} that the device dialled`);
    if ((role === "receiver") !== (id === socket.room)) return wrong(`role ${role} in room ${socket.room} by ${id}`);
    if (!P.verifyRelayAuth(key, host, socket.room!, role, socket.nonce, sig)) return wrong("the signature does not verify");
    socket.id = id;
    this.auths.push(socket);
    if (this.behaviour.onAuth?.(socket)) return;
    this.token(socket, (token, expires) =>
      socket.relay("relay.ready", { id, online: true, ...(role === "receiver" ? { peers: [] } : {}), token, expires, ping: this.behaviour.ping ?? 30, ...this.behaviour.ready?.() }),
    );
    this.current = socket;
    this.sockets.push(socket);
  }

  send(raw: P.Bytes): void {
    if (!this.current) throw new Failure("the device has no open socket", "a signed-in socket", "none");
    this.current.send(raw);
  }

  async stop(): Promise<void> {
    await this.server.stop(true);
  }
}
