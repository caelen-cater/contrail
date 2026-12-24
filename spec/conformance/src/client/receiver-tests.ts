import { check, equal, fail, skip, sleep } from "../harness/check.ts";
import type { Test, TestContext } from "../harness/runner.ts";
import * as P from "../protocol/index.ts";
import { type Body, type Channel, describeMessage, identityPayload } from "./channel.ts";
import { type ReceiverOptions, ReceiverRig, type SenderPeer } from "./receiver-rig.ts";
import type { ClientEnv } from "./rig.ts";

const T: Test<ClientEnv>[] = [];

function test(
  id: string,
  section: string,
  title: string,
  options: ReceiverOptions,
  run: (rig: ReceiverRig, t: TestContext) => Promise<void>,
  more: Partial<Test<ClientEnv>> = {},
): void {
  T.push({
    id: `receiver.${id}`,
    section,
    title,
    ...more,
    run: async (env, t) => {
      if (!env.roles.includes("receiver")) skip("the driver has no receiver");
      await run(await ReceiverRig.start(env, t, options), t);
    },
  });
}

const URL_CAST = { url: "https://media.example/film.mp4", mime: "video/mp4" };
const newSid = (): string => `t${P.hex(P.random(6))}`;
const LOW_ORDER = new Uint8Array(32);

// ---------------------------------------------------------------- relay

test("relay.sign-in", "5.2", "Signs in to its own room as a receiver, for the host it dialled and not the one in relay.challenge", {
  before: (rig) => (rig.relay.behaviour.challengeHost = "another-relay.example"),
}, async (rig) => {
  const socket = rig.relay.current!;
  equal(socket.role, "receiver", "role");
  equal(socket.room, rig.deviceId, "the room");
  equal(socket.auth!["host"], rig.relay.host, "host of relay.auth");
  await rig.event("online", (e) => e["online"] === true);
});

test("relay.offer", "8.1", "Offers a link to itself through its relay, and the code the relay gave it", {}, async (rig) => {
  equal(rig.link.deviceId, rig.deviceId, "the device ID in the link");
  equal(rig.link.relay === null ? null : P.hostValue(rig.link.relay), rig.relay.host, "the relay in the link");
  equal(rig.link.secret.length, 16, "the length of the pairing secret");
  equal(rig.code!.secret.length, 4, "the length of the secret half");
});

test("relay.new-code-from-relay", "8.1", "When the relay gives another public half, the whole typed code changes and the link stays", {}, async (rig) => {
  const [link, code] = [rig.link, rig.code!];
  rig.forgetCode();
  rig.relay.current!.close(1001);
  await rig.relay.sockets.next(() => true, "the receiver's next sign-in", 10_000);
  const call = await rig.relay.calls.next((c) => c.path === "/v1/pair/code", "POST /v1/pair/code after signing in again");
  equal(JSON.parse(call.body || "{}"), { renew: code.public }, "the body of POST /v1/pair/code");
  await rig.offer((e) => e["code"] !== null && P.parseCode(e["code"]).public !== code.public);
  check(rig.code!.secret !== code.secret, "the secret half stayed", "a new secret half", rig.code!.secret);
  equal(rig.link.secret, link.secret, "the pairing secret");
}, { timeout: 30_000 });

test("relay.renews-code", "5.3", "Renews its code each time half of the ttl has passed", {
  before: (rig) => (rig.relay.behaviour.register = (body) => ({ status: 200, body: { code: rig.grant(body["renew"]), ttl: 4 } })),
}, async (rig) => {
  const isPost = (c: { path: string }): boolean => c.path === "/v1/pair/code";
  for (let i = 0; i < 2; i++) {
    const call = await rig.relay.calls.next(isPost, "the next POST /v1/pair/code, 2 s after the last", 3900);
    equal(JSON.parse(call.body || "{}"), { renew: rig.code!.public }, "the body of POST /v1/pair/code");
  }
});

test("relay.fresh-token", "5.4", "On a 401 it asks the relay for a fresh token and repeats the request once", {
  before: (rig) => {
    let first: string | undefined;
    rig.relay.behaviour.register = (body, token) => {
      first ??= token;
      if (token === first) return { status: 401, body: { error: { code: "unauthorized", message: "expired" } } };
      return { status: 200, body: { code: rig.grant(body["renew"]), ttl: 600 } };
    };
  },
}, async (rig) => {
  // The offer with the relay's code, which the start of every test waits for, is the proof.
  const tokens = rig.relay.calls.history.filter((h) => h.item.path === "/v1/pair/code").map((h) => h.item.token);
  equal(tokens.length, 2, "how many requests there were");
  check(tokens[0] !== tokens[1], "the second request has the same token", "a fresh one", tokens[1]);
});

test("relay.keepalive", "5.2", "Sends ping at least as often as relay.ready says", { before: (rig) => (rig.relay.behaviour.ping = 2) }, async (rig) => {
  const socket = rig.relay.current!;
  await sleep(4600);
  const times = [socket.openedAt, ...socket.pings, performance.now()];
  const longest = Math.max(...times.slice(1).map((t, i) => t - times[i]!));
  check(socket.pings.length >= 2 && longest <= 2400, "ping came too seldom", "a ping at least every 2 s", `${socket.pings.length} in 4.6 s, ${(longest / 1000).toFixed(1)} s apart at most`);
});

test("relay.back-off", "5.2", "Comes back after its socket drops, with growing pauses, and not at once", {}, async (rig) => {
  rig.relay.auths.clear();
  let refused = 0;
  rig.relay.behaviour.onAuth = (s) => {
    if (refused >= 3) return false;
    refused++;
    s.close(1001);
    return true;
  };
  const gone = performance.now();
  rig.relay.current!.close(1001);
  const at: number[] = [gone];
  for (let i = 0; i < 4; i++) {
    await rig.relay.auths.next(() => true, `sign-in ${i + 1} after the socket dropped`, 15_000);
    at.push(performance.now());
  }
  const gaps = at.slice(1).map((t, i) => Math.round(t - at[i]!));
  // 500 ms with 50% jitter either way is 250 at least; a client may also jitter upwards only.
  check(gaps[0]! >= 200 && gaps[0]! <= 2000, "the first pause is wrong", "about 500 ms, with 50% jitter", `${gaps[0]} ms`);
  check(gaps[3]! > gaps[0]! && gaps[1]! + gaps[2]! + gaps[3]! >= 2500, "the pauses do not grow", "500, 1000, 2000, 4000 ms with 50% jitter", gaps);
  await rig.relay.sockets.next(() => true, "a signed-in socket");
}, { timeout: 40_000 });

test("relay.refused", "5.2", "Does not come back after 4003 with the same sign-in", {}, async (rig) => {
  rig.relay.auths.clear();
  rig.relay.behaviour.onAuth = (s) => {
    s.close(4003);
    return true;
  };
  rig.relay.current!.close(1001);
  await rig.relay.auths.next(() => true, "the sign-in after the socket dropped", 10_000);
  await rig.relay.auths.none(() => true, "another sign-in after 4003", 5000);
}, { timeout: 30_000 });

test("relay.replaced", "5.2", "Waits at least 30 seconds after 4001", {}, async (rig) => {
  rig.relay.auths.clear();
  const from = performance.now();
  rig.relay.current!.close(4001);
  await rig.relay.auths.next(() => true, "a sign-in after 4001", 90_000);
  const after = (performance.now() - from) / 1000;
  check(after >= 29.5, "it came back too early after 4001", "30 s or more", `${after.toFixed(1)} s`);
}, { slow: true, timeout: 120_000 });

// ---------------------------------------------------------------- pairing

test("pair.link", "8.2", "Pairs with a sender that scanned the link, after someone allows it", {}, async (rig) => {
  const sender = rig.sender();
  const channel = await sender.viaLink();
  const state = await sender.greet(channel);
  equal(state.body["state"], "pending", "state before anyone answered");
  const prompt = await rig.event("approval");
  equal(prompt["name"], sender.name, "the name in the prompt");
  equal(prompt["method"], "screen", "the method of the prompt");
  await rig.do("receiver.approve", { approval: prompt["approval"], allow: true, remember: true });
  const { caps, status } = await sender.accepted(channel, true);
  check(caps["modes"].includes("url"), "caps does not list the modes the receiver was given", "url", caps["modes"]);
  equal(status["state"], "idle", "state of the first status");
});

test("pair.code", "8.3", "Pairs with a sender that typed the code", {}, async (rig) => {
  const sender = rig.sender();
  const channel = await sender.viaCode(rig.code!);
  await sender.greet(channel);
  await rig.approve(sender, true);
  await sender.accepted(channel, true);
  await channel.ok("ping");
});

test("pair.again", "8.4", "A paired sender comes back with ik and is accepted without a prompt", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  channel.send("bye", { reason: "done" });
  const again = await sender.reconnect();
  await again.ok("ping");
  await rig.noEvent("approval", 300);
});

test("pair.survives-restart", "3", "Pairings are stored: a paired sender is still known after a restart", {}, async (rig) => {
  const { sender } = await rig.paired();
  await rig.restart();
  await (await sender.reconnect()).ok("ping");
});

