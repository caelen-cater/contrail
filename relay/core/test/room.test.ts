import { describe, expect, test } from "bun:test";
import { DEFAULT_LIMITS, encode, MAX_ENVELOPE, MemoryLimiter, readEnvelope, TRAFFIC_UNIT, type LimitName } from "../src/index.ts";
import { Device, envelope, World } from "./helpers.ts";

const offline = (id: string) => ({ type: "relay.peer", id, online: false });
const online = (id: string) => ({ type: "relay.peer", id, online: true });

describe("signing in", () => {
  test("the challenge comes first and says what the relay knows", () => {
    const world = new World();
    const socket = world.dial();
    const [{ envelope: outer, body }] = socket.read() as [ReturnType<typeof socket.read>[0]];
    expect(outer).toMatchObject({ v: 1, from: "relay", to: world.receiver.id, type: "relay.challenge", ch: undefined });
    expect(body.get("nonce")).toHaveLength(32);
    expect(body.get("host")).toBe("relay.test");
    expect(body.get("time")).toBe(world.clock.wall);
    expect(body.get("proto")).toEqual([1]);
  });

  test("every socket gets its own nonce", () => {
    const world = new World();
    const nonces = [world.dial(), world.dial()].map((socket) => String(socket.read()[0]!.body.get("nonce")));
    expect(nonces[0]).not.toBe(nonces[1]);
  });

  test("a receiver gets its ID, a token and who is there", () => {
    const world = new World();
    const [a, b] = [new Device(), new Device()];
    world.join(a);
    world.join(a);
    world.join(b);
    const { ready } = world.join(world.receiver);
    expect(ready).toMatchObject({ type: "relay.ready", id: world.receiver.id, online: true, ping: 30, expires: world.clock.wall + 3_600_000 });
    expect((ready["peers"] as string[]).toSorted()).toEqual([a.id, b.id].toSorted());
    expect(world.tokens.check(ready["token"] as string)).toEqual({ id: world.receiver.id, role: "receiver", room: world.receiver.id });
  });

  test("a sender gets whether the receiver is there, and no list of peers", () => {
    const world = new World();
    const sender = new Device();
    const before = world.join(sender).ready;
    expect(before).toMatchObject({ id: sender.id, online: false });
    expect(before).not.toHaveProperty("peers");
    world.join(world.receiver);
    expect(world.join(new Device()).ready).toMatchObject({ online: true });
    expect(world.tokens.check(before["token"] as string)).toEqual({ id: sender.id, role: "sender", room: world.receiver.id });
  });

  test("the relay's names are its own, whatever Host said", () => {
    const world = new World({ names: ["relay.test", "192.168.1.5:8443"] });
    const socket = world.dial({ host: "something.else" });
    void world.send(socket, world.authFrame(socket, new Device(), "sender", { host: "192.168.1.5:8443" }));
    expect(socket.told()).toMatchObject([{ type: "relay.ready" }]);
  });

  test("with no name of its own the relay takes the Host it was asked for, if the operator lets it", () => {
    const world = new World({ names: [], acceptHost: (host) => host === "box:8080" });
    const good = world.dial({ host: "box:8080" });
    void world.send(good, world.authFrame(good, new Device(), "sender", { host: "box:8080" }));
    expect(good.told()).toMatchObject([{ type: "relay.ready" }]);

    for (const [asked, signed] of [["evil.example", "evil.example"], ["box:8080", "box"], [null, "box:8080"]] as const) {
      const bad = world.dial({ host: asked });
      void world.send(bad, world.authFrame(bad, new Device(), "sender", { host: signed }));
      expect(bad.closedWith?.code).toBe(4003);
    }
  });

  const failures: [string, number, (world: World, device: Device) => [Record<string, any>, Record<string, any>]][] = [
    ["a host that is not this relay", 4003, () => [{ host: "other.test" }, {}]],
    ["a signature over something else", 4003, () => [{ sig: new Uint8Array(64).fill(1) }, {}]],
    ["a from that is not the device ID of the key", 4003, () => [{}, { from: new Device().id }]],
    ["somebody else's key", 4003, () => [{ key: new Device().key }, {}]],
    ["a key that is 31 bytes", 4000, () => [{ key: new Uint8Array(31) }, {}]],
    ["a signature that is 63 bytes", 4000, () => [{ sig: new Uint8Array(63) }, {}]],
    ["no signature", 4000, () => [{ sig: undefined }, {}]],
    ["an unknown role", 4000, () => [{ role: "admin" }, {}]],
    ["a host that is not text", 4000, () => [{ host: 5, sig: new Uint8Array(64) }, {}]],
    ["an app that is not text", 4000, () => [{ app: 5 }, {}]],
    ["another type", 4000, () => [{}, { type: "relay.token" }]],
    ["another addressee", 4000, (world) => [{}, { to: world.receiver.id }]],
    ["a body that is not CBOR", 4000, () => [{}, { body: new Uint8Array([0xff]) }]],
    ["a body that is not a map", 4000, () => [{}, { body: encode([1]) }]],
    ["a missing body", 4000, () => [{}, { body: undefined }]],
  ];
  for (const [what, code, change] of failures) {
    test(`${what} is closed with ${code}`, () => {
      const world = new World();
      const device = new Device();
      const socket = world.dial();
      void world.send(socket, world.authFrame(socket, device, "sender", ...change(world, device)));
      expect(socket.closedWith?.code).toBe(code);
      expect(socket.take()).toEqual([]);
    });
  }

  test("the role has to fit the room", () => {
    const world = new World();
    const asSender = world.dial();
    void world.send(asSender, world.authFrame(asSender, world.receiver, "sender"));
    expect(asSender.closedWith?.code).toBe(4003);
    const asReceiver = world.dial();
    void world.send(asReceiver, world.authFrame(asReceiver, new Device(), "receiver"));
    expect(asReceiver.closedWith?.code).toBe(4003);
  });

  test("a sign-in for one socket does not work on another", () => {
    const world = new World();
    const device = new Device();
    const [first, second] = [world.dial(), world.dial()];
    const frame = world.authFrame(first, device, "sender");
    void world.send(second, frame);
    expect(second.closedWith?.code).toBe(4003);
  });

  test("anything but relay.auth closes the socket with 4000", () => {
    const world = new World();
    for (const frame of [new Uint8Array(), new Uint8Array([0]), envelope({ from: "a", to: "b" }), new Uint8Array(70_000), "hello"]) {
      const socket = world.dial();
      void world.send(socket, frame);
      expect(socket.closedWith?.code).toBe(4000);
    }
  });

  test("ten seconds, then 4002", () => {
    const world = new World();
    const slow = world.dial();
    world.advance(5_000);
    const later = world.dial();
    world.advance(4_999);
    expect(slow.closedWith).toBeNull();
    world.advance(1);
    expect(slow.closedWith?.code).toBe(4002);
    expect(later.closedWith).toBeNull();
    world.advance(5_000);
    expect(later.closedWith?.code).toBe(4002);
  });

  test("a sign-in that comes after ten seconds is too late even when the alarm is", () => {
    const world = new World();
    const socket = world.dial();
    const frame = world.authFrame(socket, new Device(), "sender");
    world.clock.advance(10_000);
    void world.send(socket, frame);
    expect(socket.closedWith?.code).toBe(4002);
  });

  test("signing in stops the clock", () => {
    const world = new World();
    const socket = world.join(new Device());
    world.advance(60_000);
    expect(socket.closedWith).toBeNull();
  });
});

