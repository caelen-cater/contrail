import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContrailLimiter } from "../../src/limiter.ts";
import type { ContrailRoom } from "../../src/room.ts";
import { Device, Line, roomOf } from "./helpers.ts";

const INTERVAL = 60_000;

const alarmIn = async (receiver: Device) =>
  runInDurableObject(roomOf(receiver), async (_, { storage }) => {
    const at = await storage.getAlarm();
    return at === null ? null : at - Date.now();
  });

/** Lets the room believe that time has passed. Its sockets keep the real time of their last ping. */
function later(ms: number): void {
  vi.setSystemTime(Date.now() + ms);
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a room that is put to sleep between any two steps", () => {
  it("signs devices in, passes envelopes on, and tells who is there", async () => {
    const [tv, ana] = [new Device(), new Device()];
    const room = roomOf(tv);

    const receiver = await Line.dial(tv, tv);
    await evictDurableObject(room);
    await receiver.signIn();
    expect((await receiver.next("relay.ready")).body.get("online")).toBe(true);

    await evictDurableObject(room);
    const { line: sender, ready } = await Line.join(ana, tv);
    expect(ready.get("online")).toBe(true);
    await evictDurableObject(room);
    expect((await receiver.next("relay.peer")).body.get("online")).toBe(true);

    sender.send(tv.id);
    expect((await receiver.next("msg")).envelope.from).toBe(ana.id);
    await evictDurableObject(room);
    receiver.send(ana.id);
    expect((await sender.next("msg")).envelope.from).toBe(tv.id);

    await evictDurableObject(room);
    sender.socket.close(1000);
    expect((await receiver.next("relay.peer")).body.get("online")).toBe(false);
  });

  it("passes on everything that a sender wrote before it closed", async () => {
    const [tv, ana] = [new Device(), new Device()];
    const { line: receiver } = await Line.join(tv, tv);
    const { line: sender } = await Line.join(ana, tv, "198.51.100.20");
    await receiver.next("relay.peer");
    // As far away as the object that counts often is.
    vi.spyOn(ContrailLimiter.prototype, "take").mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 20, 0)));
    const types = [...Array<string>(10).fill("pake.a"), "msg", "bye"];
    for (const type of types) sender.send(tv.id, type);
    sender.socket.close(1000);
    for (const type of types) await receiver.next(type);
    expect((await receiver.next("relay.peer")).body.get("online")).toBe(false);
  });

  it("answers ping without waking up", async () => {
    const tv = new Device();
    const { line } = await Line.join(tv, tv);
    await evictDurableObject(roomOf(tv));
    line.socket.send("ping");
    await line.until(() => line.texts.includes("pong"), "pong");
    await expect(evictDurableObject(roomOf(tv))).rejects.toThrow(/not.*running/i);
  });

  it("still tells senders that the receiver has gone", async () => {
    const [tv, ana] = [new Device(), new Device()];
    const { line: receiver } = await Line.join(tv, tv);
    const { line: sender } = await Line.join(ana, tv);
    receiver.socket.close(1000);
    await receiver.until(() => receiver.closed !== null, "the end of the socket");
    await evictDurableObject(roomOf(tv));
    await sender.until(() => sender.frames.length > 0, "relay.peer", 5000);
    expect((await sender.next("relay.peer")).body.get("online")).toBe(false);
  });

  it("falls asleep by itself, with its sockets open", { timeout: 30_000 }, async () => {
    const tv = new Device();
    const { line } = await Line.join(tv, tv);
    // The alarm for the sign-in goes off after 10 seconds, and a sleeping object cannot be evicted.
    await new Promise((resolve) => setTimeout(resolve, 22_000));
    await expect(evictDurableObject(roomOf(tv))).rejects.toThrow(/not.*running/i);
    expect(line.closed).toBeNull();
    line.send("relay", "relay.token");
    await line.next("relay.token");
  });
});