test("pair.unpaired", "9.3", "An ik handshake from a stranger is answered with unpaired", {}, async (rig) => {
  const stranger = rig.sender();
  stranger.receiver = { idk: rig.identity.idk, xpk: rig.identity.xpk };
  const { ch } = stranger.startIk();
  await stranger.bye(ch, "unpaired", "an ik hs.1 from a stranger");
});

test("pair.wrong-link", "8.2", "A link that is not the current one is answered with bad_code, and nobody is asked", {}, async (rig) => {
  const sender = rig.sender();
  const { ch } = sender.startLink(P.random(16));
  await sender.bye(ch, "bad_code", "an hs.1 with the wrong pairing secret");
  await rig.noEvent("approval", 300);
});

test("pair.wrong-public-half", "8.3", "pake.a with another public half is answered at once with bad_code", {}, async (rig) => {
  const sender = rig.sender();
  const other = rig.code!.public === "22" ? "23" : "22";
  const x = sender.pakeA({ public: other, secret: rig.code!.secret });
  await sender.bye(x.ch, "bad_code", "pake.a with another public half", 2000);
});

test("pair.wrong-secret-half", "8.3", "A wrong secret half fails at hs.1 with bad_code, and the code still works", {}, async (rig) => {
  const sender = rig.sender();
  await sender.wrongGuess();
  await rig.noEvent("approval", 200);
  await sender.greet(await sender.viaCode(rig.code!));
  await rig.event("approval");
});

test("pair.five-wrong", "8.3", "After five wrong guesses the typed code changes and the link stays", {}, async (rig) => {
  const sender = rig.sender();
  const [code, link] = [rig.code!, rig.link];
  for (let i = 0; i < 4; i++) await sender.wrongGuess(code);
  await rig.noEvent("offer", 300, (e) => e["code"] !== `${code.public} ${code.secret}` && e["code"] !== null && P.parseCode(e["code"]).secret !== code.secret);
  await sender.wrongGuess(code);
  await rig.offer((e) => e["code"] !== null && P.parseCode(e["code"]).secret !== code.secret);
  equal(rig.link.secret, link.secret, "the pairing secret");
  await sender.greet(await sender.viaLink());
  const old = sender.pakeA(code);
  const a = await sender.reply(old.ch, "an answer to the old code");
  if (a.envelope.type === "pake.b") {
    sender.startCode(old, P.decodeMap(a.envelope.body)["y"] as P.Bytes);
    await sender.bye(old.ch, "bad_code", "an hs.1 with the old code");
  } else equal(P.decodeMap(a.envelope.body)["reason"], "bad_code", "the reason of bye");
});

/** Uses up the ten guesses that a fresh receiver allows. */
async function emptyBudget(rig: ReceiverRig, sender: SenderPeer): Promise<void> {
  for (let i = 1; i <= 10; i++) {
    const code = rig.code!;
    await sender.wrongGuess(code);
    if (i === 5) await rig.offer((e) => e["code"] !== null && P.parseCode(e["code"]).secret !== code.secret);
  }
}

test("pair.budget", "8.3", "After ten wrong guesses pake.a is refused, the code is hidden, and the link still works", {}, async (rig) => {
  const sender = rig.sender();
  await emptyBudget(rig, sender);
  await rig.event("offer", (e) => e["code"] === null);
  const x = sender.pakeA(rig.code!);
  const { retryAfter } = await sender.bye(x.ch, "rate_limited", "pake.a with the budget empty");
  if (retryAfter !== undefined) check(retryAfter > 0 && retryAfter <= 900, "retryAfter is wrong", "1 to 900 seconds", retryAfter);
  await sender.greet(await sender.viaLink());
  await rig.event("approval");
});

test("pair.budget-survives", "8.3", "The guess budget survives a restart", {}, async (rig) => {
  const sender = rig.sender();
  await emptyBudget(rig, sender);
  await rig.restart({ codeHidden: true });
  const x = sender.pakeA(rig.code ?? { public: "K7", secret: "4M9X" });
  await sender.bye(x.ch, ["rate_limited"], "pake.a after a restart with the budget empty");
});

test("pair.right-guess-is-free", "8.3", "A right guess costs nothing: nine wrong ones and a right one leave one more", {}, async (rig) => {
  const sender = rig.sender();
  for (let i = 1; i <= 9; i++) {
    const code = rig.code!;
    await sender.wrongGuess(code);
    if (i === 5) await rig.offer((e) => e["code"] !== null && P.parseCode(e["code"]).secret !== code.secret);
  }
  await sender.greet(await sender.viaCode(rig.code!));
  await sender.pakeB(sender.pakeA(rig.code!));
});

test("pair.hs1-without-exchange", "8.3", "An hs.1 with no exchange waiting is bad_code, and is no wrong guess", {}, async (rig) => {
  const sender = rig.sender();
  for (let i = 0; i < 12; i++) {
    const ch = P.random(16);
    const hs = sender.handshake("code", ch, P.random(32));
    sender.send("hs.1", ch, { n: hs.write(new Uint8Array(0)), p: "code" });
    await sender.bye(ch, "bad_code", "an hs.1 without pake.a");
  }
  await sender.pakeB(sender.pakeA(rig.code!));
});

test("pair.one-guess-per-exchange", "8.3", "An exchange takes one hs.1: a right one after a wrong one does not count", {}, async (rig) => {
  const sender = rig.sender();
  const x = sender.pakeA(rig.code!);
  const right = P.psk("code", P.cpaceIsk("a", x.input, await sender.pakeB(x)).isk);
  const wrong = sender.handshake("code", x.ch, P.random(32));
  sender.send("hs.1", x.ch, { n: wrong.write(new Uint8Array(0)), p: "code" });
  await sender.bye(x.ch, "bad_code", "a wrong hs.1");
  sender.send("hs.1", x.ch, { n: sender.handshake("code", x.ch, right).write(new Uint8Array(0)), p: "code" });
  await sender.bye(x.ch, "bad_code", "a second hs.1 in the same exchange");
});

test("pair.bad-shares", "8.3", "A share that CPace rejects gets no pake.b and is no wrong guess", {}, async (rig) => {
  const sender = rig.sender();
  const code = rig.code!;
  const bad = [new Uint8Array(32), P.unhex(`01${"00".repeat(31)}`), P.unhex(`${"ff".repeat(31)}7f`), P.random(31)];
  for (let i = 0; i < 12; i++) {
    const { ch } = sender.pakeA(code, { y: bad[i % 4]! });
    await rig.relay.arrivals.none((a) => a.envelope.type === "pake.b" && P.equal(a.envelope.ch!, ch), "a pake.b for a share that is not one", 40);
  }
  await sender.greet(await sender.viaCode(code));
  await rig.event("approval");
});

test("pair.repeated-pake", "8.3", "A pake.a for a channel already in use is ignored", {}, async (rig) => {
  const sender = rig.sender();
  const x = sender.pakeA(rig.code!);
  const peer = await sender.pakeB(x);
  sender.pakeA(rig.code!, { ch: x.ch });
  await sender.silence(x.ch, "a second pake.b", 400);
  await sender.finish("code", x.ch, sender.startCode(x, peer));
});

test("pair.four-exchanges", "8.3", "Four exchanges run at once, and a fifth drops the one that has waited longest", {}, async (rig) => {
  const senders = Array.from({ length: 5 }, (_, i) => rig.sender(`Sender ${i}`));
  const started: { s: SenderPeer; x: ReturnType<SenderPeer["pakeA"]>; peer: P.Bytes }[] = [];
  for (const s of senders) {
    const x = s.pakeA(rig.code!);
    started.push({ s, x, peer: await s.pakeB(x) });
  }
  const [oldest, ...others] = started;
  oldest!.s.startCode(oldest!.x, oldest!.peer);
  await oldest!.s.bye(oldest!.x.ch, "bad_code", "an hs.1 for the exchange that was dropped");
  for (const { s, x, peer } of others) await s.finish("code", x.ch, s.startCode(x, peer));
});

test("pair.slow-exchange", "8.3", "An exchange with no hs.1 after 10 seconds is dropped", {}, async (rig) => {
  const sender = rig.sender();
  const x = sender.pakeA(rig.code!);
  const peer = await sender.pakeB(x);
  await sleep(10_800);
  sender.startCode(x, peer);
  await sender.bye(x.ch, "bad_code", "an hs.1 after more than 10 seconds");
}, { timeout: 30_000 });

test("pair.unknown-handshake", "9.1", "An hs.1 with an unknown p is answered with unsupported", {}, async (rig) => {
  const sender = rig.sender();
  const ch = P.random(16);
  sender.send("hs.1", ch, { n: P.random(48), p: "nfc" });
  await sender.bye(ch, "unsupported", "an hs.1 with p nfc");
});

