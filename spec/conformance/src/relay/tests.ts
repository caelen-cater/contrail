import { check, equal, fail, oneOf, skip, sleep } from "../harness/check.ts";
import type { Test } from "../harness/runner.ts";
import * as P from "../protocol/index.ts";
import type { Answer, Got, RelaySocket, RelayTarget } from "./client.ts";

export interface RelayEnv {
  target: RelayTarget;
  /** A receiver and two senders in one room, shared by the tests that do not disturb them. */
  duo(): Promise<Duo>;
  restart?: string | undefined;
}

export interface Duo {
  tv: P.Identity;
  alice: P.Identity;
  bob: P.Identity;
  receiver: RelaySocket;
  sender: RelaySocket;
  other: RelaySocket;
}

export function makeDuo(target: RelayTarget): () => Promise<Duo> {
  let made: Promise<Duo> | undefined;
  const make = async (): Promise<Duo> => {
    const [tv, alice, bob] = [P.newIdentity(), P.newIdentity(), P.newIdentity()];
    const receiver = await target.receiver(tv);
    const sender = await target.sender(alice, tv);
    const other = await target.sender(bob, tv);
    return { tv, alice, bob, receiver, sender, other };
  };
  return () => (made ??= make());
}

const uid = (): { ch: P.Bytes; seq: number } => ({ ch: P.random(16), seq: Math.floor(Math.random() * 2 ** 40) });
const onChannel = (ch: P.Bytes) => (g: Got) => g.envelope.ch !== undefined && P.equal(g.envelope.ch, ch);

/** The relay.error about one envelope. */
async function errorFor(socket: RelaySocket, sent: P.Envelope, code: string, why: string): Promise<void> {
  const about = (g: Got): boolean => {
    if (g.envelope.type !== "relay.error") return false;
    const re = P.decodeMap(g.envelope.body)["re"] as Record<string, unknown> | undefined;
    return re?.["seq"] === sent.seq;
  };
  const got = await socket.frames.next(about, `relay.error for ${why}`, 3000);
  const body = P.decodeMap(got.envelope.body);
  equal(got.envelope.from, "relay", "from of relay.error");
  equal(body["code"], code, `the code of relay.error for ${why}`);
  equal(typeof body["message"], "string", "the type of message in relay.error");
  equal(body["re"], { to: sent.to, seq: sent.seq, ...(sent.ch ? { ch: sent.ch } : {}) }, "re in relay.error");
}

const forwarded = (socket: RelaySocket, ch: P.Bytes, what: string, timeout = 3000): Promise<Got> =>
  socket.frames.next(onChannel(ch), what, timeout);

const errorCode = (a: Answer): unknown => a.body?.error?.code;

function status(a: Answer, expected: number, code: string | null, what: string): void {
  if (a.status !== expected || (code !== null && errorCode(a) !== code))
    fail(`${what} got the wrong answer`, `${expected}${code ? ` with code ${code}` : ""}`, `${a.status} ${a.text.slice(0, 200)}`);
}

const needs = (target: RelayTarget, feature: string): void => {
  if (!target.has(feature)) skip(`this relay does not list "${feature}" in its features`);
};

const T: Test<RelayEnv>[] = [];
const test = (id: string, section: string, title: string, run: Test<RelayEnv>["run"], more: Partial<Test<RelayEnv>> = {}): void => {
  T.push({ id: `relay.${id}`, section, title, run, ...more });
};

// ---------------------------------------------------------------- signing in

test("signin.challenge", "5.2", "The relay speaks first, with relay.challenge", async ({ target, duo }) => {
  const { receiver, sender, tv } = await duo();
  for (const socket of [receiver, sender]) {
    const c = socket.challenge;
    equal(c.nonce.length, 32, "the length of nonce");
    equal(typeof c.host, "string", "the type of host");
    check(Array.isArray(c.proto) && c.proto.includes(1), "proto does not list version 1", "a list with 1", c.proto);
    check(Math.abs(c.time - Date.now()) < 5 * 60_000, "time is not the time in Unix milliseconds", `about ${Date.now()}`, c.time);
  }
  check(!P.equal(receiver.challenge.nonce, sender.challenge.nonce), "two sockets got the same nonce", "a random nonce each time");
  const first = receiver.frames.history[0]!.item.envelope;
  equal(first.type, "relay.challenge", "the first envelope");
  equal(first.to, tv.deviceId, "to of relay.challenge, which is the room");
  equal(first.v, 1, "v");
  equal(first.ch, undefined, "ch of a relay envelope");
  equal(target.info.host, receiver.challenge.host, "host in /.well-known/contrail, against the one in relay.challenge");
});

test("signin.ready-receiver", "5.2", "A receiver gets relay.ready with peers and online true", async ({ duo }) => {
  const { receiver, tv } = await duo();
  const r = receiver.ready;
  equal(r.id, tv.deviceId, "id");
  equal(r.online, true, "online");
  equal(r.peers, [], "peers of a receiver that is alone");
  equal(typeof r.token, "string", "the type of token");
  check(Number.isInteger(r.ping) && r.ping > 0, "ping is not a number of seconds", "a positive integer", r.ping);
  const life = r.expires - receiver.challenge.time;
  check(life > 0 && life <= 3_610_000, "the token does not last between 0 and 1 hour", "at most 3600000 ms after time", life);
});

test("signin.ready-sender", "5.2", "A sender gets relay.ready without peers, and whether the receiver is there", async ({ duo }) => {
  const { sender, alice } = await duo();
  equal(sender.ready.id, alice.deviceId, "id");
  equal(sender.ready.online, true, "online with the receiver in the room");
  equal(sender.ready.peers, undefined, "peers, which is for receivers");
});

test("signin.unknown-fields", "14", "Unknown fields in relay.auth and its envelope are ignored", async ({ target }) => {
  const id = P.newIdentity();
  const socket = await target.connect(id.deviceId);
  socket.send(socket.auth(id, "receiver", { later: { a: [1, null] } }, { later: true } as never));
  await socket.waitReady();
});

