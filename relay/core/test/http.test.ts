import { describe, expect, test } from "bun:test";
import {
  DEFAULT_LIMITS,
  MemoryLimiter,
  Relay,
  SharedSecretTurn,
  SqlCodes,
  Tokens,
  type Admission,
  type Assets,
  type LogFields,
  type RelayDeps,
} from "../src/index.ts";
import { Device, FakeClock } from "./helpers.ts";
import { memorySql } from "./sql.ts";

const web: Record<string, [string, string]> = {
  "/index.html": ["text/html; charset=utf-8", "<!doctype html><title>page</title>"],
  "/assets/app-1a2b.js": ["text/javascript", "export {}"],
  "/icon.svg": ["image/svg+xml", "<svg/>"],
};
const assets: Assets = {
  get(path) {
    const file = web[path];
    return file ? new Response(file[1], { headers: { "Content-Type": file[0] } }) : null;
  },
};

type Json = Record<string, any>;

function setUp(over: Partial<RelayDeps> & { names?: string[] } = {}) {
  const clock = new FakeClock();
  const tokens = new Tokens(new Uint8Array(32).fill(1), clock, 3600);
  const logs: { event: string; fields: LogFields | undefined }[] = [];
  const relay = new Relay({
    config: {
      software: "test/1",
      names: over.names ?? ["relay.test"],
      acceptHost: () => true,
      ping: 30,
      limits: DEFAULT_LIMITS,
    },
    clock,
    codes: new SqlCodes(memorySql(), clock),
    limiter: new MemoryLimiter(DEFAULT_LIMITS.rates, clock),
    tokens,
    turn: null,
    assets,
    log: (_level, event, fields) => logs.push({ event, fields }),
    ...over,
  });
  const admitted: Admission[] = [];
  const call = async (method: string, path: string, options: { token?: string; body?: unknown; raw?: string; headers?: Record<string, string>; address?: string } = {}) => {
    const { token, body, raw, headers, address = "192.0.2.1" } = options;
    const request = new Request(`https://relay.test${path}`, {
      method,
      headers: { Host: "relay.test", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      ...(raw !== undefined || body !== undefined ? { body: raw ?? JSON.stringify(body) } : {}),
    });
    const response = await relay.fetch(request, { address, scheme: "https" }, (admission) => {
      admitted.push(admission);
      return new Response(null, { status: 299 });
    });
    const text = await response.clone().text();
    const json = response.headers.get("Content-Type")?.includes("json") ? (JSON.parse(text) as Json) : {};
    return { status: response.status, headers: response.headers, text, json };
  };
  const tokenFor = (role: "receiver" | "sender", id = new Device().id) =>
    tokens.issue({ id, role, room: role === "receiver" ? id : new Device().id }).token;
  return { clock, relay, call, tokenFor, admitted, logs };
}

const errorOf = ({ status, json }: { status: number; json: Json }) => [status, json["error"]?.code, typeof json["error"]?.message];

describe("codes over HTTP", () => {
  test("register, resolve, renew", async () => {
    const { call, tokenFor } = setUp();
    const { id } = new Device();
    const token = tokenFor("receiver", id);
    const made = await call("POST", "/v1/pair/code", { token, body: {} });
    expect(made.status).toBe(200);
    expect(made.json).toEqual({ code: expect.stringMatching(/^[2-9AC-HJKMNP-RTV-Y]{2}$/), ttl: 600 });
    const { code } = made.json;
    expect((await call("GET", `/v1/pair/code/${code}`)).json).toEqual({ deviceId: id });
    expect((await call("POST", "/v1/pair/code", { token, body: { renew: code, later: true } })).json).toEqual({ code, ttl: 600 });
    expect((await call("POST", "/v1/pair/code", { token })).json["code"]).not.toBe(code);
    expect(errorOf(await call("GET", `/v1/pair/code/${code}`))).toEqual([404, "not_found", "string"]);
  });

  test("renewing a code that is not one's own gives a picked one", async () => {
    const { call, tokenFor } = setUp();
    const theirs = (await call("POST", "/v1/pair/code", { token: tokenFor("receiver"), body: {} })).json["code"];
    const answer = await call("POST", "/v1/pair/code", { token: tokenFor("receiver"), body: { renew: theirs } });
    expect(answer.status).toBe(200);
    expect(answer.json["code"]).not.toBe(theirs);
  });

  test("calls at the same time leave a device with one code", async () => {
    const { call, tokenFor } = setUp();
    const { id } = new Device();
    const token = tokenFor("receiver", id);
    const given = await Promise.all(Array.from({ length: 20 }, () => call("POST", "/v1/pair/code", { token, body: {} })));
    const codes = given.map((answer) => answer.json["code"] as string);
    expect(new Set(codes).size).toBe(20);
    const found = await Promise.all(codes.map((code) => call("GET", `/v1/pair/code/${code}`)));
    expect(found.filter((answer) => answer.status === 200)).toHaveLength(1);

    const fresh = tokenFor("receiver");
    const renewed = await Promise.all(Array.from({ length: 10 }, () => call("POST", "/v1/pair/code", { token: fresh, body: { renew: "K7" } })));
    expect(new Set(renewed.map((answer) => answer.json["code"])).size).toBe(1);
  });

  test("many receivers at the same time all get their own", async () => {
    const { call, tokenFor } = setUp();
    const answers = await Promise.all(
      Array.from({ length: 400 }, (_, i) => call("POST", "/v1/pair/code", { token: tokenFor("receiver"), body: {}, address: `192.0.2.${i % 4}` })),
    );
    expect(new Set(answers.map((answer) => answer.json["code"])).size).toBe(400);
  });

  test("only a receiver's token will do", async () => {
    const { clock, call, tokenFor } = setUp();
    const old = tokenFor("receiver");
    expect(errorOf(await call("POST", "/v1/pair/code", { body: {} }))).toEqual([401, "unauthorized", "string"]);
    expect(errorOf(await call("POST", "/v1/pair/code", { token: "nonsense", body: {} }))[0]).toBe(401);
    expect(errorOf(await call("POST", "/v1/pair/code", { headers: { Authorization: `Basic ${old}` }, body: {} }))[0]).toBe(401);
    expect(errorOf(await call("POST", "/v1/pair/code", { token: tokenFor("sender"), body: {} }))).toEqual([403, "not_allowed", "string"]);
    clock.advance(3_600_000);
    expect(errorOf(await call("POST", "/v1/pair/code", { token: old, body: {} }))[0]).toBe(401);
  });

  test("a malformed body or code is a bad request", async () => {
    const { call, tokenFor } = setUp();
    const token = tokenFor("receiver");
    for (const raw of ["{", "[]", "null", "5", '{"renew":5}', '{"renew":null}', '{"renew":"k7"}', '{"renew":"K"}', '{"renew":"K1"}', `{"a":"${"x".repeat(5000)}"}`]) {
      expect(errorOf(await call("POST", "/v1/pair/code", { token, raw }))).toEqual([400, "bad_request", "string"]);
    }
    for (const code of ["k7", "K", "K1", "K7B", "ACDEFGHJKMNPQ", "K7%204M9X", "%E0%A4%A"]) {
      expect(errorOf(await call("GET", `/v1/pair/code/${code}`))).toEqual([400, "bad_request", "string"]);
    }
  });
});

describe("limits over HTTP", () => {
  test("lookups are counted by address and say when to come back", async () => {
    const { clock, call } = setUp();
    const { limit } = DEFAULT_LIMITS.rates.lookups;
    for (let i = 0; i < limit; i++) expect((await call("GET", "/v1/pair/code/K7")).status).toBe(404);
    const refused = await call("GET", "/v1/pair/code/K7");
    expect(errorOf(refused)).toEqual([429, "rate_limited", "string"]);
    const wait = Number(refused.headers.get("Retry-After"));
    expect(wait).toBeGreaterThanOrEqual(1);
    expect((await call("GET", "/v1/pair/code/K7", { address: "192.0.2.9" })).status).toBe(404);
    clock.advance(wait * 1000);
    expect((await call("GET", "/v1/pair/code/K7")).status).toBe(404);
  });

  test("new codes and TURN are counted by device, and keeping a code is free", async () => {
    const { call, tokenFor } = setUp();
    const token = tokenFor("receiver");
    const post = (path: string, body: unknown = {}) => call("POST", path, { token, body });
    for (let i = 0; i < DEFAULT_LIMITS.rates.codes.limit; i++) expect((await post("/v1/pair/code")).status).toBe(200);
    expect((await post("/v1/pair/code")).status).toBe(429);
    expect((await post("/v1/pair/code", { renew: "K7" })).status).toBe(200);
    expect((await call("POST", "/v1/pair/code", { token: tokenFor("receiver"), body: {} })).status).toBe(200);
    for (let i = 0; i < DEFAULT_LIMITS.rates.turns.limit; i++) expect((await post("/v1/turn")).status).toBe(200);
    expect(errorOf(await post("/v1/turn"))).toEqual([429, "rate_limited", "string"]);
  });

  test("new codes are counted by address too, because devices are free to make up", async () => {
    const { call, tokenFor } = setUp();
    const pick = (address?: string) => call("POST", "/v1/pair/code", { token: tokenFor("receiver"), body: {}, ...(address && { address }) });
    for (let i = 0; i < DEFAULT_LIMITS.rates.addressCodes.limit; i++) expect((await pick()).status).toBe(200);
    expect(errorOf(await pick())).toEqual([429, "rate_limited", "string"]);
    expect((await pick("192.0.2.9")).status).toBe(200);
  });

  test("socket opens are counted before the upgrade", async () => {
    const { call, admitted } = setUp();
    const headers = { Upgrade: "websocket" };
    const path = `/v1/ws?room=${new Device().id}`;
    for (let i = 0; i < DEFAULT_LIMITS.rates.opens.limit; i++) await call("GET", path, { headers });
    expect(admitted).toHaveLength(DEFAULT_LIMITS.rates.opens.limit);
    const refused = await call("GET", path, { headers });
    expect(errorOf(refused)).toEqual([429, "rate_limited", "string"]);
    expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    // A WebSocket client cannot see the status of a refused upgrade. A plain request can ask for it.
    expect((await call("GET", path)).status).toBe(429);
    expect((await call("GET", "/v1/ws?room=x")).status).toBe(400);
  });
});

describe("the socket's address", () => {
  test("room first, then the upgrade", async () => {
    const { call, admitted } = setUp();
    const { id } = new Device();
    const headers = { Upgrade: "WebSocket" };
    for (const path of ["/v1/ws", "/v1/ws?room=", "/v1/ws?room=UPPER", `/v1/ws?room=${id}a`, "/v1/ws?room=kitchen"]) {
      expect(errorOf(await call("GET", path))).toEqual([400, "bad_request", "string"]);
      expect(errorOf(await call("GET", path, { headers }))[0]).toBe(400);
    }
    expect(errorOf(await call("GET", `/v1/ws?room=${id}`))).toEqual([426, "bad_request", "string"]);
    expect(admitted).toEqual([]);
    expect((await call("GET", `/v1/ws?room=${id}`, { headers: { ...headers, Host: "Relay.Test:443" }, address: "2001:db8::1" })).status).toBe(299);
    expect(admitted).toEqual([{ room: id, host: "relay.test", client: "2001:db8:0:0::/64" }]);
  });
});

describe("TURN over HTTP", () => {
  test("an empty list without a server, credentials with one", async () => {
    const plain = setUp();
    expect((await plain.call("POST", "/v1/turn", { token: plain.tokenFor("sender") })).json).toEqual({ iceServers: [], ttl: 3600 });
    expect(errorOf(await plain.call("POST", "/v1/turn"))).toEqual([401, "unauthorized", "string"]);
    const { call, tokenFor } = setUp({ turn: new SharedSecretTurn(["turn:t.example"], "s", new FakeClock(), 3600) });
    for (const role of ["sender", "receiver"] as const) {
      const { json } = await call("POST", "/v1/turn", { token: tokenFor(role) });
      expect(json).toMatchObject({ ttl: 3600, iceServers: [{ urls: ["turn:t.example"], username: expect.any(String), credential: expect.any(String) }] });
    }
  });

  test("whoever gives out credentials learns which device asks, and from where", async () => {
    const asked: string[][] = [];
    const { call, tokenFor } = setUp({ turn: { hasServer: true, issue: (...who) => (asked.push(who), { iceServers: [], ttl: 3600 }) } });
    const { id } = new Device();
    await call("POST", "/v1/turn", { token: tokenFor("receiver", id), address: "2001:db8::7" });
    expect(asked).toEqual([[id, "2001:db8:0:0::/64"]]);
  });
});

describe("about the relay", () => {
  test("it lists only what it has", async () => {
    expect((await setUp().call("GET", "/.well-known/contrail")).json).toEqual({
      software: "test/1",
      protocol: [1],
      host: "relay.test",
      features: ["pair-code", "web"],
      maxEnvelope: 65_536,
      codeLength: 6,
    });
    const bare = setUp({ assets: null, turn: new SharedSecretTurn(["turn:t.example"], "s", new FakeClock(), 3600) });
    expect((await bare.call("GET", "/.well-known/contrail")).json["features"]).toEqual(["pair-code", "turn"]);
    expect(errorOf(await bare.call("GET", "/"))).toEqual([404, "not_found", "string"]);
  });

  test("a STUN server is no TURN server", async () => {
    const { call, tokenFor } = setUp({ turn: new SharedSecretTurn(["stun:s.example"], "", new FakeClock(), 3600) });
    expect((await call("GET", "/.well-known/contrail")).json["features"]).not.toContain("turn");
    expect((await call("POST", "/v1/turn", { token: tokenFor("sender") })).json).toEqual({ iceServers: [{ urls: ["stun:s.example"] }], ttl: 3600 });
  });

  test("the name is the one that was asked for, if it is one of its own", async () => {
    const { call } = setUp({ names: ["relay.test", "box:8443"] });
    const named = async (host: string) => (await call("GET", "/.well-known/contrail", { headers: { Host: host } })).json["host"];
    expect(await named("box:8443")).toBe("box:8443");
    expect(await named("elsewhere")).toBe("relay.test");
    expect(await (async () => (await setUp({ names: [] }).call("GET", "/.well-known/contrail", { headers: { Host: "any:81" } })).json["host"])()).toBe("any:81");
  });

  test("app association files only when the operator set them", async () => {
    const { call } = setUp();
    expect((await call("GET", "/.well-known/assetlinks.json")).status).toBe(404);
    const set = setUp({ associations: { apple: '{"applinks":{}}' } });
    const apple = await set.call("GET", "/.well-known/apple-app-site-association");
    expect(apple.headers.get("Content-Type")).toBe("application/json");
    expect(apple.json).toEqual({ applinks: {} });
    expect((await set.call("GET", "/.well-known/assetlinks.json")).status).toBe(404);
  });
});

describe("other origins", () => {
  test("every answer from the API may be read by any page, errors included", async () => {
    const { call, tokenFor } = setUp();
    const answers = await Promise.all([
      call("GET", "/.well-known/contrail"),
      call("GET", "/v1/pair/code/K7"),
      call("GET", "/v1/pair/code/bad"),
      call("POST", "/v1/pair/code"),
      call("POST", "/v1/turn", { token: tokenFor("sender") }),
      call("GET", "/v1/ws"),
      call("GET", "/v1/nothing"),
      call("DELETE", "/v1/turn"),
      call("OPTIONS", "/v1/turn"),
    ]);
    for (const { headers } of answers) {
      expect(headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(headers.get("Access-Control-Expose-Headers")).toBe("Retry-After");
    }
  });

  test("a preflight allows what clients send", async () => {
    const { call } = setUp();
    for (const path of ["/v1/pair/code", "/v1/turn", "/.well-known/contrail"]) {
      const { status, headers } = await call("OPTIONS", path, {
        headers: { Origin: "https://elsewhere.example", "Access-Control-Request-Method": "POST" },
      });
      expect(status).toBe(204);
      expect(headers.get("Access-Control-Allow-Methods")).toBe("GET, POST");
      expect(headers.get("Access-Control-Allow-Headers")).toBe("Authorization, Content-Type");
    }
  });
});

describe("the web sender", () => {
  test("the same page for a link and for a typed code", async () => {
    const { call } = setUp();
    const home = await call("GET", "/");
    const link = await call("GET", `/c/${new Device().id}?r=other.example`);
    const send = await call("GET", "/send");
    expect([home.status, link.status, send.status]).toEqual([200, 200, 200]);
    expect([link.text, send.text]).toEqual([home.text, home.text]);
    expect(send.headers.get("Content-Security-Policy")).toBe(home.headers.get("Content-Security-Policy"));
    expect(home.text).toContain("<title>page</title>");
    for (const id of ["x", "ABCDEFGHIJKLMNOPQRST", `${new Device().id}a`]) {
      expect(errorOf(await call("GET", `/c/${id}`))).toEqual([400, "bad_request", "string"]);
    }
  });

  test("the page is locked down and always checked for a newer one", async () => {
    const { headers } = await setUp().call("GET", "/");
    const policy = Object.fromEntries(
      headers.get("Content-Security-Policy")!.split("; ").map((part) => [part.split(" ")[0], part.split(" ").slice(1)]),
    );
    expect(policy["default-src"]).toEqual(["'none'"]);
    expect(policy["script-src"]).toEqual(["'self'", "'wasm-unsafe-eval'"]);
    expect(policy["connect-src"]).toEqual(["'self'", "https:", "wss:"]);
    expect(policy["img-src"]).toContain("https:");
    expect(policy["frame-ancestors"]).toEqual(["'none'"]);
    for (const feature of ["display-capture", "camera", "microphone"]) {
      expect(headers.get("Permissions-Policy")).toContain(`${feature}=(self)`);
    }
    expect(headers.get("Cache-Control")).toBe("no-cache, no-transform");
    expect(headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  test("files with a hash in their name are kept for good, others for an hour", async () => {
    const { call } = setUp();
    expect((await call("GET", "/assets/app-1a2b.js")).headers.get("Cache-Control")).toContain("immutable");
    expect((await call("GET", "/icon.svg")).headers.get("Cache-Control")).toBe("public, max-age=3600");
    const missing = await call("GET", "/assets/gone.js");
    expect(errorOf(missing)).toEqual([404, "not_found", "string"]);
    expect(missing.headers.get("Cache-Control")).toBeNull();
  });
});

test("a failure inside is a plain 500, and the reason goes to the log only", async () => {
  const { call, logs } = setUp({
    codes: {
      keep: () => null,
      pick: () => { throw new Error("disk full"); },
      resolve: () => { throw new Error("disk full"); },
      longest: () => 2,
    },
  });
  const answer = await call("GET", "/v1/pair/code/K7");
  expect(errorOf(answer)).toEqual([500, "internal", "string"]);
  expect(answer.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(answer.text).not.toContain("disk");
  expect(logs).toEqual([{ event: "request_failed", fields: { error: "Error: disk full" } }]);
});