test("pair.spliced", "9.1", "A first message moved to another sender, channel or kind of handshake does not decrypt", {}, async (rig) => {
  const [ada, bo] = [rig.sender("Ada"), rig.sender("Bo")];
  const build = (over: { p?: P.HandshakeKind; ch?: P.Bytes }): P.Bytes => {
    const hs = ada.handshake(over.p ?? "qr", over.ch ?? P.random(16), P.psk("qr", rig.link.secret));
    return hs.write(new Uint8Array(0));
  };
  const [one, two] = [P.random(16), P.random(16)];
  ada.send("hs.1", two, { n: build({ ch: one }), p: "qr" });
  await ada.bye(two, "bad_code", "an hs.1 moved to another channel");
  bo.send("hs.1", one, { n: build({ ch: one }), p: "qr" });
  await bo.bye(one, "bad_code", "an hs.1 moved to another sender");
  const three = P.random(16);
  ada.send("hs.1", three, { n: build({ ch: three, p: "code" }), p: "qr" });
  await ada.bye(three, "bad_code", "an hs.1 with another p in its prologue");
  await rig.noEvent("approval", 200);
});

const badIdentity: [string, string, (me: P.Identity) => P.Bytes][] = [
  ["bad-proof", "a proof that does not verify", (me) => identityPayload(me, { proof: P.random(64) })],
  ["someone-elses-key", "someone else's identity", () => identityPayload(P.newIdentity())],
  [
    "stolen-proof",
    "a valid proof of someone else, whose static key it is not",
    (me) => {
      const other = P.newIdentity();
      return identityPayload({ ...me, idk: other.idk, proof: P.sign(other.idSeed, P.proofInput(me.xpk)) });
    },
  ],
  ["no-identity", "an empty payload", () => new Uint8Array(0)],
];
for (const [id, what, payload] of badIdentity)
  test(`pair.${id}`, "9.2", `A sender with ${what} gets nowhere`, {}, async (rig) => {
    const sender = rig.sender();
    const { ch, hs } = sender.startLink();
    const channel = await sender.finish("qr", ch, hs, { payload: payload(sender.identity) });
    channel.send("hello", { name: "Mallory", kind: "phone", app: "x/1", proto: [1] }, { id: 1 });
    await rig.noEvent("approval", 600);
    equal(channel.inbox.history.length, 0, "how many messages the receiver sent on that channel");
  });

test("pair.ik-with-other-identity", "9.3", "An ik handshake with someone else's identity in it is not accepted", {}, async (rig) => {
  const { sender } = await rig.paired();
  const { ch } = sender.startIk({ payload: identityPayload(P.newIdentity()) });
  await rig.relay.arrivals.none((a) => a.envelope.type === "hs.2" && P.equal(a.envelope.ch!, ch), "an hs.2 for a wrong identity", 600);
});

test("pair.low-order-ephemeral", "3", "A handshake whose X25519 result is all zeros is refused", {}, async (rig) => {
  const { sender } = await rig.paired();
  const ch = P.random(16);
  sender.send("hs.1", ch, { n: P.concat(LOW_ORDER, P.random(48), P.random(140)), p: "ik" });
  // With an all-zero ephemeral key an XXpsk0 hs.1 still decrypts. It is hs.2 that needs a shared secret with it.
  const link = P.random(16);
  const n = P.firstMessageWithEphemeral("XXpsk0", P.prologue("qr", sender.id, rig.deviceId, link), P.psk("qr", rig.link.secret), LOW_ORDER);
  sender.send("hs.1", link, { n, p: "qr" });
  await rig.relay.arrivals.none((a) => a.envelope.type === "hs.2" && [ch, link].some((c) => P.equal(a.envelope.ch!, c)), "an hs.2", 600);
  await sender.reconnect();
});

// ---------------------------------------------------------------- approval

test("approval.not-yet", "10.2", "Before it is accepted, a sender gets not_approved for everything but hello, pair.answer, ping and bye", {}, async (rig) => {
  const sender = rig.sender();
  const channel = await sender.viaLink();
  await sender.greet(channel);
  const sid = newSid();
  for (const [type, body] of [
    ["session.open", { sid, mode: "url" }],
    ["media.load", { sid, ...URL_CAST }],
    ["status.get", {}],
    ["stop", {}],
    ["volume", { level: 3 }],
    ["pair.forget", {}],
    ["later.request", {}],
  ] as [string, Body][])
    await channel.refused(type, body, "not_approved", "the sender is not approved yet");
  await channel.ok("ping");
  equal((await channel.request("hello", { name: "Ada", kind: "phone", app: "x/1", proto: [1] })).type, "hello", "the answer to a second hello");
  equal(channel.inbox.count((m) => m.type === "status" || m.type === "caps"), 0, "how many caps and status came before approval");
  await rig.noOrder("open", 200);
});

test("approval.declined", "8.4", "No means denied, reason declined, and a new link and code", {}, async (rig) => {
  const [link, code] = [rig.link, rig.code!];
  const sender = rig.sender();
  const channel = await sender.viaLink();
  await sender.greet(channel);
  const { approval } = await rig.event("approval");
  await rig.do("receiver.approve", { approval, allow: false, remember: false });
  const state = await channel.inbox.next((m) => m.type === "pair.state" && m.body["state"] !== "pending", "pair.state");
  equal(state.body, { state: "denied", reason: "declined" }, "pair.state");
  // The link can change first, with the code still on its way from the relay.
  await rig.offer((e) => P.hex(P.parseLink(e["url"]).secret) !== P.hex(link.secret) && e["code"] !== null);
  check(rig.code!.secret !== code.secret, "the typed code stayed after a refusal", "a new code", rig.code!.secret);
  const { ch } = sender.startLink(link.secret);
  await sender.bye(ch, "bad_code", "an hs.1 with the old link");
});

test("approval.number", "8.4", "With the method number, the right number from the sender lets it in", { policy: { approvalMethod: "number" } }, async (rig) => {
  const sender = rig.sender();
  const channel = await sender.viaLink();
  await sender.greet(channel);
  const { number, method } = await rig.event("approval");
  equal(method, "number", "the method of the prompt");
  check(/^\d\d$/.test(number), "the number is not two digits", "two digits", number);
  const pending = await latestPending(channel);
  equal(pending["method"], "number", "method of pair.state");
  check(pending["timeout"] > 0 && pending["timeout"] <= 60, "timeout is wrong", "1 to 60 seconds", pending["timeout"]);
  const wrong = String((Number(number) + 1) % 100).padStart(2, "0");
  await channel.refused("pair.answer", { number: wrong }, "wrong_number", "the number is wrong");
  await channel.ok("pair.answer", { number });
  await sender.accepted(channel, true);
});

async function latestPending(channel: Channel): Promise<Body> {
  const seen = (): Body | undefined => channel.inbox.history.map((h) => h.item).filter((m) => m.type === "pair.state" && m.body["method"] !== undefined).at(-1)?.body;
  for (let i = 0; i < 40 && !seen(); i++) await sleep(50);
  return seen() ?? fail("no pair.state with a method came", "pending with method and timeout", channel.inbox.history.map((h) => describeMessage(h.item)).join("; "));
}

test("approval.three-wrong-numbers", "8.4", "The third wrong number turns the sender down, and everyone else who used that offer", { policy: { approvalMethod: "number" } }, async (rig) => {
  const [ada, bo] = [rig.sender("Ada"), rig.sender("Bo")];
  const first = await ada.viaLink();
  await ada.greet(first);
  const { number } = await rig.event("approval");
  const second = await bo.viaLink();
  await bo.greet(second);
  const link = rig.link;
  const wrong = String((Number(number) + 50) % 100).padStart(2, "0");
  for (let i = 0; i < 3; i++) await first.refused("pair.answer", { number: wrong }, "wrong_number", "the number is wrong");
  const denied = (c: Channel) => c.inbox.next((m) => m.type === "pair.state" && m.body["state"] === "denied", "pair.state denied");
  equal((await denied(first)).body, { state: "denied", reason: "wrong_number" }, "pair.state of the sender with the wrong numbers");
  equal((await denied(second)).body, { state: "denied", reason: "expired" }, "pair.state of the other sender");
  await rig.offer((e) => P.hex(P.parseLink(e["url"]).secret) !== P.hex(link.secret));
});

test("approval.one-at-a-time", "8.4", "One prompt at a time. The next sender waits without a method", {}, async (rig) => {
  const [ada, bo] = [rig.sender("Ada"), rig.sender("Bo")];
  const first = await ada.viaLink();
  await ada.greet(first);
  const { approval } = await rig.event("approval");
  const second = await bo.viaLink();
  equal((await bo.greet(second)).body, { state: "pending" }, "pair.state of the sender that waits");
  equal((second.inbox.history.find((h) => h.item.type === "pair.state")!.item.body as Body)["method"], undefined, "method while it waits");
  await rig.noEvent("approval", 400);
  await rig.do("receiver.approve", { approval, allow: true, remember: true });
  await ada.accepted(first, true);
  const next = await rig.event("approval", (e) => e["name"] === "Bo", 5000);
  await second.inbox.next((m) => m.type === "pair.state" && m.body["method"] === "screen", "pair.state with a method", 3000);
  await rig.do("receiver.approve", { approval: next["approval"], allow: true, remember: true });
  await bo.accepted(second, true);
});

