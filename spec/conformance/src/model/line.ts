import * as P from "../protocol/index.ts";

/** One way to reach the other device: a relay socket or a direct one. */
export interface Line {
  kind: "relay" | "direct";
  open: boolean;
  send(raw: P.Bytes): void;
}

export interface RelayReady {
  id: string;
  online: boolean;
  peers?: string[];
  token: string;
  expires: number;
  ping: number;
}

export interface RelayLineOptions {
  relay: string;
  room: string;
  role: "sender" | "receiver";
  identity: P.Identity;
  ready(line: RelayLine, ready: RelayReady): void;
  envelope(line: RelayLine, e: P.Envelope): void;
  peer(id: string, online: boolean): void;
  /** A relay.error about an envelope of ours. */
  error?(code: string, ch: P.Bytes | undefined): void;
  /** The device was refused for good (4000, 4003). */
  refused?(code: number): void;
  down?(line: RelayLine): void;
  tls?: { rejectUnauthorized?: boolean; ca?: string } | undefined;
  signHost?: ((challenge: string, dialled: string) => string) | undefined;
  hurry?: boolean | undefined;
}

/** A socket to a relay that signs in, sends ping, and comes back after it drops (section 5.2). */
export class RelayLine implements Line {
  readonly kind = "relay" as const;
  open = false;
  ready: RelayReady | null = null;
  private ws: WebSocket | null = null;
  private pinger: ReturnType<typeof setInterval> | undefined;
  private pong: ReturnType<typeof setTimeout> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private steady: ReturnType<typeof setTimeout> | undefined;
  private backoff = 500;
  private stopped = false;
  private seq = 1;
  private readonly wantToken: ((token: string) => void)[] = [];

  constructor(private readonly o: RelayLineOptions) {}

  /** A fresh token, for when the relay does not take the one at hand (section 5.4). */
  freshToken(): Promise<string> {
    this.send(P.encode({ v: 1, from: this.o.identity.deviceId, to: "relay", type: "relay.token", seq: this.seq++, body: P.encode({}) }));
    return new Promise((resolve) => this.wantToken.push(resolve));
  }

  start(): this {
    this.dial();
    return this;
  }

  private dial(): void {
    const Socket = WebSocket as unknown as new (url: string, options?: unknown) => WebSocket;
    const ws = new Socket(P.socketUrl(this.o.relay, this.o.room), this.o.tls ? { tls: this.o.tls } : undefined);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.addEventListener("message", (e) => {
      if (ws !== this.ws) return;
      if (typeof e.data === "string") this.answered();
      else this.frame(new Uint8Array(e.data as ArrayBuffer));
    });
    ws.addEventListener("close", (e) => {
      if (ws === this.ws) this.lost(e.code);
    });
  }

  private frame(raw: P.Bytes): void {
    let e: P.Envelope;
    try {
      e = P.decodeEnvelope(raw);
    } catch {
      return;
    }
    if (!e.type.startsWith("relay.")) {
      if (this.open) this.o.envelope(this, e);
      return;
    }
    if (e.from !== "relay") return;
    let body: Record<string, any>;
    try {
      body = P.decodeMap(e.body);
    } catch {
      return;
    }
    if (e.type === "relay.challenge") {
      if (!(body["nonce"] instanceof Uint8Array)) return;
      const dialled = P.hostValue(this.o.relay);
      const host = this.o.signHost?.(body["host"], dialled) ?? dialled;
      const { identity: id, room, role } = this.o;
      const auth = { key: id.idk, role, host, sig: P.signRelayAuth(id.idSeed, host, room, role, body["nonce"]), app: "contrail-conformance/0.1.0" };
      this.raw(P.encode({ v: 1, from: id.deviceId, to: "relay", type: "relay.auth", seq: this.seq++, body: P.encode(auth) }));
    } else if (e.to !== this.o.identity.deviceId) {
      return;
    } else if (e.type === "relay.ready") {
      this.ready = body as RelayReady;
      this.open = true;
      this.steady = setTimeout(() => (this.backoff = 500), 30_000);
      this.pinger = setInterval(() => this.ping(), Math.max(1, this.ready.ping) * 900);
      this.o.ready(this, this.ready);
    } else if (e.type === "relay.peer") {
      this.o.peer(body["id"], body["online"]);
    } else if (e.type === "relay.error") {
      this.o.error?.(body["code"], body["re"]?.ch);
    } else if (e.type === "relay.token" && this.ready) {
      this.ready.token = body["token"];
      this.ready.expires = body["expires"];
      for (const done of this.wantToken.splice(0)) done(body["token"]);
    }
  }

  private ping(): void {
    this.ws?.send("ping");
    this.pong ??= setTimeout(() => this.ws?.close(), 10_000);
  }

  private answered(): void {
    clearTimeout(this.pong);
    this.pong = undefined;
  }

  private raw(raw: P.Bytes): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(raw as never);
  }

  send(raw: P.Bytes): void {
    if (this.open) this.raw(raw);
  }

  private lost(code: number): void {
    this.open = false;
    clearInterval(this.pinger);
    this.answered();
    clearTimeout(this.steady);
    this.o.down?.(this);
    if (this.stopped) return;
    if (code === 4000 || code === 4003) {
      this.stopped = true;
      this.o.refused?.(code);
      return;
    }
    let wait = this.backoff * (0.5 + Math.random());
    if (code === 4001 || code === 4008) wait = Math.max(wait, 30_000);
    if (this.o.hurry) wait = 0;
    this.backoff = Math.min(30_000, this.backoff * 2);
    this.retry = setTimeout(() => this.dial(), wait);
  }

  stop(): void {
    this.stopped = true;
    this.open = false;
    clearInterval(this.pinger);
    for (const t of [this.pong, this.retry, this.steady]) clearTimeout(t);
    this.ws?.close(1000);
  }
}

export async function relayCall(relay: string, method: string, path: string, token?: string, body?: unknown, tls?: unknown): Promise<{ status: number; body: any }> {
  const r = await fetch(new URL(path, P.relayOrigin(relay)), {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    signal: AbortSignal.timeout(10_000),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...(tls ? { tls } : {}),
  } as RequestInit);
  return { status: r.status, body: await r.json().catch(() => null) };
}