const rejected = (
  id: string,
  title: string,
  codes: number[],
  frame: (s: RelaySocket, sender: P.Identity, room: P.Identity) => P.Bytes | string,
  section = "5.2",
): void =>
  test(`signin.${id}`, section, title, async ({ target }) => {
    const [sender, room] = [P.newIdentity(), P.newIdentity()];
    const socket = await target.connect(room.deviceId);
    socket.send(frame(socket, sender, room));
    await socket.expectClose(codes, title.toLowerCase());
    equal(socket.frames.count((g) => g.envelope.type === "relay.ready"), 0, "the number of relay.ready");
  });

rejected("bad-signature", "A wrong signature", [4003], (s, id) => s.auth(id, "sender", { sig: P.random(64) }));
rejected("other-host", "A signature for another relay's host, passed on by that relay", [4003], (s, id) => {
  const host = "another-relay.example";
  return s.auth(id, "sender", { host, sig: P.signRelayAuth(id.idSeed, host, s.room, "sender", s.challenge.nonce) });
});
rejected("host-not-signed", "The right host with a signature over another one", [4003], (s, id) =>
  s.auth(id, "sender", { sig: P.signRelayAuth(id.idSeed, "another-relay.example", s.room, "sender", s.challenge.nonce) }),
);
rejected("other-room", "A signature for another room", [4003], (s, id) =>
  s.auth(id, "sender", { sig: P.signRelayAuth(id.idSeed, s.host, P.newIdentity().deviceId, "sender", s.challenge.nonce) }),
);
rejected("other-nonce", "A signature over another nonce", [4003], (s, id) =>
  s.auth(id, "sender", { sig: P.signRelayAuth(id.idSeed, s.host, s.room, "sender", P.random(32)) }),
);
rejected("role-not-signed", "A signature for the other role", [4003], (s, id) =>
  s.auth(id, "sender", { sig: P.signRelayAuth(id.idSeed, s.host, s.room, "receiver", s.challenge.nonce) }),
);
rejected("from-is-not-key", "A from that is not the device ID of key", [4003], (s, id) =>
  s.auth(id, "sender", {}, { from: P.newIdentity().deviceId }),
);
rejected("receiver-in-other-room", "A receiver in a room that is not its own", [4003], (s, id) => s.auth(id, "receiver"));
rejected("sender-in-own-room", "A sender in the room named after itself", [4003], (s, _, room) => s.auth(room, "sender"));
rejected(
  "small-order-key",
  "An identity key of small order, for which anyone can sign",
  [4003],
  (s) => {
    const idk = P.unhex(`01${"00".repeat(31)}`);
    const forged = P.concat(idk, new Uint8Array(32));
    return s.auth({ ...P.newIdentity(), idk, deviceId: P.deviceIdOf(idk) }, "sender", { sig: forged });
  },
  "3",
);
rejected("not-cbor", "A relay.auth that is not CBOR", [4000], () => Uint8Array.of(0xff, 0x00, 0x01));
rejected("short-key", "A key of 31 bytes", [4000], (s, id) => s.auth(id, "sender", { key: id.idk.subarray(1) }));
rejected("missing-field", "A relay.auth without sig", [4000], (s, id) => {
  const body = P.encode({ key: id.idk, role: "sender", host: s.host });
  return P.encode(s.envelope(id.deviceId, "relay", "relay.auth", { body }) as never);
});
rejected("message-first", "A frame before relay.auth", [4000], (s, id, room) =>
  P.encode(s.envelope(id.deviceId, room.deviceId, "msg", { ch: P.random(16) }) as never),
);
rejected("text-frame", "A text frame that is not ping, before signing in", [4000], () => "hello");

test(
  "signin.timeout",
  "5.2",
  "A socket that has not signed in within 10 seconds is closed with 4002, and ping does not put it off",
  async ({ target }) => {
    const socket = await target.connect(P.newIdentity().deviceId);
    const pings = setInterval(() => socket.closedWith === null && socket.send("ping"), 2000);
    socket.send("ping");
    try {
      await socket.texts.next((t) => t === "pong", "pong before signing in", 3000);
      await socket.expectClose([4002], "10 seconds without relay.auth", 13_500);
    } finally {
      clearInterval(pings);
    }
    const after = (socket.closedAt - socket.challengeAt) / 1000;
    check(after > 9, "the relay closed the socket too early", "after 10 s", `after ${after.toFixed(1)} s`);
  },
  { timeout: 25_000 },
);

// ---------------------------------------------------------------- routing

test("routing.forward", "5.2", "Envelopes go both ways, byte for byte", async ({ duo }) => {
  const { tv, alice, receiver, sender, other } = await duo();
  const up = uid();
  const raw = P.encode(sender.envelope(alice.deviceId, tv.deviceId, "msg", { ...up, body: P.random(500) }) as never);
  sender.send(raw);
  equal((await forwarded(receiver, up.ch, "the sender's envelope")).raw, raw, "the frame the receiver got");
  const down = uid();
  const answer = P.encode(receiver.envelope(tv.deviceId, alice.deviceId, "msg", { ...down, body: P.random(500) }) as never);
  receiver.send(answer);
  equal((await forwarded(sender, down.ch, "the receiver's envelope")).raw, answer, "the frame the sender got");
  await other.frames.none(onChannel(down.ch), "someone else's envelope", 300);
});

test("routing.unchanged", "5.2", "An envelope that is not in deterministic encoding is passed on as it came", async ({ duo }) => {
  const { tv, alice, receiver, sender } = await duo();
  const { ch } = uid();
  const pairs: [string, P.Value][] = [
    ["later", [1, null]],
    ["type", "msg"],
    ["to", tv.deviceId],
    ["from", alice.deviceId],
    ["ch", ch],
    ["body", P.random(10)],
    ["v", 1],
  ];
  // A seq in nine bytes, keys in the wrong order, and a field nobody knows.
  const raw = P.concat(Uint8Array.of(0xa8), ...pairs.flatMap(([k, v]) => [P.encode(k), P.encode(v)]), P.encode("seq"), P.unhex("1b0000000000000005"));
  sender.send(raw);
  equal((await forwarded(receiver, ch, "the envelope")).raw, raw, "the frame the receiver got");
});