test("approval.two-channels", "8.4", "A device with two channels gets one prompt, and the answer holds for both", {}, async (rig) => {
  const sender = rig.sender();
  const one = await sender.viaLink();
  await sender.greet(one);
  const { approval } = await rig.event("approval");
  const two = await sender.viaLink();
  await sender.greet(two);
  await rig.noEvent("approval", 500);
  await rig.do("receiver.approve", { approval, allow: true, remember: true });
  await sender.accepted(two, true);
  const state = await one.inbox.next((m) => m.type === "pair.state" && m.body["state"] !== "pending", "the answer on the older channel", 3000).catch(() => null);
  if (state) equal(state.body["state"], "accepted", "pair.state on the older channel");
});

test("approval.guest", "8.4", "Allowing once makes a guest, who can come back during the grant without a prompt", {}, async (rig) => {
  const sender = rig.sender();
  const channel = await sender.viaLink();
  await sender.greet(channel);
  await rig.approve(sender, false);
  await sender.accepted(channel, false);
  await (await sender.reconnect(false)).ok("ping");
});

test("approval.open", "8.4", "With the policy open, a new sender is a guest at once", { policy: { approval: "open" } }, async (rig) => {
  const sender = rig.sender();
  const channel = await sender.viaLink();
  const state = await sender.greet(channel);
  await sender.accepted(channel, false, state);
  await rig.noEvent("approval", 300);
});

test("approval.allowlist", "8.4", "With the policy allowlist, a new sender is refused and a paired one is not", {}, async (rig) => {
  const { sender } = await rig.paired();
  await rig.do("receiver.policy", { policy: { approval: "allowlist" } });
  const stranger = rig.sender("Bo");
  const channel = await stranger.viaLink();
  equal((await stranger.greet(channel)).body, { state: "denied", reason: "policy" }, "pair.state of a stranger");
  await (await sender.reconnect()).ok("ping");
});

test("approval.guest-ended", "8.4", "Ending a guest's cast on the receiver ends the grant", { policy: { approval: "open" } }, async (rig) => {
  const sender = rig.sender();
  const channel = await sender.viaLink();
  await sender.accepted(channel, false, await sender.greet(channel));
  await sender.cast(channel);
  await rig.do("receiver.end");
  equal((await channel.next("session.close")).body["reason"], "receiver", "the reason of session.close");
  equal((await channel.next("bye")).body, { reason: "expired" }, "bye");
  const { ch } = sender.startIk();
  await sender.bye(ch, "unpaired", "an ik hs.1 after the grant ended");
});

test("approval.guest-stops", "8.4", "A guest who ends the cast itself stays a guest", { policy: { approval: "open" } }, async (rig) => {
  const sender = rig.sender();
  const channel = await sender.viaLink();
  await sender.accepted(channel, false, await sender.greet(channel));
  const sid = await sender.cast(channel);
  await channel.ok("session.close", { sid, reason: "done" });
  await channel.status((b) => b["state"] === "idle", "state idle");
  await (await sender.reconnect(false)).ok("ping");
});

test("approval.timeout", "8.4", "A prompt that nobody answers for 60 seconds turns the sender down", {}, async (rig) => {
  const sender = rig.sender();
  const channel = await sender.viaLink();
  await sender.greet(channel);
  await rig.event("approval");
  const link = rig.link;
  const from = performance.now();
  const pinger = setInterval(() => channel.send("ping", {}, { id: channel.id() }), 10_000);
  const denied = await channel.inbox.next((m) => m.type === "pair.state" && m.body["state"] === "denied", "pair.state denied", 70_000).finally(() => clearInterval(pinger));
  equal(denied.body, { state: "denied", reason: "timeout" }, "pair.state");
  const after = (performance.now() - from) / 1000;
  check(after > 57, "the prompt closed too early", "60 s", `${after.toFixed(1)} s`);
  await rig.event("approval.closed");
  await rig.offer((e) => P.hex(P.parseLink(e["url"]).secret) !== P.hex(link.secret));
}, { slow: true, timeout: 90_000 });

test("approval.forget", "10.3", "pair.forget deletes the pairing", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  await channel.ok("pair.forget");
  const { ch } = sender.startIk();
  await sender.bye(ch, "unpaired", "an ik hs.1 after pair.forget");
});

test("offer.rotate", "8.1", "The offer can be replaced on request, and the old link stops working within 30 seconds of a handshake it did not start", {}, async (rig) => {
  const link = rig.link;
  await rig.do("receiver.rotate");
  await rig.offer((e) => P.hex(P.parseLink(e["url"]).secret) !== P.hex(link.secret));
  const sender = rig.sender();
  const { ch } = sender.startLink(link.secret);
  await sender.bye(ch, "bad_code", "a new pairing with the old link");
  await sender.greet(await sender.viaLink());
});

test("offer.rotates-after-session", "8.1", "With rotateCode on, the offer changes when a session ends", { policy: { rotateCode: true } }, async (rig) => {
  const { sender, channel } = await rig.paired();
  const link = rig.link;
  await sender.cast(channel);
  await rig.noEvent("offer", 300, (e) => P.hex(P.parseLink(e["url"]).secret) !== P.hex(link.secret));
  await channel.ok("stop");
  await rig.offer((e) => P.hex(P.parseLink(e["url"]).secret) !== P.hex(link.secret));
  await channel.ok("ping");
});

// ---------------------------------------------------------------- channels

test("channel.replayed", "9.4", "A message that comes twice counts once", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  await sender.cast(channel);
  const id = channel.id();
  const frame = channel.frame("pause", {}, { id });
  channel.transmit(frame);
  equal((await channel.answer(id, "pause")).type, "ok", "the answer to pause");
  await rig.order("pause");
  await channel.ok("play");
  channel.transmit(frame);
  await channel.inbox.none((m) => m.re === id, "a second answer", 500);
  await rig.noOrder("pause", 100);
});

test("channel.gaps", "9.4", "A missing message is no problem, and one that comes late is dropped", {}, async (rig) => {
  const { channel } = await rig.paired();
  const lost = channel.id();
  const late = channel.frame("ping", {}, { id: lost });
  await channel.ok("ping");
  channel.transmit(late);
  await channel.inbox.none((m) => m.re === lost, "an answer to a message from the past", 400);
  await channel.ok("ping");
});

test("channel.altered", "9.4", "A message that does not decrypt is dropped and changes nothing, however high its seq", {}, async (rig) => {
  const { channel } = await rig.paired();
  const id = channel.id();
  const good = channel.frame("ping", {}, { id });
  const envelope = P.decodeEnvelope(good);
  const body = envelope.body.map((b, i) => (i === 3 ? b ^ 1 : b));
  channel.transmit(P.encode({ ...envelope, body } as never));
  channel.transmit(P.encode({ ...envelope, seq: 5000 } as never));
  channel.transmit(P.encode({ ...envelope, seq: 5000, body: P.random(40) } as never));
  await channel.inbox.none((m) => m.re === id, "an answer to an altered message", 300);
  channel.transmit(good);
  equal((await channel.answer(id, "the message as it was written")).type, "ok", "the answer");
});

test("channel.spliced", "9.4", "A message moved from one channel or sender to another is dropped", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const other = await sender.reconnect();
  const id = 999;
  const envelope = P.decodeEnvelope(channel.frame("ping", {}, { id }));
  channel.transmit(P.encode({ ...envelope, ch: other.ch, seq: other.seq } as never));
  channel.transmit(P.encode({ ...envelope, ch: other.ch } as never));
  await other.inbox.none((m) => m.re === id, "an answer on the wrong channel", 400);
  await other.ok("ping");
  await channel.ok("ping");
});

test("channel.unknown", "9.5", "A msg for a channel it does not know is answered with unknown_channel, once a second at most", {}, async (rig) => {
  const sender = rig.sender();
  const chs = Array.from({ length: 6 }, () => P.random(16));
  for (const ch of chs) sender.send("msg", ch, P.random(40), { seq: 3 });
  await sleep(700);
  const byes = rig.relay.arrivals.history.filter((h) => h.item.envelope.type === "bye" && chs.some((c) => P.equal(c, h.item.envelope.ch!)));
  equal(byes.length, 1, "how many bye came for six messages at once");
  equal(P.decodeMap(byes[0]!.item.envelope.body)["reason"], "unknown_channel", "the reason of bye");
  await sleep(600);
  const again = P.random(16);
  sender.send("msg", again, P.random(40));
  await sender.bye(again, "unknown_channel", "a msg a second later");
});

test("channel.replayed-handshake", "9.3", "An hs.1 for a channel it already has is ignored and changes nothing", {}, async (rig) => {
  const { sender } = await rig.paired();
  const { ch, hs, raw } = sender.startIk();
  const channel = await sender.finish("ik", ch, hs);
  await sender.accepted(channel, true, await sender.greet(channel));
  rig.relay.send(raw);
  await sender.silence(ch, "an answer to a replayed hs.1", 400);
  await channel.ok("ping");
});

