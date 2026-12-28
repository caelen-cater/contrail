import { Hono, type Context } from "hono";
import { clientKey, hostValue } from "./address.ts";
import { isPublicHalf, SECRET_HALF } from "./codes.ts";
import type { RelayConfig } from "./config.ts";
import { MAX_ENVELOPE, PROTOCOLS } from "./envelope.ts";
import type { Assets, Clock, CodeStore, LimitName, Log, MaybePromise, RateLimiter, TurnProvider } from "./host.ts";
import { isDeviceId } from "./identity.ts";
import { relayName, type Admission } from "./room.ts";
import type { Claims, Tokens } from "./tokens.ts";
import { serveFile } from "./web.ts";

export interface RelayDeps {
  readonly config: RelayConfig;
  readonly clock: Clock;
  readonly codes: CodeStore;
  readonly limiter: RateLimiter;
  readonly tokens: Tokens;
  /** Null when the relay has neither a TURN server nor a STUN server to name. */
  readonly turn: TurnProvider | null;
  /** Null when the relay does not serve the web sender. */
  readonly assets: Assets | null;
  /** JSON that the operator set for `/.well-known/`, so that installed apps open links to this relay. */
  readonly associations?: { readonly apple?: string | undefined; readonly android?: string | undefined };
  readonly log: Log;
}

/** What the adapter knows about the connection a request came in on. */
export interface Connection {
  /** The client's address, taken from a proxy's header only if that proxy is trusted. */
  readonly address: string;
  readonly scheme: "http" | "https";
}

/** Opens the socket and passes it to the room, `Room.open` included. */
export type Upgrade<R> = (admission: Admission) => MaybePromise<R>;

type Env = { Bindings: Connection };

const MAX_BODY = 4096;

function fail(status: number, code: string, message: string, headers: Record<string, string> = {}): Response {
  return Response.json({ error: { code, message } }, { status, headers });
}

const notFound = () => fail(404, "not_found", "There is nothing here.");
const tooMany = (seconds: number) =>
  fail(429, "rate_limited", "Too many requests.", { "Retry-After": String(Math.ceil(seconds)) });

/** Turned into its response by `onError`, so that a check can end a request from any depth. */
class Refusal extends Error {
  constructor(readonly response: Response) {
    super("refused");
  }
}

export class Relay {
  readonly #app: Hono<Env>;

  constructor(private readonly deps: RelayDeps) {
    this.#app = this.#routes();
  }

  /** Answers any request. `R` is what the platform wants back from an upgrade. */
  async fetch<R>(request: Request, connection: Connection, upgrade: Upgrade<R>): Promise<Response | R> {
    const { pathname, searchParams } = new URL(request.url);
    let response: Response;
    if (pathname === "/v1/ws" && request.method === "GET") {
      const admission = await this.#admit(request, searchParams.get("room"), connection);
      if (!(admission instanceof Response)) return upgrade(admission);
      response = admission;
    } else {
      response = await this.#app.fetch(request, connection);
    }
    if (pathname.startsWith("/v1/") || pathname === "/.well-known/contrail") {
      response.headers.set("Access-Control-Allow-Origin", "*");
      response.headers.set("Access-Control-Expose-Headers", "Retry-After");
      response.headers.set("Cache-Control", "no-store");
    }
    return response;
  }

