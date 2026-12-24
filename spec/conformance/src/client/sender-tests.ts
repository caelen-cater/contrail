import { check, equal, fail, oneOf, skip, sleep } from "../harness/check.ts";
import type { Test, TestContext } from "../harness/runner.ts";
import * as P from "../protocol/index.ts";
import { type Body, type Channel, identityPayload, unwrap } from "./channel.ts";
import type { ClientEnv } from "./rig.ts";
import { type SenderOptions, SenderRig } from "./sender-rig.ts";

const T: Test<ClientEnv>[] = [];

function test(
  id: string,
  section: string,
  title: string,
  options: SenderOptions,
  run: (rig: SenderRig, t: TestContext) => Promise<void>,
  more: Partial<Test<ClientEnv>> = {},
): void {
  T.push({
    id: `sender.${id}`,
    section,
    title,
    ...more,
    run: async (env, t) => {
      if (!env.roles.includes("sender")) skip("the driver has no sender");
      await run(await SenderRig.start(env, t, options), t);
    },
  });
}

const failed = async (rig: SenderRig, reasons: string | string[], timeout?: number): Promise<void> => {
  const { reason } = await rig.event("failed", () => true, timeout);
  oneOf(reason, [reasons].flat(), "the reason of the event failed");
};

const LOAD = { url: "https://media.example/film.mp4", mime: "video/mp4" };

// ---------------------------------------------------------------- relay

test("relay.sign-in", "5.2", "Signs in to the receiver's room as a sender, for the host it dialled and not the one in relay.challenge", {
  before: (rig) => (rig.relay.behaviour.challengeHost = "another-relay.example"),
}, async (rig) => {
  const socket = await rig.relay.sockets.next(() => true, "the sender's sign-in");
  equal(socket.role, "sender", "role");
  equal(socket.room, rig.tv.deviceId, "the room");
  equal(socket.id, rig.identity.deviceId, "the device ID");
});

test("relay.refused", "5.2", "4003 is final: the app is told, and there is no second try", {
  before: (rig) => (rig.relay.behaviour.onAuth = (s) => (s.close(4003), true)),
}, async (rig) => {
  await rig.relay.auths.next(() => true, "the sign-in");
  await failed(rig, "relay", 8000);
  await rig.relay.auths.none(() => true, "another sign-in after 4003", 3500);
}, { timeout: 30_000 });

test("relay.keepalive", "5.2", "Sends ping at least as often as relay.ready says", { before: (rig) => (rig.relay.behaviour.ping = 2) }, async (rig) => {
  await rig.connected();
  const socket = rig.relay.current!;
  await sleep(4600);
  const times = [socket.openedAt, ...socket.pings, performance.now()];
  const longest = Math.max(...times.slice(1).map((t, i) => t - times[i]!));
  check(socket.pings.length >= 2 && longest <= 2400, "ping came too seldom", "a ping at least every 2 s", `${socket.pings.length} pings, ${(longest / 1000).toFixed(1)} s apart at most`);
});

test("relay.no-pong", "5.2", "Without a pong for 10 seconds it reconnects", { before: (rig) => (rig.relay.behaviour.ping = 2) }, async (rig) => {
  await rig.connected();
  rig.relay.sockets.clear();
  rig.relay.behaviour.pong = false;
  await rig.relay.sockets.next(() => true, "another socket", 20_000);
}, { timeout: 40_000 });

test("relay.waits-for-receiver", "5.2", "With the receiver away it waits, and starts when the receiver comes", { online: false }, async (rig) => {
  await rig.event("presence", (e) => e["online"] === false);
  const before = rig.relay.onArrival!;
  rig.relay.onArrival = ({ envelope: e, socket }) => {
    socket.relay("relay.error", { code: "peer_offline", message: "x", re: { to: e.to, seq: e.seq, ch: e.ch } });
    return true;
  };
  await rig.noEvent("failed", 700);
  rig.relay.onArrival = before;
  rig.relay.current!.relay("relay.peer", { id: rig.tv.deviceId, online: true });
  await rig.greet(await rig.acceptLink());
  await rig.event("paired");
});

test("relay.presence", "5.2", "Shows presence from relay.peer", {}, async (rig) => {
  await rig.connected();
  rig.relay.current!.relay("relay.peer", { id: rig.tv.deviceId, online: false });
  await rig.event("presence", (e) => e["online"] === false);
  rig.relay.current!.relay("relay.peer", { id: rig.tv.deviceId, online: true });
  await rig.event("presence", (e) => e["online"] === true);
});