describe("routing", () => {
  function setUp(options?: ConstructorParameters<typeof World>[0]) {
    const world = new World(options);
    const receiver = world.join(world.receiver);
    const device = new Device();
    const sender = world.join(device);
    receiver.take();
    return { world, receiver, device, sender, room: world.receiver.id };
  }
  const refusal = (code: string, to: string, seq: number, ch: Uint8Array | null = new Uint8Array(16).fill(7)) => [
    { type: "relay.error", code, re: new Map<string, unknown>([["to", to], ["seq", seq], ...(ch ? [["ch", ch] as const] : [])]) },
  ];

  test("1: more than 65,536 bytes closes with 4009, and exactly that many does not", () => {
    const { world, receiver, device, sender, room } = setUp();
    const overhead = envelope({ from: device.id, to: room, body: new Uint8Array(65_000) }).length - 65_000;
    const largest = envelope({ from: device.id, to: room, body: new Uint8Array(MAX_ENVELOPE - overhead) });
    expect(largest).toHaveLength(MAX_ENVELOPE);
    void world.send(sender, largest);
    expect(receiver.take()).toEqual([largest]);
    void world.send(sender, envelope({ from: device.id, to: room, body: new Uint8Array(MAX_ENVELOPE - overhead + 1) }));
    expect(sender.closedWith?.code).toBe(4009);
    expect(receiver.told()).toEqual([offline(device.id)]);
  });

  test("2: what is not an envelope closes with 4000", () => {
    const good = { v: 1, from: "", to: "", type: "msg", seq: 0, ch: new Uint8Array(16), body: new Uint8Array() };
    const bad: Uint8Array[] = [
      new Uint8Array(),
      encode([1, 2]),
      encode("text"),
      ...["v", "from", "to", "type", "seq", "body"].map((key) => encode({ ...good, [key]: undefined })),
      encode({ ...good, v: "1" }),
      encode({ ...good, v: -1 }),
      encode({ ...good, seq: -1 }),
      encode({ ...good, seq: null }),
      encode({ ...good, from: 5 }),
      encode({ ...good, to: new Uint8Array(20) }),
      encode({ ...good, type: 1 }),
      encode({ ...good, body: "text" }),
      encode({ ...good, body: { a: 1 } }),
      new Uint8Array([...encode(good), 0]),
    ];
    for (const frame of bad) {
      const { world, receiver, sender } = setUp();
      void world.send(sender, frame);
      expect(sender.closedWith?.code).toBe(4000);
      expect(receiver.told()).toMatchObject([{ type: "relay.peer", online: false }]);
    }
  });

  test("3: another from is not_allowed, and comes before every later rule", () => {
    const { world, receiver, sender, room } = setUp();
    void world.send(sender, envelope({ from: new Device().id, to: room, seq: 9 }));
    void world.send(sender, envelope({ from: new Device().id, to: "relay", type: "relay.token", seq: 10 }));
    expect(sender.told()).toMatchObject([...refusal("not_allowed", room, 9), ...refusal("not_allowed", "relay", 10)]);
    expect(receiver.take()).toEqual([]);
  });

  test("4: relay.token is answered and anything else to the relay is ignored", () => {
    const { world, device, sender } = setUp();
    world.advance(1_000);
    for (const type of ["relay.auth", "relay.peer", "msg", "relay.new-in-version-9"]) {
      void world.send(sender, envelope({ from: device.id, to: "relay", type }));
    }
    expect(sender.take()).toEqual([]);
    void world.send(sender, envelope({ from: device.id, to: "relay", type: "relay.token", ch: undefined, body: encode({}) }));
    const [answer] = sender.told();
    expect(answer).toMatchObject({ type: "relay.token", expires: world.clock.wall + 3_600_000 });
    expect(world.tokens.check(answer!["token"] as string)).toMatchObject({ id: device.id, role: "sender" });
    expect(world.tokens.check(sender.ready["token"] as string)).not.toBeNull();
  });

  test("5: relay.* to a peer is not_allowed", () => {
    const { world, receiver, device, sender, room } = setUp();
    void world.send(sender, envelope({ from: device.id, to: room, type: "relay.peer", seq: 3 }));
    expect(sender.told()).toMatchObject(refusal("not_allowed", room, 3));
    expect(receiver.take()).toEqual([]);
  });

  test("6: a sender reaches only the receiver, and a receiver not itself", () => {
    const { world, receiver, device, sender, room } = setUp();
    const other = new Device();
    const third = world.join(other);
    receiver.take();
    void world.send(sender, envelope({ from: device.id, to: other.id, seq: 1 }));
    void world.send(sender, envelope({ from: device.id, to: device.id, seq: 2 }));
    void world.send(sender, envelope({ from: device.id, to: new Device().id, seq: 3 }));
    expect(sender.told().map((answer) => answer["code"])).toEqual(["not_allowed", "not_allowed", "not_allowed"]);
    void world.send(receiver, envelope({ from: room, to: room, seq: 4 }));
    expect(receiver.told()).toMatchObject(refusal("not_allowed", room, 4));
    expect(third.take()).toEqual([]);
  });

  test("7: pake.a over the limit is rate_limited, counted by client and only for pake.a", () => {
    const rate = { limit: 2, per: 3600 };
    const { world, receiver, device, sender, room } = setUp({
      limiter: (clock) => new MemoryLimiter({ ...DEFAULT_LIMITS.rates, pakes: rate }, clock),
    });
    const pake = envelope({ from: device.id, to: room, type: "pake.a", seq: 5 });
    for (let i = 0; i < 3; i++) void world.send(sender, pake);
    expect(receiver.take()).toHaveLength(2);
    expect(sender.told()).toMatchObject(refusal("rate_limited", room, 5));

    const neighbour = new Device();
    const sameAddress = world.join(neighbour);
    void world.send(sameAddress, envelope({ from: neighbour.id, to: room, type: "pake.a" }));
    expect(sameAddress.told()).toMatchObject([{ code: "rate_limited" }]);
    const stranger = new Device();
    const elsewhere = world.join(stranger, { client: "192.0.2.77" });
    receiver.take();
    void world.send(elsewhere, envelope({ from: stranger.id, to: room, type: "pake.a" }));
    void world.send(sender, envelope({ from: device.id, to: room, type: "hs.1" }));
    expect(receiver.take()).toHaveLength(2);
  });

  test("8: nobody there is peer_offline", () => {
    const world = new World();
    const device = new Device();
    const sender = world.join(device);
    void world.send(sender, envelope({ from: device.id, to: world.receiver.id, seq: 8, ch: undefined }));
    expect(sender.told()).toMatchObject(refusal("peer_offline", world.receiver.id, 8, null));
    const receiver = world.join(world.receiver);
    const gone = new Device().id;
    void world.send(receiver, envelope({ from: world.receiver.id, to: gone, seq: 1 }));
    expect(receiver.told()).toMatchObject(refusal("peer_offline", gone, 1));
  });

  test("9: everything else is forwarded byte for byte, whatever its version and type", () => {
    const { world, receiver, device, sender, room } = setUp();
    const frames = [
      envelope({ from: device.id, to: room, type: "hs.1" }),
      envelope({ from: device.id, to: room, type: "from.the.future", v: 9, extra: [1, { a: null }], seq: 2n ** 64n - 1n }),
      // Valid CBOR that no deterministic writer makes: keys out of order, a long integer.
      new Uint8Array([
        ...[0xa6, 0x64, ...Buffer.from("type"), 0x63, ...Buffer.from("msg"), 0x61, 0x76, 0x1b, 0, 0, 0, 0, 0, 0, 0, 1],
        ...[0x64, ...Buffer.from("from"), 0x74, ...Buffer.from(device.id), 0x62, ...Buffer.from("to"), 0x74, ...Buffer.from(room)],
        ...[0x63, ...Buffer.from("seq"), 0x00, 0x64, ...Buffer.from("body"), 0x40],
      ]),
    ];
    for (const frame of frames) void world.send(sender, frame);
    expect(receiver.take()).toEqual(frames);
    expect(sender.take()).toEqual([]);
    const back = envelope({ from: room, to: device.id, type: "hs.2" });
    void world.send(receiver, back);
    expect(sender.take()).toEqual([back]);
  });

  test("every socket of a sender gets what is sent to it, and only the one that asked gets errors", () => {
    const { world, receiver, device, sender, room } = setUp();
    const tab = world.join(device);
    const other = world.join(new Device());
    const frame = envelope({ from: room, to: device.id });
    void world.send(receiver, frame);
    expect([sender.take(), tab.take(), other.take()]).toEqual([[frame], [frame], []]);
    void world.send(tab, envelope({ from: device.id, to: device.id }));
    expect(tab.told()).toHaveLength(1);
    expect(sender.take()).toEqual([]);
  });

  test("an error repeats a sequence number that does not fit a double, and stays an envelope when `to` is huge", () => {
    const { world, device, sender } = setUp();
    void world.send(sender, envelope({ from: device.id, to: "x".repeat(65_000), seq: 2n ** 64n - 1n }));
    const [frame] = sender.take();
    expect(frame!.length).toBeLessThan(MAX_ENVELOPE);
    void world.send(sender, envelope({ from: device.id, to: "nobody", seq: 2n ** 64n - 1n }));
    const [answer] = sender.told();
    expect((answer!["re"] as Map<string, unknown>).get("seq")).toBe(2n ** 64n - 1n);
  });

  test("text other than ping closes with 4000", () => {
    const { world, sender } = setUp();
    void world.send(sender, "ping ");
    expect(sender.closedWith?.code).toBe(4000);
  });

  test("a closed socket can do nothing more", () => {
    const { world, receiver, device, sender, room } = setUp();
    void world.send(sender, "nonsense");
    receiver.take();
    void world.send(sender, envelope({ from: device.id, to: room }));
    world.hangUp(sender);
    expect(receiver.take()).toEqual([]);
  });

  test("the relay numbers its own envelopes on each socket", () => {
    const { world, receiver, device, sender } = setUp();
    for (let i = 0; i < 3; i++) void world.send(sender, envelope({ from: device.id, to: "nobody" }));
    const numbers = sender.take().map((frame) => Number(readEnvelope(frame)!.seq));
    expect(numbers).toEqual([numbers[0]!, numbers[0]! + 1, numbers[0]! + 2]);
    expect(receiver.take()).toEqual([]);
  });

  test("more envelopes than the limit closes with 4008, and the allowance fills up again", () => {
    const { world, device, sender, room } = setUp({ limits: { sender: { perSecond: 50, burst: 200 } } });
    const frame = envelope({ from: device.id, to: room });
    for (let i = 0; i < 200; i++) void world.send(sender, frame);
    world.advance(1_000);
    for (let i = 0; i < 50; i++) void world.send(sender, frame);
    expect(sender.closedWith).toBeNull();
    void world.send(sender, frame);
    expect(sender.closedWith?.code).toBe(4008);
  });

  test("a receiver may write more, because it answers everybody", () => {
    const { world, receiver, device, sender, room } = setUp();
    const { sender: one, receiver: all } = world.config.limits;
    expect(all.perSecond).toBeGreaterThan(one.perSecond);
    for (let i = 0; i < all.burst; i++) void world.send(receiver, envelope({ from: room, to: device.id }));
    expect(receiver.closedWith).toBeNull();
    expect(sender.take()).toHaveLength(all.burst);
    void world.send(receiver, envelope({ from: room, to: device.id }));
    expect(receiver.closedWith?.code).toBe(4008);
  });

  test("every hundredth envelope of a socket counts for its address, and too many of those close it with 4008", () => {
    const rate = { limit: 2, per: 3600 };
    const { world, device, sender, room } = setUp({
      limiter: (clock) => new MemoryLimiter({ ...DEFAULT_LIMITS.rates, traffic: rate }, clock),
    });
    const talk = (socket: typeof sender, from: Device, count: number) => {
      for (let i = 0; i < count; i++) {
        world.advance(20);
        socket.lastPing = world.clock.elapsed;
        void world.send(socket, envelope({ from: from.id, to: room }));
      }
    };
    talk(sender, device, TRAFFIC_UNIT * 2);
    const neighbour = new Device();
    const sameAddress = world.join(neighbour);
    const stranger = new Device();
    const elsewhere = world.join(stranger, { client: "192.0.2.77" });
    talk(elsewhere, stranger, TRAFFIC_UNIT);
    talk(sameAddress, neighbour, TRAFFIC_UNIT - 1);
    expect([sender.closedWith, sameAddress.closedWith, elsewhere.closedWith]).toEqual([null, null, null]);
    talk(sameAddress, neighbour, 1);
    expect(sameAddress.closedWith?.code).toBe(4008);
  });
});

