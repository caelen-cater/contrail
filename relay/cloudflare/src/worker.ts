import { clientKey, Relay, type Assets, type CodeStore, type Connection } from "@contrail/relay-core";
import { clock, isSwitchedOff, relayConfig, relayTokens, type Env } from "./env.ts";
import { limiters, numberOf } from "./limiter.ts";
import { workerLog } from "./log.ts";
import { registry } from "./registry.ts";
import { QUIET } from "./quiet.ts";
import { enterRoom } from "./room.ts";
import { CloudflareTurn } from "./turn.ts";

export { ContrailLimiter } from "./limiter.ts";
export { ContrailRegistry } from "./registry.ts";
export { ContrailRoom } from "./room.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

export default {
  async fetch(request, env) {
    const answer = await answerTo(request, env);
    if (answer.status === 101) return answer;
    const quiet = new Response(answer.body, answer);
    for (const [name, value] of Object.entries(QUIET)) quiet.headers.set(name, value);
    return quiet;
  },
} satisfies ExportedHandler<Env>;

async function answerTo(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  const [main] = relayConfig(env).names;
  if (main !== undefined && (url.host === `www.${main}` || url.protocol === "http:")) {
    return Response.redirect(`https://${url.host.replace(/^www\./, "")}${pathname}${url.search}`, 301);
  }
  // Files are served without this Worker, so what else comes here is not there.
  if (!/^\/(v1|c|\.well-known)\//.test(pathname)) return env.ASSETS.fetch(request);
  // The page still comes, so that whoever follows a link reads there what is the matter.
  if (isSwitchedOff(env) && !pathname.startsWith("/c/")) return problem(503, "internal", "This relay is switched off.", { "Retry-After": "3600" });

  const connection: Connection = {
    address: request.headers.get("CF-Connecting-IP") ?? "",
    // Only "wrangler dev" gets this far without encryption.
    scheme: url.protocol === "http:" ? "http" : "https",
  };
  try {
    if (!pathname.startsWith("/c/")) {
      const { success } = await env.CONTRAIL_GUARD.limit({ key: clientKey(connection.address) });
      if (!success) return problem(429, "rate_limited", "Too many requests.", { "Retry-After": "60" });
    }
    // The room keeps this for as long as the socket is open, so it gets no address.
    return await relayFor(env).fetch(request, connection, (admission) =>
      enterRoom(env, { ...admission, client: numberOf(env, admission.client) }),
    );
  } catch (error) {
    workerLog(env.LOG_LEVEL)("error", "request_failed", { error: String(error) });
    return problem(503, "internal", "Something went wrong.");
  }
}

let relay: Relay | undefined;

function relayFor(env: Env): Relay {
  const log = workerLog(env.LOG_LEVEL);
  return (relay ??= new Relay({
    config: relayConfig(env),
    clock,
    codes: codes(env),
    limiter: limiters(env),
    tokens: relayTokens(env),
    turn: new CloudflareTurn(env, () => registry(env), log),
    assets: webSender(env),
    associations: { apple: json(env.APPLE_APP_SITE_ASSOCIATION), android: json(env.ANDROID_ASSET_LINKS) },
    log,
  }));
}

function codes(env: Env): CodeStore {
  let known = { length: 0, until: 0 };
  return {
    keep: (device, code) => registry(env).keep(device, code),
    pick: (device, replace) => registry(env).pick(device, replace),
    resolve: (code) => registry(env).resolve(code),
    // Every visitor asks, and the answer changes a few times in the life of a relay. Too short an answer would make
    // a page take the beginning of a code for all of it, so it is not kept while longer codes may be on their way.
    async longest() {
      if (clock.now() >= known.until) {
        const { length, mayGrow } = await registry(env).codeLength();
        known = { length, until: clock.now() + (mayGrow ? SECOND : MINUTE) };
      }
      return known.length;
    },
  };
}

/** The web sender's page is /send here, because / belongs to the site. */
function webSender({ ASSETS }: Env): Assets {
  return {
    async get(path, { url, headers }) {
      const answer = await ASSETS.fetch(new URL(path === "/index.html" ? "/send" : path, url), { headers });
      return answer.status === 200 || answer.status === 304 ? answer : null;
    },
  };
}

function json(value: unknown): string | undefined {
  if (value === undefined || value === "") return undefined;
  return typeof value === "string" ? value : JSON.stringify(value);
}

function problem(status: number, code: string, message: string, headers: Record<string, string> = {}): Response {
  return Response.json(
    { error: { code, message } },
    {
      status,
      headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "Retry-After", "Cache-Control": "no-store", ...headers },
    },
  );
}
