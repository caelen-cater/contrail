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
  it("ends for a device after 3 a day, and starts again the next day", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 0, 14, 23) });
    const registry = fresh();
    const allowed = async () => (await registry.share("a")).allowed;
    expect([await allowed(), await allowed(), await allowed(), await allowed()]).toEqual([true, true, true, false]);
    vi.setSystemTime(Date.UTC(2027, 0, 15, 1));
    expect(await allowed()).toBe(true);
    const rows = await runInDurableObject(registry, (_, { storage }) => storage.sql.exec("SELECT period, device, given FROM turn").toArray());
    expect(rows).toEqual([
      { period: "2027-01", device: "", given: 4 },
      { period: "2027-01-15", device: "a", given: 1 },
    ]);
  });

  it("ends for everybody after 5 a month, and starts again the next month", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 0, 31, 23) });
    const registry = fresh();
    for (const device of ["a", "b", "c", "d", "e"]) expect((await registry.share(device)).allowed).toBe(true);
    await evictDurableObject(registry);
    expect((await registry.share("f")).allowed).toBe(false);
    vi.setSystemTime(Date.UTC(2027, 1, 1, 0, 1));
    expect((await registry.share("f")).allowed).toBe(true);
    const rows = await runInDurableObject(registry, (_, { storage }) => storage.sql.exec("SELECT period FROM turn").toArray());
    expect(rows).toEqual([{ period: "2027-02" }, { period: "2027-02-01" }]);
  });

  it("asks for the traffic every five minutes if it may, and ends when there was too much", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 2, 5) });
    const registry = fresh();
    expect((await registry.share("a")).measure).toBeNull();
    await runInDurableObject(registry, (instance: ContrailRegistry) => {
      Object.assign(instance, { env: { ...env, TURN_ANALYTICS_TOKEN: "a-token" } });
    });
    expect(await registry.share("b")).toEqual({ allowed: true, measure: "2027-03" });
    expect(await registry.share("c")).toEqual({ allowed: true, measure: null });
    await registry.measured("2027-03", 1.1e9);
    expect(await registry.share("d")).toEqual({ allowed: false, measure: null });
    vi.setSystemTime(Date.UTC(2027, 2, 5, 0, 5));
    expect((await registry.share("d")).measure).toBe("2027-03");
    vi.setSystemTime(Date.UTC(2027, 3, 1));
    expect(await registry.share("d")).toEqual({ allowed: true, measure: "2027-04" });
  });
});