describe("a limit that is kept elsewhere", () => {
  /** A room that stays the same one, as it does on a host while calls are under way. */
  function setUp() {
    const answers: { limit: LimitName; allow: () => void; fail: () => void }[] = [];
    const world = new World({
      limiter: () => ({
        take: (limit) => new Promise((resolve, reject) => answers.push({ limit, allow: () => resolve(0), fail: () => reject(new Error("no answer")) })),
      }),
    });
    const receiver = world.join(world.receiver);
    const device = new Device();
    const sender = world.join(device);
    receiver.take();
    const frame = (type: string, seq = 0, body = new Uint8Array(3)) => envelope({ from: device.id, to: world.receiver.id, type, seq, body });
    return { world, receiver, device, sender, room: world.room, answers, frame };
  }

  test("holds up only the socket that has to wait for it", async () => {
    const { world, receiver, sender, room, answers, frame } = setUp();
    const work = room.message(sender, frame("pake.a"));
    const other = new Device();
    const socket = world.join(other);
    receiver.take();
    const msg = envelope({ from: other.id, to: world.receiver.id });
    expect(room.message(socket, msg)).toBeUndefined();
    expect(receiver.take()).toEqual([msg]);
    const late = world.dial();
    expect(room.message(late, world.authFrame(late, new Device(), "sender"))).toBeUndefined();
    expect(late.told()).toMatchObject([{ type: "relay.ready" }]);
    answers[0]!.allow();
    await work;
  });

  test("does not lose what a socket sent before it closed", async () => {
    const { world, receiver, device, sender, room, answers, frame } = setUp();
    const frames = [frame("pake.a", 0), frame("msg", 1), frame("bye", 2)];
    const done = [...frames.map((data) => room.message(sender, data)), room.closed(sender)];
    await Bun.sleep(1);
    expect(receiver.take()).toEqual([]);
    answers[0]!.allow();
    await Promise.all(done);
    expect(receiver.take()).toEqual([...frames, expect.anything()]);
    expect(world.open).toContain(sender);
    expect(sender.attachment).toEqual({ state: "gone" });
    void room.message(receiver, envelope({ from: world.receiver.id, to: device.id }));
    expect(receiver.told()).toMatchObject([{ code: "peer_offline" }]);
  });

  test("does not hide a flood", async () => {
    const { world, receiver, sender, room, answers, frame } = setUp();
    const { burst } = world.config.limits.sender;
    const done = [room.message(sender, frame("pake.a"))];
    for (let i = 1; i < burst; i++) done.push(room.message(sender, frame("msg", i)));
    expect(sender.closedWith).toBeNull();
    void room.message(sender, frame("msg", burst));
    expect(sender.closedWith?.code).toBe(4008);
    answers[0]!.allow();
    await Promise.all(done);
    expect(receiver.told()).toEqual([offline(sender.ready["id"] as string)]);
  });

  test("does not let a socket fill the memory while it waits", async () => {
    const { sender, room, answers, frame } = setUp();
    void room.message(sender, frame("pake.a"));
    const large = frame("msg", 1, new Uint8Array(65_000));
    for (let i = 0; i < 16; i++) void room.message(sender, large);
    expect(sender.closedWith).toBeNull();
    void room.message(sender, large);
    expect(sender.closedWith?.code).toBe(4008);
    answers[0]!.allow();
  });

  test("that does not answer refuses the try at a code, and nothing else", async () => {
    const { receiver, sender, room, answers, frame } = setUp();
    const tried = room.message(sender, frame("pake.a", 5));
    answers.shift()!.fail();
    await tried;
    expect(receiver.take()).toEqual([]);
    expect(sender.told()).toMatchObject([{ type: "relay.error", code: "internal", re: new Map<string, unknown>([["seq", 5]]) }]);

    const done = Array.from({ length: TRAFFIC_UNIT }, (_, i) => room.message(sender, frame("msg", i)));
    expect(answers.map(({ limit }) => limit)).toEqual(["traffic"]);
    answers.shift()!.fail();
    await Promise.all(done);
    expect(receiver.take()).toHaveLength(TRAFFIC_UNIT);
  });

  test("keeps the order of frames", async () => {
    const { world, receiver, device, sender, room, answers } = setUp();
    const frames = ["pake.a", "msg", "pake.a", "bye"].map((type, seq) =>
      envelope({ from: device.id, to: world.receiver.id, type, seq }),
    );
    const done = frames.map((frame) => room.message(sender, frame));
    await Bun.sleep(1);
    expect(receiver.take()).toEqual([]);
    answers.shift()!.allow();
    await Bun.sleep(1);
    expect(receiver.take()).toEqual(frames.slice(0, 2));
    const late = envelope({ from: device.id, to: world.receiver.id, seq: 4 });
    done.push(room.message(sender, late));
    answers.shift()!.allow();
    await Promise.all(done);
    expect(receiver.take()).toEqual([...frames.slice(2), late]);
  });
});