test("routing.unknown-type", "14", "Envelope types and versions from the future are forwarded", async ({ duo }) => {
  const { tv, alice, receiver, sender } = await duo();
  for (const over of [{ type: "later.type" }, { v: 2 }, { v: 2, type: "hs.9" }]) {
    const id = uid();
    sender.sendEnvelope(alice.deviceId, tv.deviceId, "msg", { ...id, ...over });
    const got = await forwarded(receiver, id.ch, `an envelope with ${JSON.stringify(over)}`);
    equal(got.envelope, over, "the envelope the receiver got");
  }
});

test("routing.no-channel", "5.2", "An envelope without ch is not the relay's business, and is forwarded", async ({ duo }) => {
  const { tv, bob, receiver, other } = await duo();
  const seq = uid().seq;
  other.sendEnvelope(bob.deviceId, tv.deviceId, "later.type", { seq });
  await receiver.frames.next((g) => g.envelope.seq === seq && g.envelope.from === bob.deviceId, "the envelope", 3000);
});

test("routing.order", "5.2", "Envelopes arrive in the order they were sent, up to the burst of 200", async ({ duo }) => {
  const { tv, bob, receiver, other } = await duo();
  const { ch } = uid();
  for (let i = 0; i < 100; i++) other.sendEnvelope(bob.deviceId, tv.deviceId, "msg", { ch, seq: i });
  for (let i = 0; i < 100; i++) equal((await forwarded(receiver, ch, `envelope ${i} of 100`)).envelope.seq, i, "the order");
});

test("routing.largest", "4", "An envelope of exactly 65,536 bytes is forwarded", async ({ duo }) => {
  const { tv, alice, receiver, sender } = await duo();
  const { ch } = uid();
  const e = sender.envelope(alice.deviceId, tv.deviceId, "msg", { ch, body: new Uint8Array(65_000) });
  const short = 65_536 - P.encode(e as never).length;
  const raw = P.encode({ ...e, body: P.random(65_000 + short) } as never);
  equal(raw.length, 65_536, "the length of the suite's own frame");
  sender.send(raw);
  equal((await forwarded(receiver, ch, "the envelope")).raw.length, 65_536, "the length of what came");
});

test("routing.too-large", "5.2", "A frame of more than 65,536 bytes closes the socket with 4009 or 1009", async ({ target }) => {
  const tv = P.newIdentity();
  const socket = await target.receiver(tv);
  const e = socket.envelope(tv.deviceId, P.newIdentity().deviceId, "msg", { ch: P.random(16), body: new Uint8Array(65_536) });
  socket.send(P.encode(e as never));
  await socket.expectClose([4009, 1009], "an envelope that is too large");
});

test("routing.spoofed-from", "5.2", "An envelope with another device's from is answered with not_allowed", async ({ duo }) => {
  const { tv, bob, receiver, sender } = await duo();
  const id = uid();
  const sent = sender.sendEnvelope(bob.deviceId, tv.deviceId, "msg", id);
  await errorFor(sender, sent, "not_allowed", "an envelope in someone else's name");
  await receiver.frames.none(onChannel(id.ch), "the forged envelope", 300);
});

test("routing.sender-to-sender", "5.2", "A sender can write to the receiver only, whether or not the other is there", async ({ duo }) => {
  const { alice, bob, sender, other } = await duo();
  const id = uid();
  await errorFor(sender, sender.sendEnvelope(alice.deviceId, bob.deviceId, "msg", id), "not_allowed", "an envelope to a sender who is there");
  await other.frames.none(onChannel(id.ch), "an envelope from another sender", 300);
  const absent = sender.sendEnvelope(alice.deviceId, P.newIdentity().deviceId, "msg", uid());
  await errorFor(sender, absent, "not_allowed", "an envelope to a device that is not there");
});

test("routing.receiver-to-itself", "5.2", "A receiver cannot write to the room", async ({ duo }) => {
  const { tv, receiver } = await duo();
  await errorFor(receiver, receiver.sendEnvelope(tv.deviceId, tv.deviceId, "msg", uid()), "not_allowed", "a receiver's envelope to itself");
});

test("routing.peer-offline", "5.2", "An envelope to a sender who is not there is answered with peer_offline", async ({ duo }) => {
  const { tv, receiver } = await duo();
  const sent = receiver.sendEnvelope(tv.deviceId, P.newIdentity().deviceId, "msg", uid());
  await errorFor(receiver, sent, "peer_offline", "an envelope to nobody");
});

test("routing.relay-types", "5.2", "A relay.* type to another device is answered with not_allowed", async ({ duo }) => {
  const { tv, alice, receiver, sender } = await duo();
  for (const type of ["relay.peer", "relay.later"]) {
    const id = uid();
    await errorFor(sender, sender.sendEnvelope(alice.deviceId, tv.deviceId, type, id), "not_allowed", `${type} to a device`);
    await receiver.frames.none(onChannel(id.ch), "a relay envelope from a device", 200);
  }
});

test("routing.rule-order", "5.2", "The first rule that fits decides: from is checked before to and before presence", async ({ duo }) => {
  const { tv, alice, bob, sender, receiver } = await duo();
  await errorFor(sender, sender.sendEnvelope(bob.deviceId, "relay", "relay.token", uid()), "not_allowed", "relay.token in someone else's name");
  await errorFor(receiver, receiver.sendEnvelope(alice.deviceId, P.newIdentity().deviceId, "msg", uid()), "not_allowed", "a forged envelope to nobody");
  await errorFor(receiver, receiver.sendEnvelope(tv.deviceId, P.newIdentity().deviceId, "relay.peer", uid()), "not_allowed", "a relay.* envelope to nobody");
});

