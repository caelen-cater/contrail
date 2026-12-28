import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../../src/worker.ts";
import { call, Device, Line } from "./helpers.ts";

afterEach(() => void vi.useRealTimers());

type Env = typeof env;
const ask = (path: string, over: Partial<Env>) =>
  worker.fetch(new Request<unknown, IncomingRequestCfProperties>(`https://relay.test${path}`), { ...env, ...over });

describe("the Worker", () => {
  it("sends plain http on to https", async () => {
    const path = `/c/${new Device().id}?r=relay.test`;
    const answer = await exports.default.fetch(new Request(`http://relay.test${path}`, { redirect: "manual" }));
    expect([answer.status, answer.headers.get("Location")]).toEqual([301, `https://relay.test${path}`]);
  });

  it("answers with 503 and the page that sends when it is switched off", async () => {
    for (const path of ["/v1/pair/code/K7", `/v1/ws?room=${new Device().id}`, "/.well-known/contrail"]) {
      const answer = await ask(path, { SWITCHED_OFF: true });
      expect([answer.status, answer.headers.get("Retry-After")]).toEqual([503, "3600"]);
    }
    // 404 where nobody has built the page, as in CI.
    expect([200, 404]).toContain((await ask(`/c/${new Device().id}`, { SWITCHED_OFF: true })).status);
    expect((await ask("/.well-known/contrail", { SWITCHED_OFF: "false" })).status).toBe(200);
  });

  it("leaves Cloudflare no room for its own error reports", async () => {
    for (const path of ["/v1/pair/code/K7", "/.well-known/contrail", "/nothing-here"]) {
      const { headers } = await ask(path, {});
      expect([headers.get("NEL"), headers.get("Report-To")]).toEqual([expect.stringContaining('"max_age":0'), expect.stringContaining('"endpoints":[]')]);
    }
  });

  it("says that codes got longer within a second", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    const length = async () => (await (await call("/.well-known/contrail")).json<{ codeLength: number }>()).codeLength;
    const registry = env.CONTRAIL_REGISTRY.getByName("contrail");
    for (let i = 0; i < 300; i++) await registry.pick(`tv${i}`, true);
    vi.setSystemTime(Date.now() + 60_000);
    expect(await length()).toBe(6);
    for (let i = 300; i < 370; i++) await registry.pick(`tv${i}`, true);
    vi.setSystemTime(Date.now() + 1_000);
    expect(await length()).toBe(7);
  });
});

describe("when Cloudflare refuses to go on", () => {
  const spent = () => Promise.reject(new Error("Exceeded allowed volume of requests in Durable Objects free tier."));

  it("the answers of the API have the shape of the protocol", async () => {
    // The first refuses before the relay's own code runs, and the others inside it.
    const objects = { CONTRAIL_LIMITERS: refusing(env.CONTRAIL_LIMITERS), CONTRAIL_REGISTRY: refusing(env.CONTRAIL_REGISTRY), CONTRAIL_ROOMS: refusing(env.CONTRAIL_ROOMS) };
    const room = `/v1/ws?room=${new Device().id}`;
    for (const [path, over] of [["/v1/pair/code/K7", { CONTRAIL_GUARD: { limit: spent } }], ["/v1/pair/code/K7", objects], [room, objects]] as const) {
      const { default: fresh } = await freshWorker();
      const request = new Request<unknown, IncomingRequestCfProperties>(`https://relay.test${path}`, { headers: { Upgrade: "websocket" } });
      const answer = await fresh.fetch(request, { ...env, ...over });
      expect([500, 503]).toContain(answer.status);
      expect(answer.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(await answer.json()).toEqual({ error: { code: "internal", message: "Something went wrong." } });
    }
  });

  /** The objects of a namespace that has used up its day. Every call to one of them fails. */
  function refusing<T extends object>(objects: T): T {
    const refused = new Proxy({}, { get: () => spent });
    return new Proxy(objects, {
      get(target, key) {
        if (key === "get" || key === "getByName") return () => refused;
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  /** The Worker keeps what it made from its first environment. */
  function freshWorker(): Promise<typeof import("../../src/worker.ts")> {
    vi.resetModules();
    return import("../../src/worker.ts");
  }
});