describe("a room and the people in it", () => {
  it("has no name that analytics could keep, and holds no address", async () => {
    const [tv, ana] = [new Device(), new Device()];
    const address = "198.51.100.21";
    await Line.join(tv, tv, address);
    await Line.join(ana, tv, address);
    // Not through `roomOf`, which knows the name itself.
    const room = env.CONTRAIL_ROOMS.get(env.CONTRAIL_ROOMS.idFromString(env.CONTRAIL_ROOMS.idFromName(tv.id).toString()));
    const { name, kept } = await runInDurableObject(room, (_, ctx) => ({
      name: ctx.id.name,
      kept: ctx.getWebSockets().map((socket) => JSON.stringify([socket.deserializeAttachment(), ctx.getTags(socket)])),
    }));
    expect(name).toBeUndefined();
    expect(kept).toHaveLength(2);
    for (const text of kept) expect(text).not.toContain(address);
  });

  it("gives back the place that a socket took, once it has closed", async () => {
    const ana = new Device();
    const counter = env.CONTRAIL_LIMITERS.get(env.CONTRAIL_LIMITERS.idFromName("198.51.100.22"));
    const left = () => runInDurableObject(counter, (_, { storage }) => storage.kv.get<{ sockets: { level: number } }>("buckets")!.sockets.level);
    const lines = [];
    for (let i = 0; i < 3; i++) lines.push((await Line.join(ana, new Device(), "198.51.100.22")).line);
    expect(await left()).toBeCloseTo(997, 0);
    for (const { socket } of lines.slice(1)) socket.close(1000);
    await expect.poll(left).toBeCloseTo(999, 0);
  });

  it("starts again without a device that goes on sending after its socket was closed", async () => {
    const [tv, eve] = [new Device(), new Device()];
    const address = "198.51.100.23";
    const { line } = await Line.join(tv, tv);
    const { line: flood } = await Line.join(eve, tv, address);
    // A WebSocket of this runtime closes when it is told to, and then sends nothing more. So only the room thinks that it is closed.
    await runInDurableObject(roomOf(tv), (_, ctx) => {
      const [raw] = ctx.getWebSockets(env.CONTRAIL_LIMITERS.idFromName(address).toString());
      raw!.serializeAttachment({ state: "gone" });
    });
    for (let i = 0; i < 5_000; i++) flood.socket.send(new Uint8Array(1));
    line.send("relay", "relay.token");
    await line.next("relay.peer");
    await line.next("relay.token");
    flood.socket.send(new Uint8Array(1));
    await line.until(() => line.closed !== null, "the end of the display's socket");
    await expect(Line.dial(eve, tv, address)).rejects.toThrow(/429/);
    expect((await Line.join(tv, tv)).ready.get("online")).toBe(true);
  });

  it("sends everybody away when the relay is switched off", async () => {
    const [tv, ana] = [new Device(), new Device()];
    const { line: receiver } = await Line.join(tv, tv);
    const { line: sender } = await Line.join(ana, tv);
    await runInDurableObject(roomOf(tv), (room: ContrailRoom) => {
      Object.assign(room, { env: { ...env, SWITCHED_OFF: true } });
    });
    await runDurableObjectAlarm(roomOf(tv));
    await receiver.until(() => receiver.closed === 1001 && sender.closed === 1001, "the end of both sockets");
    expect(await alarmIn(tv)).toBeNull();
    expect(await runInDurableObject(roomOf(tv), (_, { storage }) => [...storage.kv.list()])).toEqual([]);
  });
});

describe("the alarm of a room", () => {
  it("is set once for the sign-in, and then for no more than every third keepalive", async () => {
    const tv = new Device();
    await Line.join(tv, tv);
    expect(await alarmIn(tv)).toBeLessThanOrEqual(10_000);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10_000 });
    await runDurableObjectAlarm(roomOf(tv));
    const next = (await alarmIn(tv))!;
    expect(next).toBeGreaterThan(INTERVAL * 3 - 10_001);
    expect(next).toBeLessThanOrEqual(INTERVAL * 3.5);
  });

  it("closes a socket that has said nothing for three keepalives", async () => {
    const tv = new Device();
    const { line } = await Line.join(tv, tv);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    later(INTERVAL * 2.9);
    await runDurableObjectAlarm(roomOf(tv));
    expect(line.closed).toBeNull();
    later(INTERVAL * 0.6);
    await runDurableObjectAlarm(roomOf(tv));
    await line.until(() => line.closed !== null, "the end of the socket");
    expect(line.closed).toBe(4002);
  });

  it("closes a socket that has not signed in", async () => {
    const tv = new Device();
    const line = await Line.dial(tv, tv);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10_000 });
    await runDurableObjectAlarm(roomOf(tv));
    await line.until(() => line.closed !== null, "the end of the socket");
    expect(line.closed).toBe(4002);
  });

  it("leaves nothing behind when everybody has fallen silent", async () => {
    const [tv, ana] = [new Device(), new Device()];
    const { line: receiver } = await Line.join(tv, tv);
    const { line: sender } = await Line.join(ana, tv);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + INTERVAL * 3.5 });
    await runDurableObjectAlarm(roomOf(tv));
    later(3_000);
    await runDurableObjectAlarm(roomOf(tv));
    await receiver.until(() => receiver.closed === 4002 && sender.closed === 4002, "the end of both sockets");
    expect(await alarmIn(tv)).toBeNull();
    expect(await runInDurableObject(roomOf(tv), (_, { storage }) => [...storage.kv.list()])).toEqual([]);
  });

  it("leaves nothing behind when everybody has gone", async () => {
    const tv = new Device();
    const { line } = await Line.join(tv, tv);
    line.socket.close(1000);
    await line.until(() => line.closed !== null, "the end of the socket");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3_000 });
    await runDurableObjectAlarm(roomOf(tv));
    expect(await alarmIn(tv)).toBeNull();
    const kept = await runInDurableObject(roomOf(tv), (_, { storage }) => [...storage.kv.list()]);
    expect(kept).toEqual([]);
  });
});