test("routing.to-relay-ignored", "5.2", "Envelopes to the relay that it does not know are ignored", async ({ duo }) => {
  const { alice, sender } = await duo();
  const ids = [sender.sendEnvelope(alice.deviceId, "relay", "relay.later", uid()), sender.sendEnvelope(alice.deviceId, "relay", "msg", uid())];
  await sender.frames.none(
    (g) => g.envelope.type === "relay.error" && ids.some((e) => e.seq === (P.decodeMap(g.envelope.body)["re"] as any)?.seq),
    "a relay.error",
    500,
  );
  equal(sender.closedWith, null, "the state of the socket");
});

test("routing.rooms-are-separate", "5.2", "A device in another room cannot be reached", async ({ target, duo }) => {
  const { alice } = await duo();
  const elsewhere = P.newIdentity();
  const socket = await target.receiver(elsewhere);
  const sent = socket.sendEnvelope(elsewhere.deviceId, alice.deviceId, "msg", uid());
  await errorFor(socket, sent, "peer_offline", "an envelope to a sender in another room");
});

const malformed: [string, string, (e: P.Envelope) => P.Bytes][] = [
  ["not-cbor", "A binary frame that is not CBOR", () => Uint8Array.of(0x1c)],
  ["missing-field", "An envelope without seq", (e) => P.encode({ ...e, seq: undefined } as never)],
  ["wrong-type", "An envelope whose body is text", (e) => P.encode({ ...e, body: "a0" } as never)],
  [
    "duplicate-key",
    "An envelope with a key that is there twice",
    (e) => {
      const raw = P.encode(e as never);
      return P.concat(Uint8Array.of(raw[0]! + 1), raw.subarray(1), P.encode("v"), P.encode(1));
    },
  ],
];
for (const [id, title, frame] of malformed)
  test(`routing.malformed-${id}`, "5.2", `${title} closes the socket with 4000`, async ({ target }) => {
    const tv = P.newIdentity();
    const socket = await target.receiver(tv);
    socket.send(frame(socket.envelope(tv.deviceId, P.newIdentity().deviceId, "msg", { ch: P.random(16) })));
    await socket.expectClose([4000], title.toLowerCase());
  });

test("routing.text-frame", "5.2", "A text frame that is not ping closes the socket with 4000", async ({ target }) => {
  const socket = await target.receiver(P.newIdentity());
  socket.send("PING");
  await socket.expectClose([4000], "the text frame PING");
});

// ---------------------------------------------------------------- several sockets, presence

test("presence.several-sockets", "5.2", "Every socket of a sender gets its envelopes, errors go to one, and presence is about the first and the last", async ({ target }) => {
  const [tv, alice] = [P.newIdentity(), P.newIdentity()];
  const receiver = await target.receiver(tv);
  const one = await target.sender(alice, tv);
  const peer = (online: boolean) => (g: Got) => {
    const b = g.envelope.type === "relay.peer" ? P.decodeMap(g.envelope.body) : {};
    return b["id"] === alice.deviceId && b["online"] === online;
  };
  await receiver.frames.next(peer(true), "relay.peer for the first socket", 1500);
  const two = await target.sender(alice, tv);
  const id = uid();
  receiver.sendEnvelope(tv.deviceId, alice.deviceId, "msg", id);
  await Promise.all([forwarded(one, id.ch, "the envelope on the first socket"), forwarded(two, id.ch, "the envelope on the second socket")]);
  const wrong = one.sendEnvelope(alice.deviceId, P.newIdentity().deviceId, "msg", uid());
  await errorFor(one, wrong, "not_allowed", "an envelope to a stranger");
  await two.frames.none((g) => g.envelope.type === "relay.error", "an error about the other socket", 200);
  await receiver.frames.none(peer(true), "a second relay.peer for the same sender", 200);
  await one.close();
  await receiver.frames.none(peer(false), "relay.peer offline while one socket is left", 600);
  await two.close();
  await receiver.frames.next(peer(false), "relay.peer offline after the last socket, at once", 1500);
});

test("presence.receiver-arrives", "5.2", "A sender may wait in an empty room, and is told when the receiver comes", async ({ target }) => {
  const [tv, alice] = [P.newIdentity(), P.newIdentity()];
  const sender = await target.sender(alice, tv);
  equal(sender.ready.online, false, "online in a room without a receiver");
  await errorFor(sender, sender.sendEnvelope(alice.deviceId, tv.deviceId, "msg", uid()), "peer_offline", "an envelope to an absent receiver");
  const receiver = await target.receiver(tv);
  equal(receiver.ready.peers, [alice.deviceId], "peers of the receiver");
  const { body } = await sender.receive("relay.peer", 2000);
  equal(body, { id: tv.deviceId, online: true }, "relay.peer");
  await receiver.frames.none(() => true, "anything that was sent before the receiver came", 400);
});

test("presence.receiver-leaves", "5.2", "Senders are told that the receiver is gone after 2 seconds and within 5", async ({ target }) => {
  const [tv, alice, bob] = [P.newIdentity(), P.newIdentity(), P.newIdentity()];
  const receiver = await target.receiver(tv);
  const sender = await target.sender(alice, tv);
  const told = sender.receive("relay.peer", 8000).then((r) => ({ ...r, at: performance.now() }));
  told.catch(() => {});
  await receiver.close();
  const left = receiver.closedAt;
  await sleep(300);
  await errorFor(sender, sender.sendEnvelope(alice.deviceId, tv.deviceId, "msg", uid()), "peer_offline", "an envelope during the wait");
  const late = await target.sender(bob, tv);
  if (performance.now() - left < 1800) equal(late.ready.online, true, "online for a sender that signs in during the wait");
  const { body, at } = await told;
  const after = (at - left) / 1000;
  equal(body, { id: tv.deviceId, online: false }, "relay.peer");
  check(after >= 1.9 && after <= 5.3, "relay.peer came at the wrong time", "2 to 5 s after the receiver left", `${after.toFixed(1)} s`);
  await late.receive("relay.peer", 3000);
}, { timeout: 25_000 });