test("relay.peer-offline", "5.2", "A relay.error with peer_offline does not change what it says about presence", {}, async (rig) => {
  const { envelope } = await rig.envelope("hs.1");
  await rig.noEvent("presence", 200, (e) => e["online"] === false);
  rig.relay.current!.relay("relay.error", { code: "peer_offline", message: "x", re: { to: envelope.to, seq: envelope.seq, ch: envelope.ch } });
  await rig.noEvent("presence", 700, (e) => e["online"] === false);
});

// ---------------------------------------------------------------- pairing

test("pair.link", "8.2", "Pairs through a link: handshake, hello, caps, and something to store", {}, async (rig) => {
  const channel = await rig.acceptLink();
  const hello = await rig.hello(channel);
  equal(hello.body["name"], "Ada's phone", "name in hello");
  check(hello.body["proto"].includes(1), "proto does not list version 1", "a list with 1", hello.body["proto"]);
  await rig.noEvent("paired", 200);
  rig.accept(channel);
  await channel.next("caps", "the sender's caps");
  await rig.event("pair.state", (e) => e["body"]?.state === "accepted");
  check((await rig.event("paired"))["pairing"] !== undefined, "the event paired has no pairing", "whatever the client stores");
  await rig.event("caps");
  await rig.event("status", (e) => e["body"].state === "idle");
});

test("pair.code", "8.3", "Pairs by typed code: lookup of the public half, CPace, handshake", { target: "code" }, async (rig) => {
  const { path } = await rig.relay.calls.next((c) => c.method === "GET" && c.path.startsWith("/v1/pair/code/"), "the lookup of the code");
  equal(path, `/v1/pair/code/${rig.code.public}`, "the path of the lookup");
  await rig.greet(await rig.acceptCode());
  await rig.event("paired");
  equal(rig.count("hs.1"), 1, "how many hs.1 were sent");
});

test("pair.code-stays-secret", "8.3", "The secret half never leaves the device", { target: "code" }, async (rig) => {
  await rig.greet(await rig.acceptCode());
  await rig.event("paired");
  const needles = [rig.code.secret, `${rig.code.public}${rig.code.secret}`, rig.code.secret.toLowerCase()].map(P.utf8);
  for (const seen of rig.relay.seen)
    for (const n of needles)
      if (Buffer.from(seen).indexOf(Buffer.from(n)) >= 0) fail("the secret half was sent where the relay can read it", "never", new TextDecoder().decode(seen).slice(0, 200));
});

test("pair.waits-for-approval", "8.4", "While someone decides, it waits, and passes the number on", {}, async (rig) => {
  const channel = await rig.acceptLink();
  await rig.hello(channel);
  channel.send("pair.state", { state: "pending" });
  await rig.event("pair.state", (e) => e["body"].state === "pending" && e["body"].method === undefined);
  channel.send("pair.state", { state: "pending", method: "number", timeout: 60 });
  await rig.event("pair.state", (e) => e["body"].method === "number");
  const first = await rig.exchange(channel, "pair.answer", { number: "07" }, { type: "error", body: { code: "wrong_number", message: "Wrong" } });
  equal(first.got.body, { number: "07" }, "the body of pair.answer");
  equal([first.answer["type"], first.answer["body"].code], ["error", "wrong_number"], "what the app is told");
  equal((await rig.exchange(channel, "pair.answer", { number: "42" }, { type: "ok" })).answer["type"], "ok", "what the app is told");
  rig.accept(channel);
  await rig.event("paired");
});

test("pair.denied", "8.4", "A refusal is final and stores nothing", {}, async (rig) => {
  const channel = await rig.acceptLink();
  await rig.hello(channel);
  channel.send("pair.state", { state: "denied", reason: "declined" });
  await failed(rig, "denied");
  equal(rig.events("paired").length, 0, "how many paired events came");
  await rig.relay.arrivals.none((a) => a.envelope.type === "hs.1", "another hs.1", 1500);
});

test("pair.guest", "8.4", "Accepted once: a guest can use its keys again during the grant", {}, async (rig) => {
  const channel = await rig.acceptLink();
  await rig.greet(channel, false);
  await rig.event("pair.state", (e) => e["body"].state === "accepted" && e["body"].remember === false);
  equal((await rig.exchange(channel, "status.get", {}, { type: "status", body: rig.status() })).answer["type"], "status", "the answer to status.get");
  dropWithChannel(rig, channel);
  await rig.greet(await rig.acceptIk(15_000), false);
}, { timeout: 40_000 });