test("channel.half-open", "9.3", "An ik handshake alone changes nothing and says nothing: it can be a replay", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const sid = await sender.cast(channel);
  const { ch, hs } = sender.startIk();
  const half = await sender.finish("ik", ch, hs);
  await half.inbox.none(() => true, "a message on a half-open channel", 600);
  await channel.ok("pause", { sid });
});

test("channel.half-open-limit", "9.3", "Eight half-open channels are kept, and a ninth drops the oldest", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const all: Channel[] = [];
  for (let i = 0; i < 9; i++) all.push(await sender.viaIk());
  all[0]!.send("hello", { name: "Ada", kind: "phone", app: "x/1", proto: [1] }, { id: 1 });
  await sender.bye(all[0]!.ch, "unknown_channel", "a msg on the oldest of nine half-open channels");
  await sender.accepted(all[1]!, true, await sender.greet(all[1]!));
  await sender.accepted(all[8]!, true, await sender.greet(all[8]!));
  await channel.ok("ping");
});

test("channel.half-open-timeout", "9.3", "A half-open channel is dropped after 10 seconds", {}, async (rig) => {
  const { sender } = await rig.paired();
  const channel = await sender.viaIk();
  await sleep(10_800);
  channel.send("ping", {}, { id: 1 });
  await sender.bye(channel.ch, "unknown_channel", "a msg after 10 seconds of silence");
}, { timeout: 30_000 });

test("channel.five-of-one-sender", "9.5", "A fifth channel of one sender closes the one that has been quiet the longest", {}, async (rig) => {
  const { sender, channel: first } = await rig.paired();
  const channels = [first];
  for (let i = 0; i < 3; i++) channels.push(await sender.reconnect());
  await channels[0]!.ok("ping");
  const fifth = await sender.reconnect();
  await sleep(300);
  const id = channels[1]!.id();
  channels[1]!.send("ping", {}, { id });
  await channels[1]!.inbox.none((m) => m.re === id, "an answer on the channel that was quiet the longest", 400);
  for (const c of [channels[0]!, channels[2]!, channels[3]!, fifth]) await c.ok("ping");
});

test("channel.several", "9.5", "Sixteen senders can be connected at once", {}, async (rig) => {
  const { sender, channel } = await rig.paired("Sender 0");
  await rig.do("receiver.policy", { policy: { approval: "open" } });
  const channels = [channel];
  for (let i = 1; i < 16; i++) {
    const s = rig.sender(`Sender ${i}`);
    const c = await s.viaLink();
    await s.accepted(c, false, await s.greet(c));
    channels.push(c);
  }
  await sender.cast(channel);
  for (const c of channels.slice(1)) await c.status((b) => b["state"] === "playing", "state playing");
}, { timeout: 40_000 });

test("channel.bye-envelope", "9.6", "A bye envelope is only a hint: the receiver asks once, and keeps the channel if there is an answer", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const asked = channel.inbox.next((m) => m.type === "ping" || m.type === "hello", "ping or hello", 4000);
  channel.handlers.delete("ping");
  sender.send("bye", channel.ch, { reason: "unknown_channel" }, { seq: 1 });
  const question = await asked;
  if (question.id !== undefined) channel.send("ok", {}, { re: question.id });
  await sleep(300);
  await channel.ok("ping");
  equal(rig.relay.arrivals.count((a) => a.envelope.type === "bye"), 0, "how many bye envelopes the receiver sent back");
});

test("channel.bye-for-nothing", "9.6", "A bye envelope for a channel it does not know is not answered", {}, async (rig) => {
  const sender = rig.sender();
  const ch = P.random(16);
  sender.send("bye", ch, { reason: "unknown_channel" }, { seq: 1 });
  await sender.silence(ch, "an answer to bye", 400);
});

test("channel.sender-returns", "9.5", "A channel outlives the sender's socket, and hello on it starts the opening again", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  sender.leave();
  await sleep(1500);
  sender.join();
  const state = await sender.greet(channel);
  await sender.accepted(channel, true, state);
  await rig.noEvent("approval", 100);
});

test("channel.receiver-returns", "9.5", "When its own socket is back, the receiver says how things stand on every channel it keeps", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  await sender.cast(channel);
  channel.inbox.clear();
  rig.relay.current!.close(1001);
  await rig.relay.sockets.next(() => true, "the receiver's next sign-in", 10_000);
  equal((await channel.next("pair.state", "pair.state", 5000)).body["state"], "accepted", "pair.state");
  equal((await channel.next("status")).body["state"], "playing", "the state in status");
  await channel.ok("ping");
}, { timeout: 30_000 });

test("channel.too-late", "9.5", "A channel whose socket has been gone for more than 60 seconds is dropped", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  sender.leave();
  await sleep(62_000);
  sender.join();
  channel.send("ping", {}, { id: channel.id() });
  await sender.bye(channel.ch, "unknown_channel", "a msg after more than 60 seconds away");
}, { slow: true, timeout: 90_000 });

// ---------------------------------------------------------------- a relay that lies, and versions to come

test("envelope.addresses", "4", "Envelopes to someone else, and from someone the channel does not belong to, are ignored", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const other = rig.sender("Mallory");
  const id = channel.id();
  const envelope = P.decodeEnvelope(channel.frame("ping", {}, { id }));
  channel.transmit(P.encode({ ...envelope, to: P.newIdentity().deviceId } as never));
  await channel.inbox.none((m) => m.re === id, "an answer to an envelope for someone else", 300);
  channel.transmit(P.encode({ ...envelope, from: other.id } as never));
  await channel.inbox.none((m) => m.re === id, "an answer to an envelope in someone else's name", 300);
  channel.transmit(P.encode(envelope as never));
  equal((await channel.answer(id, "the right envelope")).type, "ok", "the answer");
  void sender;
});

test("envelope.forged-relay", "4", "relay.* envelopes that are not from the relay are ignored", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  sender.send("relay.peer", P.random(16), { id: sender.id, online: false });
  rig.relay.send(P.encode({ v: 1, from: sender.id, to: rig.deviceId, type: "relay.ready", seq: 0, body: P.encode({}) }));
  await sleep(200);
  await channel.ok("ping");
});

test("envelope.unknown-type", "14", "Envelope types from the future are ignored", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const ch = P.random(16);
  sender.send("later.type", ch, P.random(20));
  sender.send("hs.9", channel.ch, P.random(20));
  rig.relay.current!.relay("relay.later", { a: 1 });
  await sender.silence(ch, "an answer to an unknown envelope type", 400);
  await channel.ok("ping");
});

test("envelope.version-2", "14", "An envelope of version 2 is answered with a version 1 bye that lists the versions, and a bye of version 2 is not", {}, async (rig) => {
  const sender = rig.sender();
  const ch = P.random(16);
  sender.send("hs.1", ch, { n: P.random(40), p: "qr" }, { v: 2 });
  const body = await sender.bye(ch, "unsupported", "an hs.1 of version 2");
  check(Array.isArray(body["proto"]) && body["proto"].includes(1), "bye does not say which versions the receiver speaks", "proto with 1", body["proto"]);
  const quiet = P.random(16);
  sender.send("bye", quiet, { reason: "unsupported", proto: [2] }, { v: 2 });
  await sender.silence(quiet, "an answer to a bye", 400);
});

test("envelope.garbage", "2", "Frames that are not envelopes do no harm", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const deep = P.concat(new Uint8Array(30_000).fill(0x81), Uint8Array.of(0));
  for (const raw of [new Uint8Array(0), Uint8Array.of(0xff), P.random(2000), P.encode([1, 2]), P.encode({ v: 1 }), deep, P.unhex("bf6176ff"), P.unhex("5bffffffffffffffff")]) rig.relay.send(raw);
  sender.send("msg", channel.ch, new Uint8Array(0), { seq: 77 });
  sender.send("msg", channel.ch, P.random(5), { seq: 78 });
  sender.send("hs.1", P.random(16), P.unhex("ff"));
  sender.send("hs.1", P.random(16), { p: "qr", n: P.random(3) });
  sender.send("hs.1", P.random(16), { p: "ik", n: new Uint8Array(0) });
  sender.send("hs.1", P.random(16), { p: 7, n: "text" });
  sender.send("pake.a", P.random(16), { y: "text", code: 5 });
  sender.send("hs.3", P.random(16), { n: P.random(64) });
  sender.send("bye", P.random(16), P.unhex("00"));
  await sleep(300);
  await channel.ok("ping");
});

// ---------------------------------------------------------------- messages

test("message.unknown-request", "14", "An unknown request is answered with unsupported, and anything else unknown is ignored", {}, async (rig) => {
  const { channel } = await rig.paired();
  channel.send("later.event", { a: 1 });
  await channel.refused("later.request", { a: [1, { b: null }] }, "unsupported", "the type is unknown");
  await channel.ok("ping");
  equal(channel.inbox.count((m) => m.type === "error"), 1, "how many errors came");
});

