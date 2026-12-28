import type { Server, ServerWebSocket } from "bun";
import * as P from "../protocol/index.ts";

/**
 * A small, correct relay in one process: what `sender` mode runs, and what the
 * mutation tests break on purpose to prove that `relay` mode notices.
 */
export type RelayFault =
  | "accepts-any-signature"
  | "accepts-any-host"
  | "accepts-any-role"
  | "accepts-small-order-keys"
  | "same-nonce-for-all"
  | "never-times-out-sign-in"
  | "forwards-forged-from"
  | "lets-senders-talk"
  | "reaches-other-rooms"
  | "re-encodes"
  | "drops-unknown-types"
  | "silent-when-offline"
  | "stores-for-later"
  | "closes-on-unknown-relay-type"
  | "ignores-malformed-frames"
  | "limit-too-low"
  | "tells-at-once"
  | "never-tells"
  | "tells-on-replacement"
  | "keeps-first-receiver"
  | "one-socket-per-sender"
  | "errors-to-every-socket"
  | "error-without-re"
  | "no-pong"
  | "grants-codes-by-name"
  | "old-code-resolves"
  | "code-ends-with-socket"
  | "senders-register-codes"
  | "no-cors-on-errors"
  | "upgrade-before-room"
  | "token-ends-with-socket"
  | "says-peers-to-senders"
  | "no-limits"
  | "limits-too-strict"
  | "one-queue-for-the-room"
  | "turn-without-saying-so";

interface SocketData {
  room: string;
  nonce: P.Bytes;
  id: string | null;
  role: "receiver" | "sender" | null;
  opened: ReturnType<typeof setTimeout> | undefined;
  lastPing: number;
  /** Envelopes left, refilled over time (section 16). */
  allowance: number;
  refilled: number;
}
type Socket = ServerWebSocket<SocketData>;

interface Room {
  receiver: Socket | null;
  senders: Map<string, Set<Socket>>;
  absence: ReturnType<typeof setTimeout> | undefined;
  /** What senders have been told. */
  online: boolean;
  /** Only a broken relay keeps envelopes. */
  stored: P.Bytes[];
  /** When a relay that asks elsewhere about every `pake.a`, one after the other, would be done. */
  busyUntil: number;
}

interface Grant {
  id: string;
  code: string;
  until: number;
}

const HOUR = 3_600_000;
const TTL = 600;

export interface ModelRelayOptions {
  port?: number;
  hostname?: string;
  /** Host values it accepts. Default: localhost with its port. */
  hosts?: string[];
  faults?: RelayFault[];
  ping?: number;
  log?: (line: string) => void;
}

export class ModelRelay {
  readonly server: Server<SocketData>;
  readonly host: string;
  private readonly hosts: string[];
  private readonly rooms = new Map<string, Room>();
  private readonly tokens = new Map<string, { id: string; role: string; expires: number; socket: Socket }>();
  private readonly grants = new Map<string, Grant>();
  private readonly resting = new Map<string, { id: string; expired: boolean; until: number }>();
  private readonly used = new Map<string, number[]>();
  private readonly faults: Set<RelayFault>;
  private readonly fixedNonce = P.random(32);
  private readonly sweeper: ReturnType<typeof setInterval>;
  private seq = 0;

  constructor(private readonly o: ModelRelayOptions = {}) {
    this.faults = new Set(o.faults);
    this.server = Bun.serve<SocketData>({
      port: o.port ?? 0,
      hostname: o.hostname ?? "127.0.0.1",
      fetch: (request, server) => this.http(request, server),
      websocket: {
        maxPayloadLength: 1 << 20,
        idleTimeout: 0,
        open: (ws) => this.opened(ws),
        message: (ws, data) => this.frame(ws, data),
        close: (ws) => this.gone(ws),
      },
    });
    this.host = o.hosts?.[0] ?? `localhost:${this.server.port}`;
    this.hosts = o.hosts ?? [this.host, `127.0.0.1:${this.server.port}`];
    this.sweeper = setInterval(() => this.sweep(), 1000);
  }

  private get ping(): number {
    return this.o.ping ?? 30;
  }