/** The relay socket drops, and the receiver forgets the channel meanwhile. */
function dropWithChannel(rig: SenderRig, channel: Channel): void {
  rig.dropChannel(channel);
  rig.relay.onArrival = wrap(rig, (a) => {
    if (a.envelope.type !== "msg" || !P.equal(a.envelope.ch!, channel.ch)) return false;
    rig.bye(channel.ch, "unknown_channel");
    return true;
  });
  rig.relay.current!.close(1001);
}
const wrap = (rig: SenderRig, first: (a: Parameters<NonNullable<typeof rig.relay.onArrival>>[0]) => boolean) => {
  const before = rig.relay.onArrival!;
  return (a: Parameters<typeof before>[0]): boolean => first(a) || before(a);
};

test("pair.wrong-link", "8.2", "A link that has changed fails with bad_code", {}, async (rig) => {
  const { envelope } = await rig.envelope("hs.1");
  rig.bye(envelope.ch!, "bad_code");
  await failed(rig, "bad_code");
});

test("pair.wrong-code", "8.3", "A wrong code fails with bad_code, and one typing is one hs.1", { target: "code" }, async (rig) => {
  const { ch } = await rig.pake(P.randomCode(4));
  await rig.envelope("hs.1");
  rig.bye(ch, "bad_code");
  await failed(rig, "bad_code");
  await rig.relay.arrivals.none((a) => /^(pake|hs)/.test(a.envelope.type), "another try with the same code", 3000);
});

test("pair.code-then-silence", "8.3", "No answer to hs.1 is an error and no reason to try again by itself", { target: "code" }, async (rig) => {
  await rig.pake();
  await rig.envelope("hs.1");
  await failed(rig, ["timeout", "bad_code"], 14_000);
  await rig.relay.arrivals.none((a) => /^(pake|hs)/.test(a.envelope.type), "another try with the same code", 2000);
}, { timeout: 30_000 });

test("pair.code-then-drop", "8.3", "A socket that closes after hs.1 is an error too, and no reason to try again by itself", { target: "code" }, async (rig) => {
  await rig.pake();
  await rig.envelope("hs.1");
  rig.relay.current!.close(1001);
  const again = rig.relay.arrivals.none((a) => /^(pake|hs)/.test(a.envelope.type), "another try with the same code", 14_000);
  await Promise.all([again, rig.event("failed", () => true, 14_000)]);
}, { timeout: 30_000 });

test("pair.second-pake-b", "8.3", "It uses the first pake.b and ignores any other", { target: "code" }, async (rig) => {
  const { ch, psk } = await rig.pake();
  for (let i = 0; i < 3; i++) rig.send("pake.b", ch, { y: P.cpaceShare({ prs: P.utf8(P.randomCode(4)), sid: ch, ci: new Uint8Array(0), scalar: P.sampleScalar() }) });
  const a = await rig.first("code", psk);
  await sleep(500);
  equal(rig.count("hs.1"), 1, "how many hs.1 came for one typed code");
  rig.answerHandshake(a);
  await rig.greet(await rig.third(a));
});

test("pair.bad-share", "8.3", "A share that CPace rejects ends it before hs.1", { target: "code" }, async (rig) => {
  const a = await rig.envelope("pake.a");
  rig.send("pake.b", a.envelope.ch!, { y: new Uint8Array(32) });
  await rig.relay.arrivals.none((x) => x.envelope.type === "hs.1", "an hs.1 after the identity as share", 1000);
  await rig.event("failed", () => true, 14_000);
}, { timeout: 30_000 });

test("pair.rate-limited", "8.3", "rate_limited reaches the app", { target: "code" }, async (rig) => {
  const a = await rig.envelope("pake.a");
  rig.bye(a.envelope.ch!, "rate_limited", { retryAfter: 600 });
  await failed(rig, "rate_limited");
});

test("pair.limited-by-relay", "5.2", "A relay that refuses pake.a with rate_limited ends it, and the app is told", { target: "code" }, async (rig) => {
  const { envelope } = await rig.envelope("pake.a");
  rig.relay.current!.relay("relay.error", { code: "rate_limited", message: "x", re: { to: envelope.to, seq: envelope.seq, ch: envelope.ch } });
  await failed(rig, ["rate_limited", "relay"], 12_000);
});