test("message.unknown-fields", "14", "Unknown fields are ignored everywhere, whatever is in them", {}, async (rig) => {
  const { channel } = await rig.paired();
  const sid = newSid();
  const later = { deep: [1, -7, null, { x: P.random(3) }], text: "x" };
  const id = channel.id();
  channel.send("session.open", { sid, mode: "url", later }, { id, later });
  equal((await channel.answer(id, "session.open with unknown fields")).type, "ok", "the answer");
  await channel.ok("media.load", { sid, ...URL_CAST, later, extra: true });
  // A float and a tag, which version 1 does not use but a later field may.
  const ping = P.concat(P.unhex("a4"), P.encode("id"), P.encode(4000), P.encode("body"), P.unhex("a1"), P.encode("later"), P.unhex("fb3ff8000000000000"), P.encode("type"), P.encode("ping"), P.encode("zz"), P.unhex("c100"));
  channel.sendPlain(ping);
  equal((await channel.answer(4000, "a ping with a floating point number in an unknown field")).type, "ok", "the answer");
});

test("message.other-encoding", "2", "Messages that are valid CBOR but not in deterministic encoding are read", {}, async (rig) => {
  const { channel } = await rig.paired();
  const plain = P.concat(P.unhex("a3"), P.encode("type"), P.encode("ping"), P.encode("body"), P.unhex("b800"), P.encode("id"), P.unhex("1b0000000000000fa1"));
  channel.sendPlain(plain);
  equal((await channel.answer(4001, "a ping with its keys in another order")).type, "ok", "the answer");
});

test("message.malformed", "15", "A malformed request is answered with bad_request, or dropped when it cannot be read", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  await channel.refused("session.open", { mode: "url" }, "bad_request", "sid is missing");
  await channel.refused("session.open", { sid: "short", mode: "url" }, "bad_request", "sid has 5 characters");
  await channel.refused("session.open", { sid: "a".repeat(33), mode: "url" }, "bad_request", "sid has 33 characters");
  await channel.refused("session.open", { sid: "no spaces!", mode: "url" }, "bad_request", "sid has other characters");
  await channel.refused("session.open", { sid: newSid(), mode: 7 }, "bad_request", "mode is a number");
  await channel.refused("volume", { level: 101 }, "bad_request", "level is over 100");
  await channel.refused("volume", { level: "loud" }, "bad_request", "level is text");
  // With nothing playing, a receiver may notice that first.
  await channel.refused("seek", {}, ["bad_request", "no_session"], "position is missing");
  const sid = await sender.open(channel);
  await channel.refused("media.load", { sid }, "bad_request", "neither url nor file");
  await channel.refused("media.load", { sid, ...URL_CAST, file: { id: 1, name: "a", size: 1 } }, "bad_request", "both url and file");
  await channel.refused("media.load", { sid, url: 7 }, "bad_request", "url is a number");
  for (const plain of [P.encode({ type: "ping" }), P.encode("ping"), P.unhex("a2647479706564"), new Uint8Array(0)]) channel.sendPlain(plain);
  await channel.ok("ping");
});

test("message.order", "10.1", "Requests are handled in order, and a load does not hold back what comes after it", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const sid = await sender.open(channel);
  const ids = [channel.id(), channel.id(), channel.id()];
  channel.send("media.load", { sid, ...URL_CAST }, { id: ids[0] });
  channel.send("ping", {}, { id: ids[1] });
  channel.send("status.get", {}, { id: ids[2] });
  for (const id of ids) await channel.answer(id, `request ${id}`, 3000);
  const order = channel.inbox.history.map((h) => h.item.re).filter((re) => re !== undefined && ids.includes(re));
  equal(order, ids, "the order of the answers");
  equal(channel.inbox.history.find((h) => h.item.re === ids[2])!.item.type, "status", "the answer to status.get");
});

test("message.answer-before-status", "10.1", "The answer to a request comes before the status that shows its effect", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const sid = await sender.cast(channel);
  for (const [type, body, fits] of [
    ["pause", { sid }, (b: Body) => b["state"] === "paused"],
    ["volume", { level: 17 }, (b: Body) => b["volume"].level === 17],
  ] as [string, Body, (b: Body) => boolean][]) {
    channel.inbox.clear();
    const answer = await channel.ok(type, body);
    const id = answer.seq;
    if (type === "pause") await rig.player("paused", { position: 1000 });
    const status = await channel.status(fits, `the effect of ${type}`);
    check(status.seq > id, `the status with the effect of ${type} came before its answer`, "ok first", `status with seq ${status.seq}, ok with ${id}`);
  }
});

// ---------------------------------------------------------------- sessions

test("session.url", "11", "A URL cast: open, load, play, with a status for each step", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const sid = newSid();
  await channel.ok("session.open", { sid, mode: "url", title: "Film night" });
  const open = await rig.order("open");
  equal(open["mode"], "url", "mode of the player's order open");
  const connecting = await channel.status((b) => b["state"] === "connecting", "state connecting");
  equal(connecting.body["session"], { sid, mode: "url", owner: { id: sender.id, name: sender.name } }, "session");
  const load = { sid, ...URL_CAST, title: "Film", poster: "https://media.example/p.jpg?token=x", startAt: 90_000, paused: false };
  await channel.ok("media.load", load);
  const order = await rig.order("load");
  equal({ url: order["url"], mime: order["mime"], startAt: order["startAt"] }, { url: load.url, mime: load.mime, startAt: load.startAt }, "the player's order load");
  await channel.status((b) => b["state"] === "loading", "state loading");
  await rig.player("playing", { position: 90_000, duration: 600_000, seekable: true, live: false });
  const playing = await channel.status((b) => b["state"] === "playing", "state playing");
  equal(playing.body["media"], { title: "Film", mime: "video/mp4", duration: 600_000, live: false, seekable: true }, "media");
  check(playing.body["media"].position >= 90_000 && playing.body["media"].position < 95_000, "position is wrong", "about 90000", playing.body["media"].position);
  check(playing.body["rev"] > connecting.body["rev"], "rev did not go up", `more than ${connecting.body["rev"]}`, playing.body["rev"]);
});

test("session.private-addresses", "10.5", "status has no media URL, and the poster only for the owner", {}, async (rig) => {
  const { sender, channel } = await rig.paired("Ada");
  const { channel: other } = await rig.paired("Bo");
  const poster = "https://media.example/p.jpg?token=secret";
  await sender.cast(channel, { poster, url: "https://media.example/film.mp4?token=secret" });
  equal((await channel.request("status.get")).body["media"].poster, poster, "poster for the owner");
  equal((await other.request("status.get")).body["media"].poster, undefined, "poster for someone else");
  for (const c of [channel, other])
    for (const { item } of c.inbox.history)
      check(!JSON.stringify(P.toJson(item.body)).includes("film.mp4"), `${item.type} has the media URL`, "no URL", describeMessage(item));
});

test("session.every-sender-sees", "10.5", "Every approved sender gets every status, and rev goes up", {}, async (rig) => {
  const { sender, channel } = await rig.paired("Ada");
  const { channel: other } = await rig.paired("Bo");
  await sender.cast(channel);
  await other.status((b) => b["state"] === "playing", "state playing");
  await other.ok("volume", { level: 33, muted: true });
  equal((await channel.status((b) => b["volume"].level === 33, "level 33")).body["volume"], { level: 33, muted: true }, "volume");
  for (const c of [channel, other]) {
    const revs = c.inbox.history.filter((h) => h.item.type === "status").map((h) => h.item.body["rev"] as number);
    check(revs.every((r, i) => i === 0 || r >= revs[i - 1]!) && new Set(revs).size > 2, "rev does not go up", "numbers that rise with every change", revs);
  }
});

test("session.modes", "11", "An unknown mode, and one the receiver does not have, is not_supported", { caps: { modes: ["url"], mime: ["video/mp4"] } }, async (rig) => {
  const { channel } = await rig.paired();
  await channel.refused("session.open", { sid: newSid(), mode: "later" }, "not_supported", "the mode is unknown");
  await channel.refused("session.open", { sid: newSid(), mode: "mirror" }, "not_supported", "the receiver does not mirror");
  await channel.refused("volume", { level: 3 }, "not_supported", "caps does not have volume");
});

test("session.schemes", "11", "Only http and https are loaded", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const sid = await sender.open(channel);
  for (const url of ["file:///etc/passwd", "ftp://media.example/a.mp4", "javascript:alert(1)", "data:text/plain,x", "rtsp://media.example/a", "nonsense"])
    await channel.refused("media.load", { sid, url }, null, `the address is ${url}`);
  await channel.refused("media.load", { sid, ...URL_CAST, poster: "file:///etc/passwd" }, null, "the poster is a file address");
  await rig.noOrder("load", 300);
});

test("session.format", "15", "A mime type that the receiver does not have is refused with format", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const sid = await sender.open(channel);
  await channel.refused("media.load", { sid, url: "https://media.example/a.xyz", mime: "video/x-later" }, "format", "the receiver's caps do not have the type");
  await channel.ok("media.load", { sid, ...URL_CAST });
});