describe("presence", () => {
  test("senders hear that the receiver is gone after 2 seconds, not before", () => {
    const world = new World();
    const receiver = world.join(world.receiver);
    const sender = world.join(new Device());
    world.advance(20_000);
    world.hangUp(receiver);
    world.advance(1_999);
    expect(sender.take()).toEqual([]);
    world.advance(1);
    expect(sender.told()).toEqual([offline(world.receiver.id)]);
    world.advance(4_000);
    world.join(world.receiver);
    expect(sender.told()).toEqual([online(world.receiver.id)]);
  });

  test("a receiver that comes back in time was never away", () => {
    const world = new World();
    const receiver = world.join(world.receiver);
    const device = new Device();
    const sender = world.join(device);
    world.hangUp(receiver);
    world.advance(1_500);
    const back = world.join(world.receiver);
    expect(back.ready["peers"]).toEqual([device.id]);
    world.advance(10_000);
    expect(sender.take()).toEqual([]);
  });

  test("during the wait a new sender hears online, and envelopes get peer_offline", () => {
    const world = new World();
    const receiver = world.join(world.receiver);
    world.hangUp(receiver);
    world.advance(1_000);
    const device = new Device();
    const sender = world.join(device);
    expect(sender.ready).toMatchObject({ online: true });
    void world.send(sender, envelope({ from: device.id, to: world.receiver.id }));
    expect(sender.told()).toMatchObject([{ code: "peer_offline" }]);
    world.advance(1_000);
    expect(sender.told()).toEqual([offline(world.receiver.id)]);
    expect(world.join(new Device()).ready).toMatchObject({ online: false });
  });

  test("a receiver that the relay itself closes is gone from that moment", () => {
    const world = new World();
    const receiver = world.join(world.receiver);
    const sender = world.join(new Device());
    void world.send(receiver, "nonsense");
    world.advance(1_000);
    // The other end is slow to let go of the connection.
    world.hangUp(receiver);
    world.advance(999);
    expect(sender.take()).toEqual([]);
    world.advance(1);
    expect(sender.told()).toEqual([offline(world.receiver.id)]);
  });

  test("a second receiver replaces the first without a word to senders", () => {
    const world = new World();
    const first = world.join(world.receiver);
    const device = new Device();
    const sender = world.join(device);
    first.take();
    const second = world.join(world.receiver);
    expect(first.closedWith?.code).toBe(4001);
    world.hangUp(first);
    world.advance(10_000);
    expect(sender.take()).toEqual([]);
    const frame = envelope({ from: device.id, to: world.receiver.id });
    void world.send(sender, frame);
    expect(second.take()).toEqual([frame]);
    expect(first.take()).toEqual([]);
  });

  test("a sign-in that fails replaces nobody", () => {
    const world = new World();
    const receiver = world.join(world.receiver);
    const thief = world.dial();
    void world.send(thief, world.authFrame(thief, world.receiver, "receiver", { sig: new Uint8Array(64) }));
    expect(thief.closedWith?.code).toBe(4003);
    expect(receiver.closedWith).toBeNull();
  });

  test("the receiver hears of a sender's first socket and its last, at once", () => {
    const world = new World();
    const receiver = world.join(world.receiver);
    const device = new Device();
    const one = world.join(device);
    expect(receiver.told()).toEqual([online(device.id)]);
    const two = world.join(device);
    world.hangUp(one);
    expect(receiver.take()).toEqual([]);
    world.hangUp(two);
    expect(receiver.told()).toEqual([offline(device.id)]);
  });

  test("senders hear nothing about each other", () => {
    const world = new World();
    const sender = world.join(new Device());
    world.hangUp(world.join(new Device()));
    expect(sender.take()).toEqual([]);
  });
});