test("pair.unknown-code", "8.3", "A code that the relay does not know fails without a socket to anyone", {
  target: "code",
  before: (rig) => rig.relay.behaviour.codes.clear(),
}, async (rig) => {
  await rig.event("failed");
  equal(rig.count("pake.a"), 0, "how many pake.a were sent");
});

const badIdentity: [string, string, (tv: P.Identity) => P.Bytes][] = [
  ["bad-proof", "a proof that does not verify", (tv) => identityPayload(tv, { proof: P.random(64) })],
  ["other-receiver", "another device's identity", () => identityPayload(P.newIdentity())],
  [
    "key-is-not-device",
    "a valid proof by a key that is not the device ID in the link",
    (tv) => {
      const other = P.newIdentity();
      return identityPayload({ ...tv, idk: other.idk, proof: P.sign(other.idSeed, P.proofInput(tv.xpk)) });
    },
  ],
  ["no-identity", "an empty payload", () => new Uint8Array(0)],
];
for (const [id, what, payload] of badIdentity)
  test(`pair.${id}`, "9.2", `A receiver with ${what} is not trusted`, {}, async (rig) => {
    const a = await rig.first("qr", P.psk("qr", rig.secret));
    rig.answerHandshake(a, payload(rig.tv));
    await failed(rig, "identity");
    equal(rig.events("paired").length, 0, "how many paired events came");
    equal(rig.count("msg"), 0, "how many messages the sender sent");
  });

test("pair.low-order-ephemeral", "3", "An hs.2 whose X25519 result is all zeros is refused", {}, async (rig) => {
  const a = await rig.first("qr", P.psk("qr", rig.secret));
  rig.send("hs.2", a.ch, { n: P.concat(new Uint8Array(32), P.random(48), P.random(130)) });
  await rig.relay.arrivals.none((x) => x.envelope.type === "hs.3" || x.envelope.type === "msg", "an answer to it", 1000);
});

test("pair.spliced", "9.1", "An hs.2 for another channel is ignored, and one moved to this channel is not accepted", {}, async (rig) => {
  const a = await rig.first("qr", P.psk("qr", rig.secret));
  rig.send("hs.2", P.random(16), { n: P.random(180) });
  await rig.relay.arrivals.none((x) => x.envelope.type === "hs.3", "an hs.3 on another channel", 300);
  await rig.noEvent("failed", 100);
  rig.answerHandshake(a);
  await rig.greet(await rig.third(a));
});

// ---------------------------------------------------------------- coming back

test("resume.pairing", "8.4", "A stored pairing connects with ik and no code", {}, async (rig) => {
  const { pairing } = await rig.connected();
  await rig.stopSender();
  rig.relay.arrivals.clear();
  await rig.begin({ pairing });
  const channel = await rig.acceptIk();
  await rig.greet(channel);
  await rig.event("status");
});

test("resume.unpaired", "9.6", "unpaired reaches the app, but a bye envelope deletes no pairing", {}, async (rig) => {
  const { pairing } = await rig.connected();
  await rig.stopSender();
  rig.relay.arrivals.clear();
  await rig.begin({ pairing });
  const { envelope } = await rig.envelope("hs.1");
  rig.bye(envelope.ch!, "unpaired");
  await failed(rig, "unpaired");
  await rig.noEvent("forgotten", 300);
});

test("resume.other-receiver", "9.2", "Someone without the receiver's static key cannot answer a paired sender", {}, async (rig) => {
  const { pairing } = await rig.connected();
  await rig.stopSender();
  rig.relay.arrivals.clear();
  await rig.begin({ pairing });
  const { envelope } = await rig.envelope("hs.1");
  const before = rig.count("msg");
  rig.send("hs.2", envelope.ch!, { n: P.concat(P.publicStatic(P.random(32)), P.random(16)) });
  await sleep(700);
  equal(rig.count("msg"), before, "how many messages the sender sent on that channel");
});

test("resume.same-channel", "9.5", "After its socket drops it says hello again on the same channel", {}, async (rig) => {
  const { channel } = await rig.connected();
  rig.relay.current!.close(1001);
  const hello = await channel.next("hello", "hello on the same channel", 10_000);
  channel.send("hello", { name: "Kitchen TV", kind: "tv", app: "x/1", proto: [1] }, { re: hello.id });
  channel.send("pair.state", { state: "accepted", remember: true });
  channel.send("status", rig.playing("t0000000001"));
  await rig.event("status", (e) => e["body"].state === "playing");
  equal(rig.count("hs.1"), 1, "how many handshakes there were");
}, { timeout: 30_000 });

