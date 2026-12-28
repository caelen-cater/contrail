import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LIMITS } from "../../src/env.ts";
import { limiters } from "../../src/limiter.ts";
import { call, Device, Line, roomOf } from "./helpers.ts";

const limiterOf = (key: string) => env.CONTRAIL_LIMITERS.get(env.CONTRAIL_LIMITERS.idFromName(key));
const rowsIn = (key: string) => runInDurableObject(limiterOf(key), (_, { storage }) => [...storage.kv.list()].length);

afterEach(() => void vi.useRealTimers());

describe("the limits of an address", () => {
  it("hold after the object that counts them was put away", async () => {
    const { limit } = LIMITS.rates.opens;
    let allowed = 0;
    for (let i = 0; i < limit * 2; i++) {
      if (i % 50 === 49) await evictDurableObject(limiterOf("198.51.100.1"));
      if ((await limiterOf("198.51.100.1").take("opens")) === 0) allowed++;
    }
    expect(allowed).toBeGreaterThanOrEqual(limit);
    // The bucket fills up again while the test runs.
    expect(allowed).toBeLessThan(limit * 1.2);
  });

  it("write nothing down for somebody who opens a page or two", async () => {
    for (let i = 0; i < 10; i++) await limiterOf("198.51.100.2").take("lookups");
    expect(await rowsIn("198.51.100.2")).toBe(0);
  });

  it("remember every code that was tried, and forget it when the bucket is full again", async () => {
    await limiterOf("198.51.100.3").take("pakes");
    expect(await rowsIn("198.51.100.3")).toBe(1);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 31_000 });
    await runDurableObjectAlarm(limiterOf("198.51.100.3"));
    expect(await rowsIn("198.51.100.3")).toBe(0);
  });

  it("let an address have a thousand sockets open, and count only those that are", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    const open = async () => {
      vi.setSystemTime(Date.now() + 200);
      return limiterOf("198.51.100.9").take("opens");
    };
    let opened = 0;
    while ((await open()) === 0) opened++;
    // Places come back by themselves too, a thousand a day, in case one gets lost.
    expect(opened).toBeGreaterThanOrEqual(1_000);
    expect(opened).toBeLessThan(1_005);
    await evictDurableObject(limiterOf("198.51.100.9"));
    expect(await open()).toBeGreaterThan(0);
    await limiterOf("198.51.100.9").give();
    expect(await open()).toBe(0);
    expect(await open()).toBeGreaterThan(0);
  });

  it("are not asked again before the time that they gave", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    const { take } = limiters(env);
    let wait = 0;
    while (wait === 0) wait = await take("pakes", "198.51.100.10");
    vi.setSystemTime(Date.now() + 1_000);
    expect(take("pakes", "198.51.100.10")).toBe(wait - 1);
    expect(await take("opens", "198.51.100.10")).toBe(0);
    vi.setSystemTime(Date.now() + wait * 1_000);
    expect(await take("pakes", "198.51.100.10")).toBe(0);
  });

  it("do not know which address they count", async () => {
    await Line.join(new Device(), new Device(), "198.51.100.4");
    const name = await runInDurableObject(limiterOf("198.51.100.4"), (_, { id }) => id.name);
    expect(name).toBeUndefined();
  });

  it("are counted for every room together", async () => {
    const ana = new Device();
    const { limit } = LIMITS.rates.pakes;
    const wait = async () => {
      const tv = new Device();
      await Line.join(tv, tv, "198.51.100.5");
      const { line } = await Line.join(ana, tv, "198.51.100.6");
      line.send(tv.id, "pake.a");
      line.send("relay", "relay.token");
      return (await line.next("relay.token").catch((error: Error) => error)) instanceof Error;
    };
    expect(await wait()).toBe(false);
    for (let i = 0; i < limit; i++) await limiterOf("198.51.100.6").take("pakes");
    expect(await wait()).toBe(true);
  });
});

describe("the answer over a limit", () => {
  it("comes before the room is woken", async () => {
    const tv = new Device();
    const address = "198.51.100.7";
    while ((await limiterOf(address).take("opens")) === 0);
    const answer = await call(`/v1/ws?room=${tv.id}`, { headers: { Upgrade: "websocket", "CF-Connecting-IP": address } });
    expect(answer.status).toBe(429);
    expect(Number(answer.headers.get("Retry-After"))).toBeGreaterThan(0);
    await expect(evictDurableObject(roomOf(tv))).rejects.toThrow(/not.*running/i);
  });

  it("comes from the guard first when somebody asks without end", async () => {
    const headers = { "CF-Connecting-IP": "198.51.100.8" };
    let last = await call("/.well-known/contrail", { headers });
    // It allows 600 in each minute of the clock, and a new one may begin on the way.
    for (let i = 0; i < 1_300 && last.status === 200; i++) last = await call("/.well-known/contrail", { headers });
    expect(last.status).toBe(429);
    expect(last.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(await last.json()).toMatchObject({ error: { code: "rate_limited" } });
  });
});
