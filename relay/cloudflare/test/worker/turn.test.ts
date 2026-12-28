import { env } from "cloudflare:workers";
import { describe, expect, inject, it } from "vitest";
import type { Env } from "../../src/env.ts";
import { CloudflareTurn, type TurnShare } from "../../src/turn.ts";
import { call, Device, Line } from "./helpers.ts";

const STUN_ONLY = { iceServers: [{ urls: ["stun:stun.cloudflare.com:3478"] }], ttl: 3600 };

const lastRequest = async () => (await fetch(`${inject("standIn")}/asked`)).json();

function turn(key: string, share: TurnShare = { allowed: true, measure: null }, more: Partial<Env> = {}) {
  const logged: string[] = [];
  const measured: [string, number][] = [];
  const asked: string[][] = [];
  const provider = new CloudflareTurn(
    { ...env, TURN_KEY_ID: key, TURN_KEY_API_TOKEN: "a-secret", ...more },
    () => ({ share: (...who) => (asked.push(who), share), measured: (month, bytes) => void measured.push([month, bytes]) }),
    (_, event, fields) => void logged.push(`${event} ${JSON.stringify(fields)}`),
  );
  return { provider, logged, measured, asked };
}

describe("TURN from Cloudflare", () => {
  it("adds the hour that the service leaves out, and drops the port that browsers refuse", async () => {
    expect(await turn("good").provider.issue("device", "192.0.2.1")).toEqual({
      iceServers: [
        { urls: ["stun:stun.cloudflare.com:3478"] },
        {
          urls: ["turn:turn.cloudflare.com:3478?transport=udp", "turns:turn.cloudflare.com:443?transport=tcp"],
          username: "a-user",
          credential: "a-password",
        },
      ],
      ttl: 3600,
    });
    expect(await lastRequest()).toEqual({
      method: "POST",
      url: "/v1/turn/keys/good/credentials/generate-ice-servers",
      authorization: "Bearer a-secret",
      body: { ttl: 3600 },
    });
  });

  it("counts for the device and for its address, and passes on no address", async () => {
    const { provider, asked } = turn("good");
    await provider.issue("device", "192.0.2.1");
    expect(asked).toEqual([["device", expect.stringMatching(/^[0-9a-f]{64}$/)]]);
  });

  it("falls back to STUN without a key, and over the limits", async () => {
    expect(await turn("").provider.issue("device", "192.0.2.1")).toEqual(STUN_ONLY);
    expect(await turn("good", { allowed: false, measure: null }).provider.issue("device", "192.0.2.1")).toEqual(STUN_ONLY);
  });

  it("is something the relay says it has only with both halves of a key", async () => {
    expect((await (await call("/.well-known/contrail")).json<{ features: string[] }>()).features).toEqual(["pair-code", "web"]);
    expect(turn("").provider.hasServer).toBe(false);
    expect(turn("good", undefined, { TURN_KEY_API_TOKEN: "" }).provider.hasServer).toBe(false);
    expect(turn("good").provider.hasServer).toBe(true);
  });

  for (const key of ["revoked", "odd", "silent"]) {
    it(`falls back to STUN within the two seconds that devices wait when the service is ${key}`, async () => {
      const { provider, logged } = turn(key);
      const from = Date.now();
      expect(await provider.issue("device", "192.0.2.1")).toEqual(STUN_ONLY);
      expect(Date.now() - from).toBeLessThan(1_800);
      expect(logged).toHaveLength(1);
      expect(logged[0]).not.toContain("a-secret");
    });
  }

  it("looks up the traffic of a month when the ledger wants to know", async () => {
    const { provider, measured } = turn("good", { allowed: true, measure: "2028-02" }, { TURN_ANALYTICS_TOKEN: "another-secret" });
    await provider.issue("device", "192.0.2.1");
    await expect.poll(() => measured).toEqual([["2028-02", 2e9]]);
    const { provider: unused, measured: none } = turn("unused", { allowed: false, measure: "2028-02" }, { TURN_ANALYTICS_TOKEN: "another-secret" });
    await unused.issue("device", "192.0.2.1");
    await expect.poll(() => none).toEqual([["2028-02", 0]]);
    expect(await lastRequest()).toMatchObject({
      authorization: "Bearer another-secret",
      body: { variables: { account: env.ACCOUNT_ID, key: "unused", from: "2028-02-01", until: "2028-02-29" } },
    });
  });

  it("goes on without the traffic when the analytics refuse", async () => {
    const { provider, logged, measured } = turn("secret", { allowed: false, measure: "2028-02" }, { TURN_ANALYTICS_TOKEN: "another-secret" });
    await provider.issue("device", "192.0.2.1");
    await expect.poll(() => logged).toEqual(['turn_traffic_unknown {"error":"Error: not authorized for that account"}']);
    expect(measured).toEqual([]);
  });

  it("reaches devices through the relay", async () => {
    const tv = new Device();
    const { ready } = await Line.join(tv, tv);
    const answer = await call("/v1/turn", { method: "POST", headers: { Authorization: `Bearer ${ready.get("token")}` } });
    expect(await answer.json()).toEqual(STUN_ONLY);
  });
});