test("resume.receiver-returns", "9.5", "When relay.peer says the receiver is back, it says hello again", {}, async (rig) => {
  const { channel } = await rig.connected();
  rig.relay.current!.relay("relay.peer", { id: rig.tv.deviceId, online: false });
  await sleep(200);
  rig.relay.current!.relay("relay.peer", { id: rig.tv.deviceId, online: true });
  await rig.hello(channel);
});

test("resume.gap", "9.5", "A gap in seq means that something was lost: it says hello again", {}, async (rig) => {
  const { channel } = await rig.connected();
  channel.frame("status", rig.status());
  channel.send("status", rig.playing("t0000000001"));
  await rig.hello(channel);
  await rig.event("status", (e) => e["body"].state === "playing");
});

test("resume.lost-channel", "9.5", "unknown_channel after a drop leads to a new channel with ik", {}, async (rig) => {
  const { channel } = await rig.connected();
  dropWithChannel(rig, channel);
  await rig.greet(await rig.acceptIk(10_000));
}, { timeout: 30_000 });

test("resume.silent-channel", "9.5", "No answer to hello within 5 seconds leads to a new channel with ik", {}, async (rig) => {
  const { channel } = await rig.connected();
  rig.relay.current!.close(1001);
  await channel.next("hello", "hello on the old channel", 10_000);
  const from = performance.now();
  const next = await rig.acceptIk(9000);
  const after = (performance.now() - from) / 1000;
  check(after > 4, "it gave the old channel up too early", "5 s", `${after.toFixed(1)} s`);
  await rig.greet(next);
}, { timeout: 40_000 });

test("resume.before-approval", "9.5", "It has the receiver's keys after the first handshake, so it can come back with ik before it saw accepted", {}, async (rig) => {
  const channel = await rig.acceptLink();
  await rig.hello(channel);
  channel.send("pair.state", { state: "pending", method: "screen", timeout: 60 });
  await rig.event("pair.state");
  dropWithChannel(rig, channel);
  await rig.greet(await rig.acceptIk(10_000));
  await rig.event("paired");
}, { timeout: 30_000 });

test("resume.back-off", "5.2", "Comes back after drops with growing pauses, and not at once", {}, async (rig) => {
  await rig.connected();
  rig.relay.auths.clear();
  rig.relay.behaviour.onAuth = (s) => (s.close(1001), true);
  let last = performance.now();
  rig.relay.current!.close(1001);
  const gaps: number[] = [];
  for (let i = 0; i < 4; i++) {
    await rig.relay.auths.next(() => true, `sign-in ${i + 1} after the socket dropped`, 15_000);
    gaps.push(Math.round(performance.now() - last));
    last = performance.now();
  }
  check(gaps[0]! >= 200 && gaps[0]! <= 2000, "the first pause is wrong", "about 500 ms, with 50% jitter", `${gaps[0]} ms`);
  check(gaps[3]! > gaps[0]! && gaps[1]! + gaps[2]! + gaps[3]! >= 2500, "the pauses do not grow", "500, 1000, 2000, 4000 ms with 50% jitter", gaps);
}, { timeout: 40_000 });

// ---------------------------------------------------------------- channels

const seesState = (rig: SenderRig, state: string) => rig.event("status", (e) => e["body"].state === state);

test("channel.replayed", "9.4", "A message that comes twice counts once", {}, async (rig) => {
  const { channel } = await rig.connected();
  const frame = channel.frame("session.close", { sid: "t0000000001", reason: "stopped" });
  channel.transmit(frame);
  await rig.event("session.close");
  channel.transmit(frame);
  await rig.noEvent("session.close", 500);
});

test("channel.altered", "9.4", "A message that does not decrypt is dropped and changes nothing, however high its seq", {}, async (rig) => {
  const { channel } = await rig.connected();
  const good = channel.frame("status", rig.playing("t0000000001"));
  const e = P.decodeEnvelope(good);
  channel.transmit(P.encode({ ...e, body: e.body.map((b, i) => (i === 5 ? b ^ 4 : b)) } as never));
  channel.transmit(P.encode({ ...e, seq: 5000 } as never));
  await rig.noEvent("status", 300);
  channel.transmit(good);
  await seesState(rig, "playing");
});

test("channel.late", "9.4", "A message from before the last one is dropped", {}, async (rig) => {
  const { channel } = await rig.connected();
  const late = channel.frame("session.close", { sid: "t0000000001", reason: "stopped" });
  channel.send("status", rig.playing("t0000000002"));
  await seesState(rig, "playing");
  channel.transmit(late);
  await rig.noEvent("session.close", 500);
});

