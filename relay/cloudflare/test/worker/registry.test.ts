import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SqlCodes, type Sql } from "@contrail/relay-core";
import type { ContrailRegistry } from "../../src/registry.ts";
import { call, Device, Line } from "./helpers.ts";

afterEach(() => void vi.useRealTimers());

const fresh = () => env.CONTRAIL_REGISTRY.getByName(crypto.randomUUID());

describe("codes", () => {
  it("are kept when the registry is put away, and by the whole relay", async () => {
    const tv = new Device();
    const { ready } = await Line.join(tv, tv);
    const headers = { Authorization: `Bearer ${ready.get("token")}` };
    const { code, ttl } = await (await call("/v1/pair/code", { method: "POST", headers })).json<{ code: string; ttl: number }>();
    expect(ttl).toBe(600);
    await evictDurableObject(env.CONTRAIL_REGISTRY.getByName("contrail"));
    expect(await (await call(`/v1/pair/code/${code}`)).json()).toEqual({ deviceId: tv.id });
  });
});

describe("what codes cost", () => {
  // README.md works out from these what a day costs. On the free plan they decide how many displays there can be.
  it("is one row for a renewal, and no more than six for a new code and the end of the old one", async () => {
    const cost = await runInDurableObject(fresh(), (_, { storage }) => {
      let rows = 0;
      const sql: Sql = {
        all(query, ...values) {
          const cursor = storage.sql.exec(query, ...values);
          const found = cursor.toArray();
          rows += cursor.rowsWritten;
          return found;
        },
        transaction: (work) => storage.transactionSync(work),
      };
      let now = Date.now();
      const codes = new SqlCodes(sql, { now: () => now, ticks: () => now });
      const { code } = codes.pick("tv", true);
      rows = 0;
      codes.keep("tv", code);
      const renewal = rows;
      rows = 0;
      for (let hour = 0; hour < 24; hour++) {
        now += 3_600_000;
        codes.keep("tv", codes.pick("tv", true).code);
      }
      return { renewal, change: rows / 24 };
    });
    expect(cost.renewal).toBe(1);
    expect(cost.change).toBeLessThanOrEqual(6);
  });
});

describe("the share of TURN credentials", () => {
  const rowsOf = (registry: DurableObjectStub<ContrailRegistry>) =>
    runInDurableObject(registry, (_, { storage }) => storage.sql.exec("SELECT day, who, given FROM credentials").toArray());

  it("ends for a device after 3 a day, and starts again the next day", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 0, 14, 23) });
    const registry = fresh();
    const allowed = async () => (await registry.share("a", "home")).allowed;
    expect([await allowed(), await allowed(), await allowed(), await allowed()]).toEqual([true, true, true, false]);
    vi.setSystemTime(Date.UTC(2027, 0, 15, 1));
    expect(await allowed()).toBe(true);
    expect(await rowsOf(registry)).toEqual([
      { day: "2027-01-14", who: "", given: 3 },
      { day: "2027-01-15", who: "", given: 1 },
      { day: "2027-01-15", who: "a", given: 1 },
      { day: "2027-01-15", who: "home", given: 1 },
    ]);
  });

  it("ends for an address after 4 a day, however many devices it makes up", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 0, 14, 23) });
    const registry = fresh();
    const allowed = [];
    for (const device of ["a", "b", "c", "d", "e"]) allowed.push((await registry.share(device, "home")).allowed);
    expect(allowed).toEqual([true, true, true, true, false]);
    expect((await registry.share("f", "elsewhere")).allowed).toBe(true);
  });

  it("ends for everybody after 5 a day and 7 a month, and starts again with the next one", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 0, 30, 23) });
    const registry = fresh();
    let made = 0;
    const share = async () => (await registry.share(`tv${made++}`, `home${made}`)).allowed;
    for (let i = 0; i < 5; i++) expect(await share()).toBe(true);
    await evictDurableObject(registry);
    expect(await share()).toBe(false);
    vi.setSystemTime(Date.UTC(2027, 0, 31, 23));
    expect([await share(), await share(), await share()]).toEqual([true, true, false]);
    vi.setSystemTime(Date.UTC(2027, 1, 1, 0, 1));
    expect(await share()).toBe(true);
    expect((await rowsOf(registry)).map(({ day }) => day)).toEqual(Array(3).fill("2027-02-01"));
  });

  it("asks for the traffic every five minutes if it may, and ends when there was too much", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 2, 5) });
    const registry = fresh();
    expect((await registry.share("a", "home")).measure).toBeNull();
    await runInDurableObject(registry, (instance: ContrailRegistry) => {
      Object.assign(instance, { env: { ...env, TURN_ANALYTICS_TOKEN: "a-token" } });
    });
    expect(await registry.share("b", "home")).toEqual({ allowed: true, measure: "2027-03" });
    expect(await registry.share("c", "home")).toEqual({ allowed: true, measure: null });
    await registry.measured("2027-03", 1.1e9);
    expect(await registry.share("d", "home")).toEqual({ allowed: false, measure: null });
    vi.setSystemTime(Date.UTC(2027, 2, 5, 0, 5));
    expect((await registry.share("d", "home")).measure).toBe("2027-03");
    vi.setSystemTime(Date.UTC(2027, 3, 1));
    expect(await registry.share("d", "home")).toEqual({ allowed: true, measure: "2027-04" });
  });
});