test("session.busy", "11", "Someone else's running session is busy, with the owner's name", {}, async (rig) => {
  const { sender, channel } = await rig.paired("Ada");
  const { channel: other } = await rig.paired("Bo");
  const sid = await sender.cast(channel);
  equal((await other.refused("session.open", { sid: newSid(), mode: "url" }, "busy", "Ada is casting"))["owner"], "Ada", "owner");
  for (const [type, body] of [
    ["media.load", { sid, ...URL_CAST }],
    ["session.close", { sid, reason: "done" }],
    ["rtc.offer", { sid, gen: 1, sdp: "v=0" }],
  ] as [string, Body][])
    equal((await other.refused(type, body, "busy", "only the owner may do this"))["owner"], "Ada", "owner");
  await other.refused("media.load", { sid: newSid(), ...URL_CAST }, "no_session", "sid is checked before the owner");
});

test("session.takeover", "11", "A takeover names the session it replaces, and the old owner is told", {}, async (rig) => {
  const { sender, channel } = await rig.paired("Ada");
  const { channel: other } = await rig.paired("Bo");
  const sid = await sender.cast(channel);
  equal((await other.refused("session.open", { sid: newSid(), mode: "url", takeover: newSid() }, "busy", "takeover names another session"))["owner"], "Ada", "owner");
  const mine = newSid();
  await other.ok("session.open", { sid: mine, mode: "url", takeover: sid });
  equal((await channel.next("session.close")).body, { sid, reason: "replaced" }, "session.close for the old owner");
  const status = await channel.status((b) => b["session"]?.sid === mine, "the new session");
  equal(status.body["session"].owner.name, "Bo", "the owner of the new session");
  await channel.refused("media.load", { sid, ...URL_CAST }, "no_session", "the session was replaced");
});

test("session.takeover-of-nothing", "11", "takeover is ignored when nothing is running", {}, async (rig) => {
  const { channel } = await rig.paired();
  await channel.ok("session.open", { sid: newSid(), mode: "url", takeover: newSid() });
});

test("session.same-again", "11", "Opening the session it already has is ok and changes nothing", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const sid = await sender.cast(channel);
  await channel.ok("session.open", { sid, mode: "url" });
  await rig.noEvent("player", 300, (e) => e["order"] === "open" || e["order"] === "close");
  equal((await channel.request("status.get")).body["state"], "playing", "state");
});

test("session.own-replaced", "11", "A sender's new session replaces its own old one without asking", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  await sender.cast(channel);
  const sid = newSid();
  await channel.ok("session.open", { sid, mode: "url" });
  await channel.status((b) => b["session"]?.sid === sid, "the new session");
});

test("session.remote-control", "11", "Any approved sender can pause, play, seek, set the volume and stop", {}, async (rig) => {
  const { sender, channel } = await rig.paired("Ada");
  const { channel: other } = await rig.paired("Bo");
  const sid = await sender.cast(channel);
  await other.ok("pause", { sid });
  await rig.order("pause");
  await rig.player("paused", { position: 5000 });
  await channel.status((b) => b["state"] === "paused", "state paused");
  await other.ok("seek", { position: 60_000 });
  equal((await rig.order("seek"))["position"], 60_000, "position of the player's order seek");
  await other.ok("play", {});
  await rig.order("play");
  await other.ok("volume", { level: 12 });
  equal((await rig.order("volume"))["level"], 12, "level of the player's order volume");
  await other.refused("pause", { sid: newSid() }, "no_session", "sid is not the current session");
  await other.ok("stop", {});
  await rig.order("close");
  equal((await channel.next("session.close")).body, { sid, reason: "stopped" }, "session.close for the owner");
  await other.status((b) => b["state"] === "idle", "state idle");
});

test("session.set-not-toggle", "11", "play and pause set a state, and are ok when it is already so", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  await sender.cast(channel);
  await channel.ok("play");
  await channel.ok("play");
  await rig.noOrder("pause", 200);
  await channel.ok("pause");
  await rig.player("paused", { position: 100 });
  await channel.ok("pause");
  equal((await channel.request("status.get")).body["state"], "paused", "state after two pause");
});

test("session.nothing-playing", "11", "play, pause, seek and stop with nothing playing are no_session", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  for (const [type, body] of [["play", {}], ["pause", {}], ["seek", { position: 1 }], ["stop", {}]] as [string, Body][])
    await channel.refused(type, body, "no_session", "nothing is playing");
  await sender.open(channel);
  await channel.refused("play", {}, "no_session", "the session has no media yet");
});

test("session.live", "15", "seek on a live stream is not_supported", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  await sender.open(channel);
  const sid = (await channel.request("status.get")).body["session"].sid;
  await channel.ok("media.load", { sid, ...URL_CAST });
  await rig.player("playing", { position: 0, live: true, seekable: false });
  await channel.status((b) => b["media"]?.live === true, "live media");
  await channel.refused("seek", { position: 1000 }, "not_supported", "the stream is live");
});

test("session.paused-while-loading", "11", "A pause while loading holds once there is something to pause", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const sid = await sender.open(channel);
  await channel.ok("media.load", { sid, ...URL_CAST });
  await rig.order("load");
  await rig.player("loading");
  await channel.ok("pause");
  await rig.player("playing", { position: 0, duration: 1000, seekable: true, live: false });
  await sleep(300);
  const orders = rig.events("player").map((e) => e["order"]).filter((o) => o === "play" || o === "pause");
  equal(orders.at(-1), "pause", "the player's last order of play and pause");
});

test("session.load-again", "11", "The owner can load something else in the same session", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const sid = await sender.cast(channel);
  await channel.ok("media.load", { sid, url: "http://media.example/second.mp4", title: "Second" });
  equal((await rig.order("load"))["url"], "http://media.example/second.mp4", "url of the player's order load");
  await channel.status((b) => b["state"] === "loading" && b["session"].sid === sid, "state loading in the same session");
});

test("session.receiver-ends", "11", "Ending it on the receiver tells the owner, reason receiver", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const sid = await sender.cast(channel);
  const again = await sender.reconnect();
  await rig.do("receiver.end");
  for (const c of [channel, again]) equal((await c.next("session.close")).body, { sid, reason: "receiver" }, "session.close on each channel of the owner");
  await channel.status((b) => b["state"] === "idle", "state idle");
  await channel.ok("ping");
});

test("session.owner-closes", "11", "An owner who closes the session itself gets no session.close back", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const sid = await sender.cast(channel);
  await channel.ok("session.close", { sid, reason: "done" });
  await rig.order("close");
  await channel.status((b) => b["state"] === "idle", "state idle");
  await channel.inbox.none((m) => m.type === "session.close", "session.close", 300);
});

test("session.ended", "11", "ended lasts 3 seconds, during which anyone may open without takeover", {}, async (rig) => {
  const { sender, channel } = await rig.paired("Ada");
  const { sender: bo, channel: other } = await rig.paired("Bo");
  const sid = await sender.cast(channel);
  await rig.player("ended", { position: 600_000 });
  await channel.status((b) => b["state"] === "ended", "state ended");
  const from = performance.now();
  await channel.refused("play", {}, "no_session", "the media has ended");
  equal((await channel.next("session.close", "session.close", 6000)).body, { sid, reason: "ended" }, "session.close");
  const after = (performance.now() - from) / 1000;
  check(after > 2.5 && after < 4.5, "the session closed at the wrong time", "3 s after ended", `${after.toFixed(1)} s`);
  await channel.status((b) => b["state"] === "idle", "state idle");
  await sender.cast(channel);
  await rig.player("ended", { position: 600_000 });
  await other.status((b) => b["state"] === "ended", "state ended");
  await bo.open(other);
}, { timeout: 30_000 });

test("session.error", "11", "An error is shown for 10 seconds, and the owner can load again in that time", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const sid = await sender.cast(channel);
  const error = { code: "load_failed", message: "404" };
  await rig.player("error", { error });
  equal((await channel.status((b) => b["state"] === "error", "state error")).body["error"]["code"], "load_failed", "the error code");
  await channel.ok("media.load", { sid, ...URL_CAST });
  await rig.player("playing", { position: 0, duration: 1000, seekable: true, live: false });
  await rig.player("error", { error });
  const from = performance.now();
  equal((await channel.next("session.close", "session.close", 14_000)).body, { sid, reason: "error" }, "session.close");
  const after = (performance.now() - from) / 1000;
  check(after > 9 && after < 12, "the session closed at the wrong time", "10 s after the error", `${after.toFixed(1)} s`);
}, { timeout: 40_000 });

test("session.nothing-loaded", "11", "A session without media.load or rtc.offer times out after 30 seconds", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const from = performance.now();
  const sid = await sender.open(channel);
  equal((await channel.next("session.close", "session.close", 36_000)).body, { sid, reason: "timeout" }, "session.close");
  const after = (performance.now() - from) / 1000;
  check(after > 28.5, "the session timed out too early", "30 s", `${after.toFixed(1)} s`);
}, { timeout: 50_000 });