test("channel.addresses", "4", "Envelopes to someone else, from someone else or for another channel are ignored", {}, async (rig) => {
  const { channel } = await rig.connected();
  const good = channel.frame("status", rig.playing("t0000000001"));
  const e = P.decodeEnvelope(good);
  for (const over of [{ to: P.newIdentity().deviceId }, { from: P.newIdentity().deviceId }, { ch: P.random(16) }]) channel.transmit(P.encode({ ...e, ...over } as never));
  await rig.noEvent("status", 400);
  channel.transmit(good);
  await seesState(rig, "playing");
});

test("channel.bye-envelope", "9.6", "A bye envelope is only a hint: the sender asks once, and keeps the channel if there is an answer", {}, async (rig) => {
  const { channel } = await rig.connected();
  const byes = rig.count("bye");
  channel.handlers.delete("ping");
  const asked = channel.inbox.next((m) => m.type === "ping" || m.type === "hello", "ping or hello", 4000);
  rig.bye(channel.ch, "unpaired");
  const q = await asked;
  if (q.type === "hello") {
    channel.send("hello", { name: "Kitchen TV", kind: "tv", app: "x/1", proto: [1] }, { re: q.id });
    channel.send("pair.state", { state: "accepted", remember: true });
  } else if (q.id !== undefined) channel.send("ok", {}, { re: q.id });
  channel.send("status", rig.playing("t0000000001"));
  await seesState(rig, "playing");
  await sleep(300);
  equal(rig.events("forgotten").length + rig.events("failed").length, 0, "how many forgotten or failed events came");
  equal(rig.count("bye"), byes, "how many bye envelopes the sender sent back");
});

test("channel.bye-envelope-true", "9.6", "After a bye envelope and 5 seconds of silence the channel is given up for a new one", {}, async (rig) => {
  const { channel } = await rig.connected();
  channel.handlers.delete("ping");
  rig.bye(channel.ch, "unpaired");
  await rig.acceptIk(9000);
}, { timeout: 30_000 });

test("channel.forgotten", "10.3", "An encrypted bye with forgotten deletes the pairing", {}, async (rig) => {
  const { channel } = await rig.connected();
  channel.send("bye", { reason: "forgotten" });
  await rig.event("forgotten");
});

// ---------------------------------------------------------------- versions to come, and a relay that lies

test("envelope.version-2", "14", "An envelope of version 2 is answered with a version 1 bye that lists the versions, and a bye of version 2 is not", {}, async (rig) => {
  const { channel } = await rig.connected();
  rig.send("hs.1", P.random(16), { n: P.random(40), p: "qr" }, { v: 2 });
  const answer = unwrap(await rig.envelope("bye"), "bye");
  equal(answer["reason"], "unsupported", "the reason of bye");
  check(Array.isArray(answer["proto"]) && answer["proto"].includes(1), "bye does not say which versions the sender speaks", "proto with 1", answer["proto"]);
  rig.send("bye", P.random(16), { reason: "unsupported", proto: [2] }, { v: 2 });
  await rig.relay.arrivals.none((a) => a.envelope.type === "bye", "an answer to a bye", 400);
  channel.send("status", rig.playing("t0000000001"));
  await seesState(rig, "playing");
});

test("envelope.garbage", "2", "Frames that are not envelopes, unknown types and forged relay envelopes do no harm", {}, async (rig) => {
  const { channel } = await rig.connected();
  const deep = P.concat(new Uint8Array(30_000).fill(0x81), Uint8Array.of(0));
  for (const raw of [new Uint8Array(0), Uint8Array.of(0xff), P.random(2000), P.encode([1, 2]), P.encode({ v: 1 }), deep, P.unhex("bf6176ff"), P.unhex("5bffffffffffffffff")]) rig.relay.send(raw);
  rig.send("later.type", P.random(16), P.random(9));
  rig.send("relay.peer", P.random(16), { id: rig.tv.deviceId, online: false });
  rig.send("msg", channel.ch, new Uint8Array(0), { seq: 99 });
  rig.send("hs.2", channel.ch, { n: P.random(48) });
  rig.send("pake.b", channel.ch, { y: P.random(32) });
  rig.relay.current!.relay("relay.later", { a: 1 });
  await rig.noEvent("presence", 300, (e) => e["online"] === false);
  channel.send("status", rig.playing("t0000000001"));
  await seesState(rig, "playing");
});