describe("keepalive", () => {
  test("three intervals without a ping is 4002, before a fourth has passed", () => {
    const world = new World();
    const silent = world.join(new Device());
    world.advance(89_999);
    expect(silent.closedWith).toBeNull();
    world.advance(30_000);
    expect(silent.closedWith?.code).toBe(4002);
  });

  test("pings keep a socket open and envelopes do not", () => {
    const world = new World();
    const receiver = world.join(world.receiver);
    const talker = new Device();
    const talking = world.join(talker);
    for (let i = 0; i < 20; i++) {
      world.advance(10_000);
      if (i % 2 === 0) receiver.lastPing = world.clock.elapsed;
      void world.send(talking, envelope({ from: talker.id, to: world.receiver.id }));
    }
    expect(receiver.closedWith).toBeNull();
    expect(talking.closedWith?.code).toBe(4002);
  });

  test("a room with nobody in it stops waking up", () => {
    const world = new World();
    world.hangUp(world.join(world.receiver));
    world.advance(200_000);
    expect(world.alarmAt).toBeNull();
    expect(world.state).toEqual({});
  });
});

describe("room limits", () => {
  test("a sender has at least 8 sockets, and one too many is closed with 4008", () => {
    const world = new World({ limits: { senderSockets: 8 } });
    const device = new Device();
    const sockets = Array.from({ length: 9 }, () => world.join(device));
    expect(sockets.slice(0, 8).every((socket) => socket.closedWith === null)).toBe(true);
    expect(sockets[8]!.closedWith?.code).toBe(4008);
  });

  test("a room full of senders still lets its receiver in", () => {
    const world = new World({ limits: { roomSockets: 64, pendingSockets: 64 } });
    const senders = Array.from({ length: 65 }, () => world.join(new Device()));
    expect(senders.filter((socket) => socket.closedWith === null)).toHaveLength(64);
    expect(senders[64]!.closedWith?.code).toBe(4008);
    expect(world.join(world.receiver).ready).toMatchObject({ type: "relay.ready" });
  });

  test("an address that has taken every seat gives one up to somebody else", () => {
    const world = new World({ limits: { roomSockets: 64, senderSockets: 8 } });
    const receiver = world.join(world.receiver);
    const crowd = Array.from({ length: 8 }, () => new Device()).flatMap((device) =>
      Array.from({ length: 8 }, () => (world.advance(1), world.join(device))),
    );
    receiver.take();
    const [one, two] = [new Device(), new Device()];
    expect(world.join(one, { client: "192.0.2.77" }).ready).toMatchObject({ type: "relay.ready" });
    expect(world.join(two, { client: "192.0.2.78" }).ready).toMatchObject({ type: "relay.ready" });
    expect(receiver.told()).toEqual([online(one.id), online(two.id)]);
    expect(crowd.map((socket) => socket.closedWith?.code)).toEqual([4008, 4008, ...Array(62).fill(undefined)]);
    // It does not get it back by asking again.
    expect(world.join(new Device()).closedWith?.code).toBe(4008);
    expect(crowd.filter((socket) => socket.closedWith)).toHaveLength(2);
  });

  test("a sender that comes back from another address while the room is full is there for the receiver", () => {
    const world = new World({ limits: { roomSockets: 3 } });
    const receiver = world.join(world.receiver);
    const walker = new Device();
    const before = world.join(walker);
    for (let i = 0; i < 2; i++) world.advance(1), world.join(new Device());
    receiver.take();
    world.join(walker, { client: "192.0.2.77" });
    expect(before.closedWith?.code).toBe(4008);
    expect(receiver.told()).toEqual([offline(walker.id), online(walker.id)]);
  });

  test("a device that does not read is cut off, and counts as gone", () => {
    const world = new World();
    const receiver = world.join(world.receiver);
    const device = new Device();
    const sender = world.join(device);
    const frame = envelope({ from: device.id, to: world.receiver.id });
    receiver.backlog = 16 * MAX_ENVELOPE;
    void world.send(sender, frame);
    expect(receiver.closedWith).toBeNull();
    receiver.backlog += 1;
    void world.send(sender, frame);
    expect(receiver.closedWith?.code).toBe(4008);
    void world.send(sender, frame);
    expect(sender.told()).toMatchObject([{ code: "peer_offline" }]);
    world.advance(2_000);
    expect(sender.told()).toEqual([offline(world.receiver.id)]);
  });

  test("an address that opens sockets without end pushes out only its own", () => {
    const world = new World({ limits: { pendingSockets: 4 } });
    const slow = world.dial({ client: "192.0.2.77" });
    const flood = Array.from({ length: 20 }, () => (world.advance(1), world.dial()));
    expect(slow.closedWith).toBeNull();
    expect(flood.filter((socket) => socket.closedWith === null)).toEqual(flood.slice(-3));
  });

  test("sockets that never sign in cannot keep the receiver out", () => {
    const world = new World({ limits: { pendingSockets: 64 } });
    const idle = Array.from({ length: 64 }, () => {
      world.advance(1);
      return world.dial();
    });
    expect(world.join(world.receiver).ready).toMatchObject({ type: "relay.ready" });
    expect(idle.filter((socket) => socket.closedWith?.code === 4008)).toHaveLength(1);
    expect(idle[0]!.closedWith?.code).toBe(4008);
  });
});

test("logs hold no whole device ID, address or token", () => {
  const world = new World({ limits: { sender: { perSecond: 1, burst: 3 } } });
  const receiver = world.join(world.receiver);
  const device = new Device();
  const sender = world.join(device, { client: "198.51.100.23" });
  const bad = world.dial();
  void world.send(bad, world.authFrame(bad, device, "sender", { host: "other.test" }));
  for (let i = 0; i < 6; i++) void world.send(sender, envelope({ from: device.id, to: world.receiver.id }));
  world.hangUp(receiver);
  const text = JSON.stringify(world.logs);
  expect(world.logs.length).toBeGreaterThan(4);
  for (const secret of [world.receiver.id, device.id, "198.51.100.23", receiver.ready["token"], sender.ready["token"]]) {
    expect(text).not.toContain(secret as string);
  }
});