test("presence.receiver-returns", "5.2", "Senders are not told about an absence of less than 2 seconds", async ({ target }) => {
  const [tv, alice] = [P.newIdentity(), P.newIdentity()];
  const receiver = await target.receiver(tv);
  const sender = await target.sender(alice, tv);
  await receiver.close();
  const again = await target.receiver(tv);
  equal(again.ready.peers, [alice.deviceId], "peers after coming back");
  await sender.frames.none((g) => g.envelope.type === "relay.peer", "relay.peer", 5500);
  const id = uid();
  sender.sendEnvelope(alice.deviceId, tv.deviceId, "msg", id);
  await forwarded(again, id.ch, "an envelope on the new socket");
}, { timeout: 25_000 });

test("presence.receiver-replaced", "5.2", "A second socket of a receiver replaces the first with 4001, and nobody is told", async ({ target }) => {
  const [tv, alice] = [P.newIdentity(), P.newIdentity()];
  const first = await target.receiver(tv);
  const sender = await target.sender(alice, tv);
  const second = await target.receiver(tv);
  await first.expectClose([4001], "a second sign-in of the same receiver");
  const id = uid();
  sender.sendEnvelope(alice.deviceId, tv.deviceId, "msg", id);
  await forwarded(second, id.ch, "an envelope on the new socket");
  await sender.frames.none((g) => g.envelope.type === "relay.peer", "relay.peer", 5500);
}, { timeout: 25_000 });

// ---------------------------------------------------------------- keepalive

test("keepalive.pong", "5.2", "The text frame ping is answered with the text frame pong", async ({ duo }) => {
  const { other } = await duo();
  other.texts.clear();
  other.send("ping");
  equal(await other.texts.next(() => true, "pong", 3000), "pong", "the answer to ping");
});

test(
  "keepalive.silent",
  "5.2",
  "A socket without ping is closed with 4002 after three intervals and before a fourth, envelopes or not",
  async ({ target }) => {
    const tv = P.newIdentity();
    const socket = await target.receiver(tv);
    socket.stopPinging();
    const from = performance.now();
    const every = socket.ready.ping * 1000;
    const busy = setInterval(() => socket.closedWith === null && socket.sendEnvelope(tv.deviceId, "relay", "relay.token", uid()), 5000);
    try {
      await socket.expectClose([4002], "three intervals without ping", every * 4 + 2000);
    } finally {
      clearInterval(busy);
    }
    const after = socket.closedAt - from;
    check(after >= every * 2.95 && after <= every * 4 + 1000, "the relay closed it at the wrong time", `after ${(every * 3) / 1000} to ${(every * 4) / 1000} s`, `after ${(after / 1000).toFixed(1)} s`);
  },
  { slow: true, timeout: 300_000 },
);

// ---------------------------------------------------------------- HTTP

test("http.info", "5.3", "/.well-known/contrail says what the relay is", async ({ target }) => {
  const a = await target.request("GET", "/.well-known/contrail");
  status(a, 200, null, "GET /.well-known/contrail");
  check(a.body.protocol.includes(1), "protocol does not list version 1", "a list with 1", a.body.protocol);
  // A relay can have several names, so this may be another one than the suite dialled.
  let named: string | null = null;
  try {
    named = P.hostValue(a.body.host);
  } catch {}
  check(named === a.body.host, "host is not a host value: no scheme, lower case, no default port", target.host, a.body.host);
  check(a.body.maxEnvelope >= 65_536, "maxEnvelope is too small", "65536", a.body.maxEnvelope);
  const length = a.body.codeLength;
  check(
    length === undefined || (Number.isInteger(length) && length >= 6 && length <= 16),
    "codeLength is not the length of a code",
    "a whole number from 6 to 16, or nothing",
    length,
  );
});

test("http.cors", "5.3", "Every answer from /v1 and /.well-known/contrail can be read by a page of another origin", async ({ target }) => {
  const calls: [string, string, Record<string, unknown>?][] = [
    ["GET", "/.well-known/contrail"],
    ["GET", "/v1/pair/code/22"],
    ["GET", "/v1/pair/code/01"],
    ["POST", "/v1/pair/code", { body: {} }],
    ["POST", "/v1/turn"],
    ["GET", "/v1/ws"],
    ["GET", "/v1/no-such-route"],
    ["DELETE", "/v1/turn"],
  ];
  for (const [method, path, o] of calls) {
    const a = await target.request(method, path, { ...o, unchecked: true });
    equal(a.headers.get("access-control-allow-origin"), "*", `Access-Control-Allow-Origin of ${method} ${path} (${a.status})`);
    check(
      /(^|[\s,])(retry-after|\*)([\s,]|$)/i.test(a.headers.get("access-control-expose-headers") ?? ""),
      `Access-Control-Expose-Headers is wrong for ${method} ${path} (${a.status})`,
      "Retry-After",
      a.headers.get("access-control-expose-headers"),
    );
  }
});

test("http.preflight", "5.3", "Preflights allow GET and POST with Authorization and Content-Type", async ({ target }) => {
  for (const [path, method] of [["/v1/pair/code", "POST"], ["/v1/turn", "POST"], ["/v1/pair/code/22", "GET"]] as const) {
    const a = await target.request("OPTIONS", path, {
      headers: { Origin: "https://elsewhere.example", "Access-Control-Request-Method": method, "Access-Control-Request-Headers": "authorization,content-type" },
    });
    check(a.status === 200 || a.status === 204, `the preflight of ${path} failed`, "200 or 204", a.status);
    const has = (header: string, value: string): void => {
      const list = (a.headers.get(header) ?? "").toLowerCase().split(",").map((s) => s.trim());
      check(list.includes(value), `${header} on ${path} does not allow ${value}`, value, list);
    };
    equal(a.headers.get("access-control-allow-origin"), "*", "Access-Control-Allow-Origin");
    has("access-control-allow-methods", "get");
    has("access-control-allow-methods", "post");
    has("access-control-allow-headers", "authorization");
    has("access-control-allow-headers", "content-type");
  }
});

test("http.unknown-route", "5.3", "A route that does not exist is 404 not_found", async ({ target }) => {
  status(await target.request("GET", "/v1/no-such-route"), 404, "not_found", "GET /v1/no-such-route");
});