  async stop(): Promise<void> {
    clearInterval(this.sweeper);
    for (const room of this.rooms.values()) clearTimeout(room.absence);
    await this.server.stop(true);
  }

  /** Another host value that devices may have dialled. */
  accept(host: string): void {
    if (!this.hosts.includes(host)) this.hosts.push(host);
  }

  /** Cuts the sockets of a room's senders, as a bad network would. */
  dropSenders(roomId: string): number {
    const sockets = [...this.room(roomId).senders.values()].flatMap((s) => [...s]);
    for (const ws of sockets) this.close(ws, 1001, "going away");
    return sockets.length;
  }

  private has = (fault: RelayFault): boolean => this.faults.has(fault);

  // -------------------------------------------------------------- HTTP

  private json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
    const cors: Record<string, string> =
      status >= 400 && this.has("no-cors-on-errors") ? {} : { "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "Retry-After" };
    return Response.json(body, { status, headers: { ...cors, ...headers } });
  }

  /** Counts one use against a rate, at twice what section 16 promises. Gives the seconds to wait when it is over. */
  private over(what: string, who: string, promised: number, windowMs: number): number | null {
    if (this.has("no-limits")) return null;
    const limit = this.has("limits-too-strict") ? promised / 2 : promised * 2;
    const now = Date.now();
    const key = `${what} ${who}`;
    const times = (this.used.get(key) ?? []).filter((t) => now - t < windowMs);
    this.used.set(key, times);
    if (times.length >= limit) return Math.max(1, Math.ceil((times[0]! + windowMs - now) / 1000));
    times.push(now);
    return null;
  }

  private tooMany = (seconds: number): Response =>
    this.json(429, { error: { code: "rate_limited", message: "Too many requests" } }, { "Retry-After": String(seconds) });

  private error = (status: number, code: string, message: string): Response => this.json(status, { error: { code, message } });