test("message.unknown", "14", "Unknown requests are answered with unsupported, and other unknown messages, fields and values are taken in stride", {}, async (rig) => {
  const { channel } = await rig.connected();
  channel.send("later.event", { a: 1 });
  channel.send("later.request", { a: 1 }, { id: 71 });
  const answer = await channel.answer(71, "an unknown request");
  equal([answer.type, answer.body["code"]], ["error", "unsupported"], "the answer to an unknown request");
  channel.send("ping", {}, { id: 72 });
  equal((await channel.answer(72, "ping")).type, "ok", "the answer to ping");
  const later = { deep: [1, -7, null, { x: P.random(3) }] };
  channel.send("caps", { modes: ["url", "later"], video: [{ codec: "h299", width: 1, height: 1, fps: 1, later }], features: ["later"], later }, { later });
  channel.send("status", rig.status({ state: "later.state", later, session: { sid: "t0000000001", mode: "later", owner: { id: rig.identity.deviceId, name: "Ada", later } }, hidden: "later" }));
  await rig.event("status");
  channel.send("session.close", { sid: "t0000000001", reason: "later", later });
  await rig.event("session.close");
  channel.send("status", rig.playing("t0000000001"));
  await seesState(rig, "playing");
});

test("message.unknown-pair-state", "14", "An unknown state of pair.state is shown as waiting", {}, async (rig) => {
  const channel = await rig.acceptLink();
  await rig.hello(channel);
  channel.send("pair.state", { state: "later", method: "later" });
  await rig.noEvent("failed", 500);
  equal(rig.events("paired").length, 0, "how many paired events came");
  rig.accept(channel);
  await rig.event("paired");
});

test("message.older-rev", "10.5", "A status with a lower rev than the last one is ignored", {}, async (rig) => {
  const { channel } = await rig.connected();
  channel.send("status", { ...rig.playing("t0000000001"), rev: 50 });
  await seesState(rig, "playing");
  channel.send("status", { ...rig.status(), rev: 49 });
  await rig.noEvent("status", 400);
  channel.send("status", { ...rig.status(), rev: 51 });
  await seesState(rig, "idle");
});

// ---------------------------------------------------------------- requests

test("request.answers", "10.1", "Every answer finds its request, whatever the order", {}, async (rig) => {
  const { channel } = await rig.connected();
  const sid = "t0000000001";
  const open = rig.do("sender.send", { type: "session.open", body: { sid, mode: "url" } });
  const load = rig.do("sender.send", { type: "media.load", body: { sid, ...LOAD } });
  const [o, l] = [await channel.next("session.open"), await channel.next("media.load")];
  check(o.id !== l.id && l.id! > o.id!, "ids do not count up", "a higher id for the second request", [o.id, l.id]);
  equal(l.body, { sid, ...LOAD }, "the body of media.load");
  channel.send("error", { code: "no_session", message: "x" }, { re: l.id });
  channel.send("ok", {}, { re: o.id });
  equal((await open)["answer"].type, "ok", "the answer to session.open");
  equal((await load)["answer"].body.code, "no_session", "the answer to media.load");
});

test("request.busy", "11", "busy comes with the owner's name", {}, async (rig) => {
  const { channel } = await rig.connected();
  const { answer } = await rig.exchange(channel, "session.open", { sid: "t0000000001", mode: "url" }, { type: "error", body: { code: "busy", message: "x", owner: "Bo" } });
  equal(answer, { type: "error", body: { code: "busy", owner: "Bo" } }, "what the app is told");
});

test("request.no-answer", "10.1", "A request without an answer fails after 10 seconds", {}, async (rig) => {
  const { channel } = await rig.connected();
  const from = performance.now();
  const asked = rig.driver.call("sender.send", { handle: rig.handle, type: "stop", body: {} }, 20_000).then(
    (a) => a,
    (e: Error) => e,
  );
  const m = await channel.next("stop");
  const outcome = await asked;
  if (!(outcome instanceof Error)) fail("a request that got no answer did not fail", "an error", JSON.stringify(outcome));
  const after = (performance.now() - from) / 1000;
  check(after > 8.5 && after < 13, "it gave up at the wrong time", "10 s", `${after.toFixed(1)} s`);
  equal(channel.inbox.count((x) => x.type === "stop"), 1, "how many times the request was sent");
  void m;
}, { timeout: 40_000 });