test("http.ws-without-upgrade", "5.3", "/v1/ws checks room first (400), then the upgrade (426)", async ({ target }) => {
  status(await target.request("GET", "/v1/ws"), 400, "bad_request", "/v1/ws without room");
  for (const room of ["short", P.newIdentity().deviceId.toUpperCase(), `${P.newIdentity().deviceId}a`, "1".repeat(20)])
    status(await target.request("GET", `/v1/ws?room=${room}`), 400, "bad_request", `/v1/ws with room ${room}`);
  status(await target.request("GET", `/v1/ws?room=${P.newIdentity().deviceId}`), 426, "bad_request", "/v1/ws without an upgrade");
});

test("http.web", "5.3", "The web sender is served for any well-formed device ID", async ({ target }) => {
  const id = P.newIdentity().deviceId;
  if (!target.has("web")) {
    status(await target.request("GET", `/c/${id}`), 404, "not_found", "/c/ on a relay without the web sender");
    return;
  }
  status(await target.request("GET", `/c/${id}`), 200, null, "/c/ with an unknown device");
  for (const path of ["/send", "/"]) status(await target.request("GET", path), 200, null, path);
  status(await target.request("GET", `/c/${id.toUpperCase()}`), 400, "bad_request", "/c/ with a device ID in upper case");
  status(await target.request("GET", "/c/short"), 400, "bad_request", "/c/ with a malformed device ID");
});

test("http.app-links", "5.3", "The files that let installed apps open links are there or 404", async ({ target }) => {
  for (const path of ["/.well-known/apple-app-site-association", "/.well-known/assetlinks.json"]) {
    const a = await target.request("GET", path);
    oneOf(a.status, [200, 404], `the status of ${path}`);
  }
});

// ---------------------------------------------------------------- tokens and TURN

/** A relay without TURN may answer 404 there (section 5.3), but only to a token it accepts. */
async function tokenWorks(target: RelayTarget, token: string, what: string): Promise<void> {
  const a = await target.request("POST", "/v1/turn", { token });
  if (a.status !== 200 && (a.status !== 404 || target.has("turn"))) fail(`${what} does not work on POST /v1/turn`, "200", `${a.status} ${a.text.slice(0, 200)}`);
}

test("token.refresh", "5.4", "relay.token gives a fresh token, and the old one goes on working", async ({ target, duo }) => {
  const { alice, sender } = await duo();
  const seq = uid().seq;
  sender.sendEnvelope(alice.deviceId, "relay", "relay.token", { seq });
  const { body } = await sender.receive("relay.token", 3000);
  equal(typeof body["token"], "string", "the type of token");
  check(body["expires"] > sender.challenge.time && body["expires"] <= Date.now() + 3_700_000, "expires is not within an hour", "at most one hour from now", body["expires"]);
  for (const [which, token] of [["old", sender.ready.token], ["fresh", body["token"]]]) await tokenWorks(target, token, `the ${which} token`);
});

test("token.after-close", "5.4", "A token works after its socket has closed", async ({ target }) => {
  const id = P.newIdentity();
  const socket = await target.receiver(id);
  await socket.close();
  await tokenWorks(target, socket.ready.token, "the token of a closed socket");
});

test("token.refused", "5.3", "A missing, wrong or altered token is 401", async ({ target, duo }) => {
  const { receiver } = await duo();
  const good = receiver.ready.token;
  const altered = `${good.slice(0, -5)}${good.at(-5) === "A" ? "B" : "A"}${good.slice(-4)}`;
  for (const [what, token] of [["no token", undefined], ["a made-up token", "abc"], ["an altered token", altered]] as const) {
    status(await target.request("POST", "/v1/turn", { token }), 401, "unauthorized", `POST /v1/turn with ${what}`);
    if (target.has("pair-code"))
      status(await target.request("POST", "/v1/pair/code", { token, body: {} }), 401, "unauthorized", `POST /v1/pair/code with ${what}`);
  }
  status(await target.request("POST", "/v1/turn", { headers: { Authorization: `Basic ${good}` } }), 401, "unauthorized", "a token in the wrong scheme");
});

test("turn.credentials", "5.3", "Both roles get ICE servers that last at most an hour, with a TURN server only if the relay lists one", async ({ target, duo }) => {
  const { sender, receiver } = await duo();
  let relayed = 0;
  for (const s of [sender, receiver]) {
    const a = await target.request("POST", "/v1/turn", { token: s.ready.token });
    if (a.status === 404 && !target.has("turn")) skip("this relay has no TURN");
    status(a, 200, null, "POST /v1/turn");
    for (const server of a.body.iceServers)
      for (const url of server.urls) {
        check(/^(stun|stuns|turn|turns):/.test(url), "not the URL of an ICE server", "stun: or turn:", url);
        if (!/^turns?:/.test(url)) continue;
        relayed++;
        check(target.has("turn"), 'a TURN server from a relay that does not list "turn" in its features', "STUN servers alone, or none", server);
        check(server.username && server.credential, "a TURN server without credentials", "username and credential", server);
      }
  }
  // A limit on what TURN may cost is allowed, so this cannot be told from a relay that promises what it has not.
  if (target.has("turn") && relayed === 0) skip('the relay lists "turn" and gave no TURN server: either its limit is reached, or it should not list it');
});

// ---------------------------------------------------------------- typed codes

const registered = async (target: RelayTarget, token: string, body: Record<string, unknown> = {}): Promise<{ code: string; ttl: number }> => {
  const a = await target.request("POST", "/v1/pair/code", { token, body });
  status(a, 200, null, `POST /v1/pair/code with ${JSON.stringify(body)}`);
  return a.body;
};
const resolves = async (target: RelayTarget, code: string, id: string | null, what: string): Promise<void> => {
  const a = await target.request("GET", `/v1/pair/code/${code}`);
  if (id === null) status(a, 404, "not_found", what);
  else equal([a.status, a.body?.deviceId], [200, id], what);
};

