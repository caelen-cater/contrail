import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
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

describe("clearing up", () => {
  const MINUTE = 60_000;

  /** A day of displays that are online, each with a new code every hour, minute by minute. */
  const dayOf = (displays: number) =>
    runInDurableObject(fresh(), async (registry: ContrailRegistry, { storage }) => {
      const held = new Map<string, string>();
      let [alarms, latest] = [0, 0];
      const pass = async (display: (id: string, minute: number, number: number) => void, minutes: number) => {
        for (let minute = 0; minute < minutes; minute++) {
          vi.setSystemTime(Date.now() + MINUTE);
          for (let number = 0; number < displays; number++) display(`tv${number}`, minute, number);
          if (((await storage.getAlarm()) ?? Infinity) <= Date.now()) {
            alarms++;
            await storage.deleteAlarm();
            registry.alarm();
          }
          const [oldest] = storage.sql.exec("SELECT MIN(ends) AS ends FROM codes").toArray();
          if (oldest?.["ends"]) latest = Math.max(latest, Date.now() - Number(oldest["ends"]));
        }
      };
      await pass((id, minute, number) => {
        if ((minute + number * 7) % 60 === 0 || !held.has(id)) held.set(id, registry.pick(id, true).code);
        else if ((minute + number) % 5 === 0) registry.keep(id, held.get(id)!);
      }, 1440);
      const aDay = alarms;
      await pass(() => {}, 40);
      return { aDay, latest: latest / MINUTE, left: storage.sql.exec("SELECT * FROM codes").toArray(), alarm: await storage.getAlarm() };
    });

  // README.md and the site's page on privacy name these times, and README.md the number for a day.
  for (const [displays, most] of [[1, 150], [40, 288]] as const) {
    it(`leaves no code longer than 15 minutes after its end, with ${displays} online, and sleeps when they have gone`, async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 0, 14) });
      const { aDay, latest, left, alarm } = await dayOf(displays);
      expect(latest).toBeLessThanOrEqual(15);
      expect(aDay).toBeLessThanOrEqual(most);
      expect({ left, alarm }).toEqual({ left: [], alarm: null });
    });
  }

  it("comes back after the registry was put away, and sets one alarm for all displays", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 0, 14) });
    const registry = fresh();
    await registry.pick("tv", true);
    const alarmOf = () => runInDurableObject(registry, (_, { storage }) => storage.getAlarm());
    const first = await alarmOf();
    expect(first).toBe(Date.now() + 15 * MINUTE);
    await evictDurableObject(registry);
    vi.setSystemTime(Date.now() + MINUTE);
    await registry.pick("another", true);
    expect(await alarmOf()).toBe(first);
    vi.setSystemTime(Date.now() + 30 * MINUTE);
    expect(await runDurableObjectAlarm(registry)).toBe(true);
    expect(await alarmOf()).toBeNull();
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

  it("is forgotten at midnight UTC for devices and addresses, and with the month for everybody together", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 11, 30, 23) });
    const registry = fresh();
    await registry.share("a", "home");
    // The alarm for a code comes first, and must not make the registry forget to come back at midnight.
    await registry.pick("tv", true);
    const alarmOf = () => runInDurableObject(registry, (_, { storage }) => storage.getAlarm());
    expect(await alarmOf()).toBe(Date.UTC(2027, 11, 30, 23, 15));
    vi.setSystemTime(Date.UTC(2027, 11, 30, 23, 45));
    expect(await runDurableObjectAlarm(registry)).toBe(true);
    expect(await rowsOf(registry)).toHaveLength(3);
    expect(await alarmOf()).toBe(Date.UTC(2027, 11, 31));
    vi.setSystemTime(Date.UTC(2027, 11, 31));
    expect(await runDurableObjectAlarm(registry)).toBe(true);
    expect(await rowsOf(registry)).toEqual([{ day: "2027-12-30", who: "", given: 1 }]);
    expect(await alarmOf()).toBe(Date.UTC(2028, 0, 1));
    vi.setSystemTime(Date.UTC(2028, 0, 1));
    expect(await runDurableObjectAlarm(registry)).toBe(true);
    expect(await rowsOf(registry)).toEqual([]);
    expect(await alarmOf()).toBeNull();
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
