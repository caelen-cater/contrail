import { X509Certificate } from "node:crypto";
import { accessSync, constants } from "node:fs";
import { join } from "node:path";
import type { Server } from "bun";
import {
  MemoryLimiter,
  Relay,
  shortAddress,
  SharedSecretTurn,
  SqlCodes,
  Tokens,
  TOKEN_TTL,
  TURN_TTL,
  type Clock,
  type Connection,
  type Log,
  type RelayConfig,
} from "@contrail/relay-core";
import { version } from "../package.json" with { type: "json" };
import { MemoryAssets } from "./assets.ts";
import { CertificateFiles, OwnCertificate, type CertificateSource } from "./certificate.ts";
import { makePrivateDir, secretFile } from "./files.ts";
import { route } from "./log.ts";
import { isLocalHost, thisMachine } from "./machine.ts";
import { Rooms, type SocketData } from "./rooms.ts";
import { hasWebSender, type Settings } from "./settings.ts";
import { openStore } from "./store.ts";
import type { KeyAndCertificate } from "./x509.ts";

export interface RunningRelay {
  readonly httpPort: number | null;
  readonly httpsPort: number | null;
  /** The certificate in use, or null without HTTPS. */
  readonly certificate: string | null;
  /** Takes over a certificate that has changed. The relay also does this by itself, every hour. */
  refreshCertificate(): Promise<void>;
  stop(): Promise<void>;
}

const clock: Clock = { now: Date.now, ticks: () => performance.now() };

/** Above 65,536 so that the room can close with 4009. Bun closes with 1009 above this. */
const MAX_FRAME = 128 * 1024;
const MAX_BACKLOG = 2 * 1024 * 1024;
const HOUR = 3_600_000;
const GOODBYE_MS = 5_000;