test("code.register", "5.3", "A receiver gets a code, which resolves to it at once", async ({ target }) => {
  needs(target, "pair-code");
  const tv = P.newIdentity();
  const token = (await target.receiver(tv)).ready.token;
  const { code, ttl } = await registered(target, token);
  check(P.isPublicHalf(code), "not a public half", "2 or more characters of the code alphabet", code);
  equal(ttl, 600, "ttl");
  await resolves(target, code, tv.deviceId, "the new code");

  equal((await registered(target, token, { renew: code })).code, code, "the code after renewing it");
  const other = await registered(target, token, {});
  check(other.code !== code, "an empty body gave the same code again", "a new code", other.code);
  await resolves(target, other.code, tv.deviceId, "the new code");
  await resolves(target, code, null, "the old code, which stops at once");
  equal((await registered(target, token, { renew: code })).code, other.code, "the code after asking to renew one that was given up");
  await resolves(target, code, null, "the old code, after asking for it");
  const unknown = code === "22" ? "23" : "22";
  equal((await registered(target, token, { renew: unknown === other.code ? "24" : unknown })).code, other.code, "the code after asking to renew one it never had");
});

test("code.not-by-name", "5.3", "Nobody gets a code by asking for it by name", async ({ target }) => {
  needs(target, "pair-code");
  const [a, b, c] = [P.newIdentity(), P.newIdentity(), P.newIdentity()];
  const [first, second, third] = [await target.receiver(a), await target.receiver(b), await target.receiver(c)];
  const taken = (await registered(target, first.ready.token)).code;
  check((await registered(target, second.ready.token, { renew: taken })).code !== taken, "a receiver got a code that another one has", "a newly picked code", taken);
  await resolves(target, taken, a.deviceId, "the code of the first receiver");
  await registered(target, first.ready.token, {});
  check((await registered(target, second.ready.token, { renew: taken })).code !== taken, "a receiver got a code that rests", "not that code for 10 minutes", taken);
  // Free codes. A relay with few receivers does not pick codes this long by itself.
  let granted = 0;
  for (const wish of ["9XYW", "7TVW", "4QRT"]) if ((await registered(target, third.ready.token, { renew: wish })).code === wish) granted++;
  equal(granted, 0, "how many codes were given because they were asked for");
});

test("code.outlives-socket", "5.3", "A registration lasts when the receiver's socket closes", async ({ target }) => {
  needs(target, "pair-code");
  const tv = P.newIdentity();
  const socket = await target.receiver(tv);
  const { code } = await registered(target, socket.ready.token);
  await socket.close();
  await sleep(500);
  await resolves(target, code, tv.deviceId, "the code after the socket closed");
});

test("code.receivers-only", "5.3", "A sender's token cannot register a code", async ({ target, duo }) => {
  needs(target, "pair-code");
  const { sender } = await duo();
  status(await target.request("POST", "/v1/pair/code", { token: sender.ready.token, body: {} }), 403, "not_allowed", "POST /v1/pair/code by a sender");
});

test("code.malformed", "5.3", "Malformed bodies and codes are 400", async ({ target, duo }) => {
  needs(target, "pair-code");
  const { receiver } = await duo();
  const token = receiver.ready.token;
  for (const rawBody of ["{", "[]", '"K7"', '{"renew":7}', '{"renew":"k7"}', '{"renew":"K"}', '{"renew":"K0"}'])
    status(await target.request("POST", "/v1/pair/code", { token, rawBody }), 400, "bad_request", `POST /v1/pair/code with ${rawBody}`);
  for (const code of ["K", "k7", "K1", "KB", "K7-4", "23456789ACDEF"])
    status(await target.request("GET", `/v1/pair/code/${code}`), 400, "bad_request", `GET /v1/pair/code/${code}`);
});

test("code.unknown", "5.3", "A code that nobody has is 404", async ({ target }) => {
  needs(target, "pair-code");
  await resolves(target, "X7YWVTRQP2", null, "a code that nobody has");
});

test("code.restart", "5.3", "A registration survives a restart of the relay", async ({ target, restart }) => {
  needs(target, "pair-code");
  if (!restart) return skip("it needs --restart <command that restarts the relay>");
  const tv = P.newIdentity();
  const { code } = await registered(target, (await target.receiver(tv)).ready.token);
  const run = Bun.spawnSync(["sh", "-c", restart], { stdout: "ignore", stderr: "pipe" });
  equal(run.exitCode, 0, `the exit code of ${restart}`);
  for (let i = 0; ; i++) {
    try {
      if ((await target.request("GET", "/.well-known/contrail")).status === 200) break;
    } catch (e) {
      if (i > 60) throw e;
    }
    await sleep(500);
  }
  await resolves(target, code, tv.deviceId, "the code after the restart");
}, { alone: true, timeout: 60_000 });

// ---------------------------------------------------------------- limits

const limited = { limits: true, alone: true, timeout: 200_000 } as const;

test("limits.envelopes", "16", "A socket takes 200 envelopes at once and 50 a second, and not ten times that", async ({ target }) => {
  const [tv, alice] = [P.newIdentity(), P.newIdentity()];
  const receiver = await target.receiver(tv);
  const sender = await target.sender(alice, tv);
  const { ch } = uid();
  const send = (n: number): void => {
    for (let i = 0; i < n; i++) sender.sendEnvelope(alice.deviceId, tv.deviceId, "msg", { ch, seq: i });
  };
  send(200);
  for (let tick = 0; tick < 50; tick++) {
    await sleep(110);
    send(5);
  }
  for (let i = 0; i < 450; i++) await forwarded(receiver, ch, `envelope ${i} of 450 within the allowance`);
  equal(sender.closedWith, null, "the state of the socket within its allowance");
  send(3500);
  await sender.expectClose([4008], "3,500 envelopes at once, more than ten times the burst and a second's rate", 10_000);
}, limited);

test("limits.new-codes", "16", "A receiver gets 30 new codes in 10 minutes, and not 300", async ({ target }) => {
  needs(target, "pair-code");
  const token = (await target.receiver(P.newIdentity())).ready.token;
  await untilLimited(30, 300, "new code", () => target.request("POST", "/v1/pair/code", { token, body: {} }));
}, limited);

