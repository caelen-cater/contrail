import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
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

afterEach(() => void vi.useRealTimers());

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