const forgets = (id: string, title: string, reply: { type: string; body?: Body }): void =>
  test(id, "10.3", title, {}, async (rig) => {
    const { channel } = await rig.connected();
    await rig.exchange(channel, "pair.forget", {}, reply);
    await rig.event("forgotten");
  });
forgets("request.forget", "pair.forget deletes the pairing on the sender's own side too", { type: "ok" });
forgets("request.forget-refused", "pair.forget deletes the sender's own side even when the receiver answers with an error", {
  type: "error",
  body: { code: "internal", message: "x" },
});

test("request.session-closed", "11", "The app is told when the receiver ends its session", {}, async (rig) => {
  const { channel } = await rig.connected();
  channel.send("session.close", { sid: "t0000000001", reason: "replaced" });
  equal((await rig.event("session.close"))["body"], { sid: "t0000000001", reason: "replaced" }, "the body of the event");
});

test("request.file", "13", "media.load with a file reaches the receiver as it is", {}, async (rig) => {
  const { channel } = await rig.connected();
  const sid = "t0000000001";
  await rig.exchange(channel, "session.open", { sid, mode: "file" }, { type: "ok" });
  const body = { sid, file: { id: 1, name: "Holiday.mp4", size: 5_368_709_120 }, mime: "video/mp4" };
  const { got } = await rig.exchange(channel, "media.load", body, { type: "ok" });
  equal(got.body, body, "the body of media.load");
});

// ---------------------------------------------------------------- WebRTC

test("rtc.generations", "12", "Offers carry gen, and answers and candidates of another gen are dropped", {}, async (rig) => {
  const { channel } = await rig.connected();
  const sid = "t0000000001";
  await rig.exchange(channel, "session.open", { sid, mode: "mirror" }, { type: "ok" });
  const offer = async (gen: number): Promise<void> => {
    const { got, answer } = await rig.exchange(channel, "rtc.offer", { sid, gen, sdp: `offer ${gen}` }, { type: "rtc.answer", body: { sid, gen, sdp: `answer ${gen}` } });
    equal(got.body, { sid, gen, sdp: `offer ${gen}` }, "the body of rtc.offer");
    equal([answer["type"], answer["body"].sdp], ["rtc.answer", `answer ${gen}`], "what the app is told");
  };
  const ice = (gen: number, n: number): void => channel.send("rtc.ice", { sid, gen, candidate: `candidate:${n} 1 udp 1 192.168.1.20 5000 typ host`, mid: "0" } as Body);
  await offer(1);
  ice(1, 1);
  await rig.event("rtc.ice", (e) => e["body"].candidate.startsWith("candidate:1 "));
  await offer(2);
  ice(1, 2);
  await rig.noEvent("rtc.ice", 400);
  ice(2, 3);
  await rig.event("rtc.ice", (e) => e["body"].candidate.startsWith("candidate:3 "));
});

// ---------------------------------------------------------------- direct connections

const directly = (rig: SenderRig, server: ReturnType<SenderRig["addDirect"]>): void => {
  rig.transmit = (raw) => server.send(raw);
};

test("direct.only", "6", "A link without a relay connects straight to the receiver, without relay envelopes", {
  target: (rig) => {
    const server = rig.addDirect();
    directly(rig, server);
    return { link: rig.link([server.host], null) };
  },
}, async (rig) => {
  await rig.greet(await rig.acceptLink());
  await rig.event("paired");
  equal(rig.relay.auths.history.length, 0, "how many times it signed in to a relay");
});

test("direct.first", "6", "With both ways open it tries the direct address first, and pairs on one of them only", {
  target: (rig) => ({ link: rig.link([rig.addDirect().host]) }),
}, async (rig) => {
  const first = await rig.first("qr", P.psk("qr", rig.secret));
  rig.transmit = (raw) => first.first.socket.send(raw);
  equal(first.first.socket.room, null, "the room of the socket that carries hs.1, which a direct one does not have");
  rig.answerHandshake(first);
  await rig.greet(await rig.third(first));
  await rig.event("paired");
  await sleep(800);
  equal(rig.count("hs.1"), 1, "how many hs.1 came");
});

test("direct.dead-address", "6", "An address that does not answer does not hold up the relay", {
  // A port of this machine that nothing listens on, and a documentation address that swallows packets.
  target: (rig) => ({ link: rig.link(["127.0.0.1:9", "192.0.2.1:27272"]) }),
}, async (rig) => {
  await rig.greet(await rig.acceptLink());
  await rig.event("paired");
});

export const senderTests: readonly Test<ClientEnv>[] = T;