test("limits.turn", "16", "A device gets TURN credentials 10 times a minute, and not 100", async ({ target }) => {
  const token = (await target.receiver(P.newIdentity())).ready.token;
  await untilLimited(10, 100, "TURN request", () => target.request("POST", "/v1/turn", { token }));
}, limited);

test("limits.room-size", "16", "A room takes 64 sockets, 8 of them from one sender", async ({ target }, t) => {
  const tv = P.newIdentity();
  const receiver = await target.receiver(tv);
  const [alice, ...others] = Array.from({ length: 57 }, () => P.newIdentity());
  const sockets: RelaySocket[] = [];
  t.onEnd(() => Promise.all(sockets.map((s) => s.close())));
  for (let i = 0; i < 8; i++) sockets.push(await target.sender(alice!, tv));
  for (const id of others.slice(0, 55)) sockets.push(await target.sender(id, tv));
  await sleep(500);
  equal(sockets.filter((s) => s.closedWith !== null).length, 0, "how many of 63 senders' sockets were closed");
  const { ch } = uid();
  receiver.sendEnvelope(tv.deviceId, alice!.deviceId, "msg", { ch });
  await Promise.all(sockets.slice(0, 8).map((s, i) => forwarded(s, ch, `the envelope on socket ${i + 1} of 8`)));
}, { ...limited, slow: true });

test("limits.pake", "16", "An address may send 60 pake.a an hour, and not 600", async ({ target }) => {
  const [tv, alice] = [P.newIdentity(), P.newIdentity()];
  const receiver = await target.receiver(tv);
  const sender = await target.sender(alice, tv);
  for (let i = 1; i <= 601; i++) {
    const id = uid();
    const sent = sender.sendEnvelope(alice.deviceId, tv.deviceId, "pake.a", id);
    const first = await Promise.race([
      forwarded(receiver, id.ch, `pake.a ${i}`).then(() => "forwarded"),
      sender.frames.next((g) => g.envelope.type === "relay.error" && (P.decodeMap(g.envelope.body)["re"] as any)?.seq === sent.seq, "relay.error", 3500).then((g) => P.decodeMap(g.envelope.body)["code"]),
    ]);
    if (first !== "forwarded") {
      equal(first, "rate_limited", "the code of relay.error");
      check(i > 60, "the relay limited pake.a too early", "after 60 or more", `at ${i}`);
      const other = uid();
      sender.sendEnvelope(alice.deviceId, tv.deviceId, "hs.1", other);
      await forwarded(receiver, other.ch, "an hs.1, which has no limit of its own");
      return;
    }
    if (i % 100 === 0) await sleep(2000);
    else if (i > 150) await sleep(21);
  }
  fail("600 pake.a went through", "rate_limited by then", "none");
}, limited);

test("limits.pake-flood", "5.2", "Somebody who sends pake.a without a pause does not hold up the others", async ({ target }) => {
  const [tv, alice, mallory] = [P.newIdentity(), P.newIdentity(), P.newIdentity()];
  const receiver = await target.receiver(tv);
  const sender = await target.sender(alice, tv);
  const flood = await target.sender(mallory, tv);
  for (let i = 0; i < 200; i++) flood.sendEnvelope(mallory.deviceId, tv.deviceId, "pake.a", uid());
  await sleep(100);
  const { ch } = uid();
  sender.sendEnvelope(alice.deviceId, tv.deviceId, "msg", { ch });
  await forwarded(receiver, ch, "another sender's envelope, within a second", 1000);
}, limited);

test("limits.lookups", "16", "An address may look up 60 codes a minute, and not 600", async ({ target }) => {
  needs(target, "pair-code");
  await sleep(0);
  await untilLimited(60, 600, "code lookup", () => target.request("GET", "/v1/pair/code/X7YWVTRQP3", { ungated: true }), [404], 61_000);
}, { ...limited, slow: true });

test("limits.sockets", "16", "An address may open 60 sockets a minute, and not 600, and is told with 429 before the upgrade", async ({ target }) => {
  const room = P.newIdentity().deviceId;
  await sleep(61_000);
  const from = performance.now();
  // Ten at a time. One by one, a relay that is far away never sees 600 within a minute.
  for (let opened = 0; opened <= 600; ) {
    const sockets = await Promise.all(Array.from({ length: 10 }, () => target.tryOpen(room)));
    for (const socket of sockets) void socket?.close();
    opened += sockets.filter((socket) => socket !== null).length;
    if (!sockets.includes(null)) continue;
    check(opened >= 60, "the relay refused a socket too early", "60 sockets a minute", `refused after ${opened}`);
    // Several, because the relay may allow another one every few milliseconds.
    const probes = await Promise.all(Array.from({ length: 10 }, () => target.request("GET", `/v1/ws?room=${room}`)));
    const refused = probes.filter((probe) => probe.status !== 426);
    check(refused.length > 0, "no answer over the limit is 429", "429 for one of 10 at least", probes.map((probe) => probe.status));
    for (const probe of refused) {
      status(probe, 429, "rate_limited", "/v1/ws over the limit");
      check(Number(probe.headers.get("retry-after")) >= 1, "Retry-After is not a number of seconds", "1 or more", probe.headers.get("retry-after"));
    }
    return;
  }
  if (performance.now() - from > 60_000) skip("opening 600 sockets took more than a minute from here");
  fail("600 sockets were opened within a minute", "a refusal by then", "none");
}, { ...limited, slow: true });

async function untilLimited(allowed: number, most: number, what: string, call: () => Promise<Answer>, fine: number[] = [200], quietFirst = 0): Promise<void> {
  if (quietFirst > 0) await sleep(quietFirst);
  for (let i = 1; i <= most + 1; i++) {
    const a = await call();
    if (fine.includes(a.status)) continue;
    status(a, 429, "rate_limited", `${what} number ${i}`);
    check(i > allowed, `the relay limited a ${what} too early`, `after ${allowed} or more`, `at number ${i}`);
    return;
  }
  fail(`${most} ${what}s went through`, "429 by then", "none");
}

export const relayTests: readonly Test<RelayEnv>[] = T;