  async #admit(request: Request, room: string | null, { address, scheme }: Connection): Promise<Admission | Response> {
    if (room === null || !isDeviceId(room)) return fail(400, "bad_request", "room has to be a device ID.");
    const client = clientKey(address);
    const wait = await this.deps.limiter.take("opens", client);
    if (wait > 0) return tooMany(wait);
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return fail(426, "bad_request", "This is a WebSocket.", { Upgrade: "websocket", Connection: "Upgrade" });
    }
    const host = request.headers.get("Host");
    return { room, client, host: host === null ? null : hostValue(scheme, host) };
  }

  #routes(): Hono<Env> {
    const { assets, associations, codes, config, limiter, log, tokens, turn } = this.deps;
    const app = new Hono<Env>();

    const authorise = (c: Context<Env>): Claims => {
      const token = /^Bearer +([^ ]+) *$/i.exec(c.req.header("Authorization") ?? "")?.[1];
      const claims = token === undefined ? null : tokens.check(token);
      if (claims) return claims;
      throw new Refusal(
        fail(401, "unauthorized", "A valid token is needed.", { "WWW-Authenticate": "Bearer" }),
      );
    };
    const limit = async (name: LimitName, key: string): Promise<void> => {
      const wait = await limiter.take(name, key);
      if (wait > 0) throw new Refusal(tooMany(wait));
    };

    const preflight = () =>
      new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Methods": "GET, POST",
          "Access-Control-Allow-Headers": "Authorization, Content-Type",
          "Access-Control-Max-Age": "86400",
        },
      });
    app.options("/v1/*", preflight);
    app.options("/.well-known/contrail", preflight);

    app.post("/v1/pair/code", async (c) => {
      const { id, role } = authorise(c);
      if (role !== "receiver") return fail(403, "not_allowed", "Only a receiver can have a code.");
      const { renew } = await readBody(c.req.raw);
      if (renew !== undefined) {
        if (typeof renew !== "string" || !isPublicHalf(renew)) {
          return fail(400, "bad_request", "renew has to be the public half of a code.");
        }
        const kept = await codes.keep(id, renew);
        if (kept) return Response.json(kept);
      }
      await limit("codes", id);
      // Devices are free to make up, and all of them together decide how long everybody's codes are.
      await limit("addressCodes", clientKey(c.env.address));
      return Response.json(await codes.pick(id, renew === undefined));
    });

    app.get("/v1/pair/code/:code", async (c) => {
      const code = c.req.param("code");
      if (!isPublicHalf(code)) return fail(400, "bad_request", "That is not the public half of a code.");
      await limit("lookups", clientKey(c.env.address));
      const deviceId = await codes.resolve(code);
      return deviceId === null ? fail(404, "not_found", "No such code.") : Response.json({ deviceId });
    });

    app.post("/v1/turn", async (c) => {
      const { id } = authorise(c);
      await limit("turns", id);
      return Response.json(turn ? await turn.issue(id, clientKey(c.env.address)) : { iceServers: [], ttl: 3600 });
    });

    app.get("/.well-known/contrail", async (c) => {
      const requested = hostValue(c.env.scheme, c.req.header("Host") ?? "");
      return Response.json({
        software: config.software,
        protocol: PROTOCOLS,
        host: relayName(config, requested) ?? requested ?? "",
        features: ["pair-code", ...(turn?.hasServer ? ["turn"] : []), ...(assets ? ["web"] : [])],
        maxEnvelope: MAX_ENVELOPE,
        codeLength: (await codes.longest()) + SECRET_HALF,
      });
    });
    const association = (json: string | undefined) => () =>
      json === undefined
        ? notFound()
        : new Response(json, { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" } });
    app.get("/.well-known/apple-app-site-association", association(associations?.apple));
    app.get("/.well-known/assetlinks.json", association(associations?.android));

    if (assets) {
      const file = async (c: Context<Env>, path: string) =>
        (await serveFile(assets, path, c.req.raw, c.env.scheme)) ?? notFound();
      app.get("/", (c) => file(c, "/index.html"));
      // The same page where `/` belongs to a site, which can hand it a typed code in the fragment.
      app.get("/send", (c) => file(c, "/index.html"));
      app.get("/c/:deviceId", (c) =>
        isDeviceId(c.req.param("deviceId"))
          ? file(c, "/index.html")
          : fail(400, "bad_request", "That is not a device ID."),
      );
      app.get("/*", (c) => file(c, c.req.path));
    }

    app.notFound(notFound);
    app.onError((error) => {
      if (error instanceof Refusal) return error.response;
      log("error", "request_failed", { error: String(error) });
      return fail(500, "internal", "Something went wrong.");
    });
    return app;
  }
}

/** The JSON object in a request's body. An empty body counts as `{}`. */
async function readBody(request: Request): Promise<Readonly<Record<string, unknown>>> {
  const bad = (message: string) => new Refusal(fail(400, "bad_request", message));
  let text = "";
  if (request.body) {
    const decoder = new TextDecoder();
    let size = 0;
    for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > MAX_BODY) throw bad("The body is too large.");
      text += decoder.decode(chunk, { stream: true });
    }
    text += decoder.decode();
  }
  if (text.trim() === "") return {};
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw bad("The body is not JSON.");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw bad("The body has to be an object.");
  return body as Record<string, unknown>;
}