  private async http(request: Request, server: Server<SocketData>): Promise<Response | undefined> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const address = server.requestIP(request)?.address ?? "";
    if (method === "OPTIONS")
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST",
          "Access-Control-Allow-Headers": "Authorization, Content-Type",
          "Access-Control-Expose-Headers": "Retry-After",
        },
      });
    if (path === "/v1/ws" && method === "GET") {
      const room = url.searchParams.get("room");
      const upgrade = request.headers.get("upgrade")?.toLowerCase() === "websocket";
      if (!upgrade && this.has("upgrade-before-room")) return this.error(426, "bad_request", "This is a WebSocket");
      if (!P.isDeviceId(room)) return this.error(400, "bad_request", "room is a device ID");
      const wait = this.over("sockets", address, 60, 60_000);
      if (wait !== null) return this.tooMany(wait);
      if (!upgrade) return this.error(426, "bad_request", "This is a WebSocket");
      const data: SocketData = {
        room,
        nonce: this.has("same-nonce-for-all") ? this.fixedNonce : P.random(32),
        id: null,
        role: null,
        opened: undefined,
        lastPing: Date.now(),
        allowance: 400,
        refilled: Date.now(),
      };
      return server.upgrade(request, { data }) ? undefined : this.error(400, "bad_request", "The upgrade failed");
    }
    if (path === "/.well-known/contrail" && method === "GET")
      return this.json(200, {
        software: "contrail-conformance-relay/0.1.0",
        protocol: [1],
        host: this.host,
        features: ["pair-code"],
        maxEnvelope: P.MAX_ENVELOPE,
      });
    if (path === "/v1/pair/code" && method === "POST") return this.register(request);
    const code = /^\/v1\/pair\/code\/([^/]+)$/.exec(path)?.[1];
    if (code !== undefined && method === "GET") {
      if (!P.isPublicHalf(code)) return this.error(400, "bad_request", "Not a public half");
      const wait = this.over("lookups", address, 60, 60_000);
      if (wait !== null) return this.tooMany(wait);
      const grant = [...this.grants.values()].find((g) => g.code === code && g.until > Date.now());
      const old = this.has("old-code-resolves") ? this.resting.get(code) : undefined;
      this.o.log?.(`a device looked up ${code}`);
      return grant || old ? this.json(200, { deviceId: (grant ?? old)!.id }) : this.error(404, "not_found", "No such code");
    }
    if (path === "/v1/turn" && method === "POST") {
      const who = this.token(request);
      if (!who) return this.error(401, "unauthorized", "A token is needed");
      const wait = this.over("turn", who.id, 10, 60_000);
      const iceServers = this.has("turn-without-saying-so") ? [{ urls: ["turn:turn.example:3478"], username: "a", credential: "b" }] : [];
      return wait === null ? this.json(200, { iceServers, ttl: 3600 }) : this.tooMany(wait);
    }
    return this.error(404, "not_found", "No such route");
  }

  private token(request: Request): { id: string; role: string } | null {
    const token = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
    const found = token === undefined ? undefined : this.tokens.get(token);
    if (!found || found.expires < Date.now()) return null;
    if (this.has("token-ends-with-socket") && found.socket.readyState !== WebSocket.OPEN) return null;
    return found;
  }

  private async register(request: Request): Promise<Response> {
    const who = this.token(request);
    if (!who) return this.error(401, "unauthorized", "A token is needed");
    if (who.role !== "receiver" && !this.has("senders-register-codes")) return this.error(403, "not_allowed", "Only receivers have codes");
    let renew: unknown;
    try {
      const text = await request.text();
      const body = text === "" ? {} : JSON.parse(text);
      if (typeof body !== "object" || body === null || Array.isArray(body)) throw new Error("not a map");
      renew = body.renew;
      if (renew !== undefined && !P.isPublicHalf(renew)) throw new Error("not a public half");
    } catch {
      return this.error(400, "bad_request", "The body is not right");
    }
    const now = Date.now();
    const held = this.grants.get(who.id);
    const current = held && held.until > now ? held : undefined;
    let code: string;
    if (renew !== undefined && this.has("grants-codes-by-name")) code = String(renew);
    else if (renew === undefined) {
      const wait = this.over("codes", who.id, 30, 600_000);
      if (wait !== null) return this.tooMany(wait);
      if (current) this.rest(current, false);
      code = this.pick();
    } else if (current) code = current.code;
    else {
      const own = this.resting.get(String(renew));
      code = own && own.id === who.id && own.expired && own.until > now ? String(renew) : this.pick();
    }
    this.resting.delete(code);
    this.grants.set(who.id, { id: who.id, code, until: now + TTL * 1000 });
    return this.json(200, { code, ttl: TTL });
  }

  private rest(grant: Grant, expired: boolean): void {
    this.resting.set(grant.code, { id: grant.id, expired, until: Date.now() + TTL * 1000 });
  }

  private pick(): string {
    for (let length = 2; ; length++) {
      const taken = new Set([...[...this.grants.values()].map((g) => g.code), ...this.resting.keys()].filter((c) => c.length === length));
      if (taken.size * 2 >= 27 ** length) continue;
      for (;;) {
        const code = P.randomCode(length);
        if (!taken.has(code)) return code;
      }
    }
  }

  private sweep(): void {
    const now = Date.now();
    for (const [id, g] of this.grants)
      if (g.until <= now) {
        this.grants.delete(id);
        this.rest(g, true);
      }
    for (const [code, r] of this.resting) if (r.until <= now) this.resting.delete(code);
    for (const room of this.rooms.values()) {
      const all = [room.receiver, ...[...room.senders.values()].flatMap((s) => [...s])];
      for (const ws of all) if (ws && now - ws.data.lastPing > this.ping * 3000) this.close(ws, 4002, "no ping");
    }
  }

  // -------------------------------------------------------------- sockets

  private room(id: string): Room {
    let room = this.rooms.get(id);
    if (!room) {
      room = { receiver: null, senders: new Map(), absence: undefined, online: false, stored: [], busyUntil: 0 };
      this.rooms.set(id, room);
    }
    return room;
  }

  private send(ws: Socket, to: string, type: string, body: P.CborMap): void {
    ws.sendBinary(P.encode({ v: 1, from: "relay", to, type, seq: this.seq++, body: P.encode(body) }));
  }

  private opened(ws: Socket): void {
    this.send(ws, ws.data.room, "relay.challenge", { nonce: ws.data.nonce, host: this.host, time: Date.now(), proto: [1] });
    if (!this.has("never-times-out-sign-in")) ws.data.opened = setTimeout(() => this.close(ws, 4002, "not signed in"), 10_000);
  }

  private close(ws: Socket, code: number, reason: string): void {
    this.leave(ws);
    ws.close(code, reason);
  }

  private gone(ws: Socket): void {
    clearTimeout(ws.data.opened);
    this.leave(ws);
  }

  private leave(ws: Socket): void {
    const { id, role } = ws.data;
    if (id === null) return;
    ws.data.id = null;
    const room = this.room(ws.data.room);
    if (role === "sender") {
      const sockets = room.senders.get(id);
      sockets?.delete(ws);
      if (sockets?.size === 0) {
        room.senders.delete(id);
        if (room.receiver) this.send(room.receiver, ws.data.room, "relay.peer", { id, online: false });
      }
    } else if (room.receiver === ws) {
      room.receiver = null;
      if (this.has("code-ends-with-socket")) this.grants.delete(id);
      if (!this.has("never-tells")) room.absence = setTimeout(() => this.tellSenders(ws.data.room, false), this.has("tells-at-once") ? 0 : 2100);
    }
  }

  private tellSenders(roomId: string, online: boolean): void {
    const room = this.room(roomId);
    room.online = online;
    for (const [id, sockets] of room.senders) for (const s of sockets) this.send(s, id, "relay.peer", { id: roomId, online });
  }

  private grantToken(ws: Socket, id: string): { token: string; expires: number } {
    const token = P.base64url(P.random(24));
    const expires = Date.now() + HOUR;
    this.tokens.set(token, { id, role: ws.data.role!, expires, socket: ws });
    return { token, expires };
  }

  private signIn(ws: Socket, raw: P.Bytes): void {
    let e: P.Envelope;
    let auth: Record<string, unknown>;
    try {
      e = P.decodeEnvelope(raw);
      auth = P.decodeMap(e.body);
    } catch {
      return this.close(ws, 4000, "malformed");
    }
    const { key, role, host, sig } = auth;
    if (
      e.type !== "relay.auth" ||
      e.to !== "relay" ||
      !(key instanceof Uint8Array && key.length === 32) ||
      !(sig instanceof Uint8Array && sig.length === 64) ||
      typeof host !== "string" ||
      (role !== "receiver" && role !== "sender")
    )
      return this.close(ws, 4000, "malformed relay.auth");
    const id = P.deviceIdOf(key);
    const { room: roomId, nonce } = ws.data;
    const small = this.has("accepts-small-order-keys") && key[0] === 1 && key.slice(1).every((b) => b === 0);
    if (!this.has("accepts-any-host") && !this.hosts.includes(host)) return this.close(ws, 4003, "another relay's name");
    if (!this.has("accepts-any-signature") && !small && !P.verifyRelayAuth(key, host, roomId, role, nonce, sig)) return this.close(ws, 4003, "wrong signature");
    if (e.from !== id) return this.close(ws, 4003, "from is not the key's device ID");
    if (!this.has("accepts-any-role") && (role === "receiver") !== (id === roomId)) return this.close(ws, 4003, "the role does not fit the room");

    clearTimeout(ws.data.opened);
    ws.data.lastPing = Date.now();
    ws.data.role = role;
    const room = this.room(roomId);
    const waiting = room.absence !== undefined;
    if (role === "receiver") {
      clearTimeout(room.absence);
      room.absence = undefined;
      const before = room.receiver;
      if (before && this.has("keeps-first-receiver")) return this.close(ws, 4003, "already here");
      ws.data.id = id;
      if (before) {
        before.data.id = null;
        room.receiver = null;
        before.close(4001, "replaced");
      }
      room.receiver = ws;
      this.send(ws, id, "relay.ready", { id, online: true, peers: [...room.senders.keys()], ...this.grantToken(ws, id), ping: this.ping });
      if (!room.online || this.has("tells-on-replacement") || (waiting && this.has("tells-at-once"))) this.tellSenders(roomId, true);
      room.online = true;
      for (const raw of room.stored.splice(0)) ws.sendBinary(raw);
    } else {
      ws.data.id = id;
      const mine = room.senders.get(id) ?? new Set();
      if (this.has("one-socket-per-sender")) mine.clear();
      const first = mine.size === 0;
      mine.add(ws);
      room.senders.set(id, mine);
      this.send(ws, id, "relay.ready", {
        id,
        online: room.online,
        ...(this.has("says-peers-to-senders") ? { peers: [...room.senders.keys()] } : {}),
        ...this.grantToken(ws, id),
        ping: this.ping,
      });
      if (first && room.receiver) this.send(room.receiver, roomId, "relay.peer", { id, online: true });
    }
    this.o.log?.(`${role} ${id} signed in to room ${roomId}`);
  }

  private refuse(ws: Socket, e: P.Envelope, code: string, message: string): void {
    const re = { to: e.to, seq: e.seq, ch: e.ch };
    const body = { code, message, ...(this.has("error-without-re") ? {} : { re }) };
    const targets = this.has("errors-to-every-socket") ? (this.room(ws.data.room).senders.get(ws.data.id!) ?? [ws]) : [ws];
    for (const s of targets) this.send(s, ws.data.id!, "relay.error", body);
  }

  private frame(ws: Socket, data: string | Buffer): void {
    if (typeof data === "string") {
      if (data !== "ping") return this.close(ws, 4000, "unknown text frame");
      ws.data.lastPing = Date.now();
      if (!this.has("no-pong")) ws.send("pong");
      return;
    }
    const raw = new Uint8Array(data);
    const { id, role, room: roomId } = ws.data;
    if (id === null) return this.signIn(ws, raw);
    const now = Date.now();
    ws.data.allowance = Math.min(400, ws.data.allowance + ((now - ws.data.refilled) / 1000) * 100) - 1;
    ws.data.refilled = now;
    if (ws.data.allowance < 0 && !this.has("no-limits")) return this.close(ws, 4008, "too many envelopes");
    if (raw.length > (this.has("limit-too-low") ? 65_535 : P.MAX_ENVELOPE)) return this.close(ws, 4009, "envelope too large");
    let e: P.Envelope;
    try {
      e = P.decodeEnvelope(raw);
    } catch {
      return this.has("ignores-malformed-frames") ? undefined : this.close(ws, 4000, "malformed");
    }
    if (e.from !== id && !this.has("forwards-forged-from")) return this.refuse(ws, e, "not_allowed", "from is not you");
    if (e.to === "relay") {
      if (e.type === "relay.token") this.send(ws, id, "relay.token", this.grantToken(ws, id));
      else if (this.has("closes-on-unknown-relay-type")) this.close(ws, 4000, "unknown type");
      return;
    }
    if (e.type.startsWith("relay.")) return this.refuse(ws, e, "not_allowed", "Only the relay sends relay envelopes");
    const room = this.room(roomId);
    if (role === "sender" ? e.to !== roomId && !this.has("lets-senders-talk") : e.to === roomId)
      return this.refuse(ws, e, "not_allowed", "Senders talk to the receiver, and it to them");
    if (e.type === "pake.a") room.busyUntil = Math.max(now, room.busyUntil) + 20;
    if (e.type === "pake.a" && this.over("pake", ws.remoteAddress, 60, HOUR) !== null)
      return this.refuse(ws, e, "rate_limited", "Too many typed codes from this address");
    let targets: Socket[] = e.to === roomId ? (room.receiver ? [room.receiver] : []) : [...(room.senders.get(e.to) ?? [])];
    if (targets.length === 0 && this.has("reaches-other-rooms"))
      targets = [...this.rooms.values()].flatMap((r) => [...(r.senders.get(e.to) ?? [])]);
    if (targets.length === 0) {
      if (this.has("stores-for-later")) room.stored.push(raw);
      if (!this.has("silent-when-offline")) this.refuse(ws, e, "peer_offline", "The addressee is not here");
      return;
    }
    if (this.has("drops-unknown-types") && !/^(pake\.[ab]|hs\.[123]|msg|bye)$/.test(e.type)) return;
    const out = this.has("re-encodes") ? P.encode(e as never) : raw;
    if (this.has("one-queue-for-the-room")) setTimeout(() => targets.forEach((t) => t.sendBinary(out)), room.busyUntil - now);
    else for (const t of targets) t.sendBinary(out);
  }
}