export async function startRelay(settings: Settings, log: Log): Promise<RunningRelay> {
  const { dataDir, httpPort, httpsPort, limits, names, turn, webDir } = settings;
  makePrivateDir(dataDir);
  // SQLite would only say that it cannot open a file.
  accessSync(dataDir, constants.R_OK | constants.W_OK);
  const store = openStore(join(dataDir, "relay.db"));
  const secret = Buffer.from(secretFile(join(dataDir, "token-secret")), "utf8");

  const web = hasWebSender(webDir) ? new MemoryAssets(webDir) : null;
  if (!web) log("warn", "web_sender_missing", { folder: webDir });

  const config: RelayConfig = {
    software: `contrail-relay-bun/${version}`,
    names,
    acceptHost: (host) => isLocalHost(host, thisMachine()),
    ping: settings.ping,
    limits,
  };
  const limiter = new MemoryLimiter(limits.rates, clock);
  const tokens = new Tokens(secret, clock, TOKEN_TTL);
  const rooms = new Rooms({ config, clock, limiter, tokens, log });
  const codes = new SqlCodes(store, clock);
  const turnServer =
    turn && new SharedSecretTurn(turn.urls, typeof turn.secret === "string" ? turn.secret : secretFile(turn.secret.file), clock, TURN_TTL);
  const relay = new Relay({
    config,
    clock,
    codes,
    limiter,
    tokens,
    turn: turnServer,
    assets: web,
    associations: settings.associations,
    log,
  });

  let stopping = false;
  let warnedAboutProxy = false;

  /** Who is asking, looking through proxies that the operator trusts. */
  function connectionOf(request: Request, server: Server<SocketData>): Connection {
    const peer = server.requestIP(request)?.address ?? "";
    const own = server.protocol === "https" ? "https" : "http";
    const forwarded = request.headers.get("X-Forwarded-For");
    if (!settings.trustProxy(peer)) {
      if (forwarded !== null && !warnedAboutProxy) {
        warnedAboutProxy = true;
        log("warn", "untrusted_proxy", {
          hint: "Requests come through a proxy that TRUST_PROXY does not name, so everybody behind it shares one rate limit",
          from: shortAddress(peer),
        });
      }
      return { address: peer, scheme: own };
    }
    const hops = (forwarded ?? "").split(",").map((hop) => hop.trim()).filter((hop) => hop !== "");
    const address = hops.findLast((hop) => !settings.trustProxy(hop)) ?? hops[0] ?? peer;
    const scheme = request.headers.get("X-Forwarded-Proto")?.split(",").at(-1)?.trim().toLowerCase();
    return { address, scheme: scheme === "https" || scheme === "http" ? scheme : own };
  }

  function health(): Response {
    if (stopping) return Response.json({ ok: false }, { status: 503 });
    store.all("SELECT 1");
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  }

  async function answer(request: Request, server: Server<SocketData>): Promise<Response | undefined> {
    const started = performance.now();
    // Bun builds this from the Host header, which can hold anything.
    const url = URL.parse(request.url);
    if (!url) return badRequest("The Host header is not a host.");
    const { pathname } = url;
    if (pathname === "/healthz") return health();
    const connection = connectionOf(request, server);
    const response = await relay.fetch<Response | undefined>(request, connection, (admission) =>
      server.upgrade(request, { data: { admission } })
        ? undefined
        : badRequest("The WebSocket upgrade failed."),
    );
    log("debug", "request", {
      method: request.method,
      route: route(pathname),
      status: response?.status ?? 101,
      ms: Math.round(performance.now() - started),
      from: connection.address,
    });
    return response;
  }

  const servers = new Set<Server<SocketData>>();

  function listen(port: number, tls: KeyAndCertificate | null): Server<SocketData> {
    const serve = (hostname: string) =>
      Bun.serve<SocketData>({
        port,
        hostname,
        ...(tls && { tls: { cert: tls.cert, key: tls.key } }),
        development: false,
        idleTimeout: 60,
        maxRequestBodySize: 64 * 1024,
        fetch: answer,
        error(error) {
          log("error", "request_failed", { error: String(error) });
          return Response.json({ error: { code: "internal", message: "Something went wrong." } }, { status: 500 });
        },
        websocket: {
          maxPayloadLength: MAX_FRAME,
          backpressureLimit: MAX_BACKLOG,
          closeOnBackpressureLimit: true,
          perMessageDeflate: false,
          // Only finds dead connections. How long a device may be silent is up to the room.
          idleTimeout: 120,
          open: (socket) => rooms.open(socket),
          message: (socket, data) => rooms.message(socket, data),
          close: (socket) => rooms.closed(socket),
        },
      });
    const server = settings.bind === null ? onEveryAddress(serve) : serve(settings.bind);
    servers.add(server);
    return server;
  }

  const plain = httpPort === null ? null : listen(httpPort, null);

  const source: CertificateSource | null =
    httpsPort === null
      ? null
      : settings.tlsFiles
        ? new CertificateFiles(settings.tlsFiles)
        : new OwnCertificate(dataDir, settings.origins.map((origin) => new URL(origin).hostname.replace(/^\[(.*)\]$/, "$1")), log);
  let secure: { server: Server<SocketData>; using: KeyAndCertificate } | null = null;
  if (source && httpsPort !== null) {
    const using = source.load();
    secure = { server: listen(httpsPort, using), using };
  }

  async function refreshCertificate(): Promise<void> {
    if (!source || !secure || stopping) return;
    let fresh: KeyAndCertificate;
    try {
      fresh = source.load();
    } catch (error) {
      return log("error", "certificate_unusable", { error: String(error) });
    }
    if (fresh.cert === secure.using.cert) return;
    const { server: old } = secure;
    const port = old.port!;
    // Open sockets stay with the old listener, which is done once the last of them has closed.
    void old.stop().then(() => servers.delete(old));
    secure = { server: listen(port, fresh), using: fresh };
    log("info", "certificate_replaced", { validTo: validTo(fresh) });
  }

  const chores = [
    setInterval(() => limiter.sweep(), 10 * 60_000),
    setInterval(() => void codes.sweep(), 5 * 60_000),
    setInterval(() => void refreshCertificate(), HOUR),
  ];

  log("info", "started", {
    version,
    http: plain?.port,
    https: secure?.server.port,
    names: names.join(" ") || "local only",
    turn: turnServer?.hasServer ?? false,
    web: web !== null,
  });

  return {
    httpPort: plain?.port ?? null,
    httpsPort: secure?.server.port ?? null,
    get certificate() {
      return secure?.using.cert ?? null;
    },
    refreshCertificate,
    async stop() {
      if (stopping) return;
      stopping = true;
      for (const chore of chores) clearInterval(chore);
      const finished = Promise.all([...servers].map((server) => server.stop()));
      rooms.shutDown();
      await Promise.race([finished, Bun.sleep(GOODBYE_MS)]);
      await Promise.all([...servers].map((server) => server.stop(true)));
      store.close();
      log("info", "stopped");
    },
  };
}

function badRequest(message: string): Response {
  return Response.json({ error: { code: "bad_request", message } }, { status: 400, headers: { "Access-Control-Allow-Origin": "*" } });
}

/** IPv4 and IPv6 in one listener, or IPv4 alone on a machine without IPv6. */
function onEveryAddress<T>(serve: (hostname: string) => T): T {
  try {
    return serve("::");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "EAFNOSUPPORT" && code !== "EADDRNOTAVAIL") throw error;
    return serve("0.0.0.0");
  }
}

function validTo({ cert }: KeyAndCertificate): string {
  return new X509Certificate(cert).validToDate.toISOString();
}