test("session.owner-leaves", "11", "A URL cast goes on when its owner leaves, who still owns it on another channel", {}, async (rig) => {
  const { sender, channel } = await rig.paired("Ada");
  const { channel: other } = await rig.paired("Bo");
  const sid = await sender.cast(channel);
  channel.send("bye", { reason: "done" });
  sender.leave();
  await sleep(500);
  const status = (await other.request("status.get")).body;
  equal([status["state"], status["session"].sid], ["playing", sid], "the session after its owner left");
  sender.join();
  const again = await sender.reconnect();
  await again.ok("media.load", { sid, url: "https://media.example/next.mp4" });
});

test("session.still-sending", "10.5", "status comes at least every 10 seconds while something plays", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  await sender.cast(channel);
  channel.inbox.clear();
  await channel.next("status", "a status with nothing new", 10_800);
}, { timeout: 30_000 });

// ---------------------------------------------------------------- WebRTC and file casts

const SDP = "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n";
const candidate = (n: number): string => `candidate:${n} 1 udp 2130706431 192.168.1.20 ${50_000 + n} typ host`;

/** One round of offer and answer. */
async function offer(rig: ReceiverRig, channel: Channel, sid: string, gen: number): Promise<void> {
  const id = channel.id();
  channel.send("rtc.offer", { sid, gen, sdp: SDP }, { id });
  const order = await rig.order("rtc.offer");
  equal({ gen: order["gen"], sdp: order["sdp"] }, { gen, sdp: SDP }, "the player's order rtc.offer");
  await rig.do("receiver.rtc_answer", { gen, sdp: `answer ${gen}` });
  const answer = await channel.answer(id, `rtc.offer ${gen}`);
  equal([answer.type, answer.body], ["rtc.answer", { sid, gen, sdp: `answer ${gen}` }], "the answer to rtc.offer");
}
const ice = (channel: Channel, sid: string, gen: number, n: number): void => channel.send("rtc.ice", { sid, gen, candidate: candidate(n), mid: "0", mline: 0 });

test("rtc.generations", "12", "Offers are answered with their gen, a gen that does not rise is refused, and old candidates are dropped", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const sid = await sender.open(channel, "mirror");
  await offer(rig, channel, sid, 1);
  ice(channel, sid, 1, 1);
  equal((await rig.order("rtc.ice"))["candidate"], candidate(1), "the candidate");
  await channel.refused("rtc.offer", { sid, gen: 1, sdp: SDP }, "bad_request", "gen is not higher than the last");
  await offer(rig, channel, sid, 2);
  ice(channel, sid, 1, 2);
  await rig.noOrder("rtc.ice", 300);
  ice(channel, sid, 2, 3);
  equal((await rig.order("rtc.ice"))["candidate"], candidate(3), "the candidate");
  await channel.refused("rtc.offer", { sid, gen: 1, sdp: SDP }, "bad_request", "gen is lower than the last");
});

test("rtc.early-candidates", "12", "Candidates that come before the offer they belong to are kept until it does", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const sid = await sender.open(channel, "mirror");
  for (const gen of [1, 2]) {
    ice(channel, sid, gen, gen);
    await rig.noOrder("rtc.ice", 300);
    await offer(rig, channel, sid, gen);
    equal((await rig.order("rtc.ice"))["candidate"], candidate(gen), `the candidate that came before offer ${gen}`);
  }
});

test("rtc.owner-only", "11", "Only the owner's WebRTC messages count", {}, async (rig) => {
  const { sender, channel } = await rig.paired("Ada");
  const { channel: other } = await rig.paired("Bo");
  const sid = await sender.open(channel, "mirror");
  await other.refused("rtc.offer", { sid, gen: 1, sdp: SDP }, "busy", "only the owner may offer");
  await channel.refused("rtc.offer", { sid: newSid(), gen: 1, sdp: SDP }, "no_session", "sid is not the current session");
  channel.send("rtc.offer", { sid, gen: 1, sdp: SDP }, { id: channel.id() });
  await rig.order("rtc.offer");
  other.send("rtc.ice", { sid, gen: 1, candidate: candidate(1) });
  await rig.noOrder("rtc.ice", 300);
  await other.ok("ping");
});

test("rtc.mirror-controls", "11", "play, pause and seek on a mirror are not_supported, and stop works", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const sid = await sender.open(channel, "mirror");
  const id = channel.id();
  channel.send("rtc.offer", { sid, gen: 1, sdp: SDP }, { id });
  await rig.order("rtc.offer");
  await rig.do("receiver.rtc_answer", { gen: 1, sdp: SDP });
  await channel.answer(id, "rtc.offer");
  await rig.player("playing");
  await channel.status((b) => b["state"] === "playing", "state playing");
  await channel.refused("pause", {}, "not_supported", "it is a mirror");
  await channel.refused("play", {}, "not_supported", "it is a mirror");
  await channel.refused("seek", { position: 1 }, "not_supported", "it is a mirror");
  await channel.ok("stop", { sid });
});

test("rtc.right-channel", "12", "The answer goes to the channel that brought the offer", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const second = await sender.reconnect();
  const sid = await sender.open(channel, "mirror");
  const id = second.id();
  second.send("rtc.offer", { sid, gen: 1, sdp: SDP }, { id });
  await rig.order("rtc.offer");
  await rig.do("receiver.rtc_answer", { gen: 1, sdp: SDP });
  equal((await second.answer(id, "rtc.offer")).type, "rtc.answer", "the answer");
  equal(channel.inbox.count((m) => m.type === "rtc.answer"), 0, "how many answers came on the other channel");
});

test("file.load", "13", "A file cast: media.load with file, before or after the WebRTC offer", {}, async (rig) => {
  const { sender, channel } = await rig.paired();
  const sid = await sender.open(channel, "file");
  const file = { id: 1, name: "Holiday.mp4", size: 5_368_709_120 };
  await channel.ok("media.load", { sid, file, mime: "video/mp4" });
  equal((await rig.order("load"))["file"], file, "file of the player's order load");
  channel.send("rtc.offer", { sid, gen: 1, sdp: SDP }, { id: channel.id() });
  await rig.order("rtc.offer");
  await channel.status((b) => b["session"]?.mode === "file", "mode file");
  await channel.ok("media.load", { sid, file: { ...file, id: 2 }, mime: "video/mp4" });
  equal((await rig.order("load"))["file"].id, 2, "the id of the second file");
});

// ---------------------------------------------------------------- direct connections

test("direct.pair", "6", "A sender on the network connects without the relay", { direct: true }, async (rig) => {
  const line = await rig.direct();
  check(rig.link.direct.length === 0 || rig.link.direct.some((a) => a.endsWith(`:${rig.port}`)), "the link has another port than the one the receiver listens on", `:${rig.port}`, rig.link.direct);
  const sender = rig.sender();
  sender.transmit = line.send;
  const channel = await sender.viaLink();
  await sender.greet(channel);
  await rig.approve(sender, true);
  await sender.accepted(channel, true);
  equal(channel.lastSocket, line.socket, "the way the receiver answered");
  line.ws.send("ping");
  equal(await line.texts.next(() => true, "pong", 3000), "pong", "the answer to ping");
});

test("direct.no-relay", "8.1", "Without a relay the receiver still offers a link and a code, which work on the network", { direct: true, offline: true }, async (rig) => {
  equal(rig.link.relay, null, "the relay in the link");
  check(rig.link.direct.length > 0, "a link without a relay has no direct address", "a", rig.link.direct);
  equal(rig.code?.public.length, 2, "the length of the public half");
  const line = await rig.direct();
  const sender = rig.sender();
  sender.transmit = line.send;
  await sender.greet(await sender.viaCode(rig.code!));
  await rig.event("approval");
});

test("direct.no-relay-envelopes", "4", "relay.* envelopes on a direct connection are ignored", { direct: true }, async (rig) => {
  const line = await rig.direct();
  const sender = rig.sender();
  sender.transmit = line.send;
  line.send(P.encode({ v: 1, from: "relay", to: rig.deviceId, type: "relay.challenge", seq: 0, body: P.encode({ nonce: P.random(32), host: "x", time: 1, proto: [1] }) }));
  await sleep(200);
  await sender.greet(await sender.viaLink());
});

test("direct.moves", "9.5", "A channel can move between sockets: the receiver answers where the last good message came from", { direct: true }, async (rig) => {
  const { sender, channel } = await rig.paired();
  const line = await rig.direct();
  sender.send("bye", channel.ch, { reason: "done" }, { seq: 9 });
  const relay = channel.lastSocket;
  sender.transmit = line.send;
  await channel.ok("ping");
  equal(channel.lastSocket, line.socket, "the way the answer came after a message on the direct connection");
  const forged = P.decodeEnvelope(channel.frame("ping", {}, {}, 9000));
  rig.relay.send(P.encode({ ...forged, body: P.random(50) } as never));
  await channel.ok("ping");
  equal(channel.lastSocket, line.socket, "the way the answer came after a forged message through the relay");
  sender.transmit = (raw) => rig.relay.send(raw);
  await channel.ok("ping");
  equal(channel.lastSocket, relay, "the way the answer came after a message through the relay");
});

export const receiverTests: readonly Test<ClientEnv>[] = T;
