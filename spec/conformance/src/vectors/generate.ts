import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import draft from "./cpace-draft-21.json";
import { difference } from "../harness/match.ts";
import * as P from "../protocol/index.ts";
import { FUNCTIONS } from "./functions.ts";
import type { VectorCase, VectorFile } from "./types.ts";

const fixed = (label: string, length = 32): P.Bytes => sha512(P.utf8(`contrail test vector: ${label}`)).slice(0, length);
const h = P.hex;

function file(fn: string, build: (add: Adder) => void, source?: string): VectorFile {
  const cases: VectorCase[] = [];
  const run = FUNCTIONS[fn]!;
  build({
    ok(name, input, expect) {
      const answer = run(input);
      if (expect) {
        const wrong = difference(expect, answer);
        if (wrong) throw new Error(`${fn}, "${name}": ${wrong}`);
      }
      cases.push({ name, in: input, out: expect && Object.keys(expect).length > 0 ? expect : answer });
    },
    fails(name, input) {
      let answer: unknown;
      try {
        answer = run(input);
      } catch {
        cases.push({ name, in: input, error: true });
        return;
      }
      throw new Error(`${fn}, "${name}" should fail but gave ${JSON.stringify(answer)}`);
    },
  });
  const names = new Set(cases.map((c) => c.name));
  if (names.size !== cases.length) throw new Error(`${fn}: two cases have the same name`);
  return { do: fn, ...(source === undefined ? {} : { source }), cases };
}

interface Adder {
  /** With `expect`, those fields are checked here and are all that a client has to match. */
  ok(name: string, input: Record<string, unknown>, expect?: Record<string, unknown>): void;
  fails(name: string, input: Record<string, unknown>): void;
}

const alice = P.identityFrom(fixed("sender identity"), fixed("sender static"));
const tv = P.identityFrom(fixed("receiver identity"), fixed("receiver static"));
const ch = fixed("channel", 16);
const secret = fixed("pairing secret", 16);

const raw = (...parts: (string | P.Bytes)[]): string => parts.map((p) => (typeof p === "string" ? p : h(p))).join("");
const text = (s: string): string => h(P.encode(s));

/** A CBOR map from already encoded values, in the order given. */
const rawMap = (...pairs: [string, string][]): string => raw((0xa0 + pairs.length).toString(16), ...pairs.flat());

function identity(): VectorFile {
  return file("identity", ({ ok, fails }) => {
    const seedAndKey = (idSeed: P.Bytes, staticKey: P.Bytes) => ({ idSeed: h(idSeed), staticKey: h(staticKey) });
    ok("a sender", seedAndKey(alice.idSeed, alice.staticKey));
    ok("a receiver", seedAndKey(tv.idSeed, tv.staticKey));
    ok(
      "the first key of RFC 8032, section 7.1, and Alice's key of RFC 7748, section 6.1",
      {
        idSeed: "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
        staticKey: "77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a",
      },
      {
        idk: "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
        xpk: "8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a",
      },
    );
    ok("all zero private keys", { idSeed: "00".repeat(32), staticKey: "00".repeat(32) });
    ok("all one bits in the static key, which X25519 clamps", { idSeed: h(fixed("clamp")), staticKey: "ff".repeat(32) });
    fails("an identity seed of 31 bytes", { idSeed: "11".repeat(31), staticKey: "22".repeat(32) });
    fails("an identity seed of 33 bytes", { idSeed: "11".repeat(33), staticKey: "22".repeat(32) });
    fails("a static key of 31 bytes", { idSeed: "11".repeat(32), staticKey: "22".repeat(31) });
    fails("an empty static key", { idSeed: "11".repeat(32), staticKey: "" });
  });
}

const Point = ed25519.Point;
const reduce = (n: bigint) => ((n % P.L) + P.L) % P.L;
const challenge = (r: P.Bytes, a: P.Bytes, m: P.Bytes) => P.littleEndian(sha512(P.concat(r, a, m)));

function verifyProof(): VectorFile {
  return file("verify_proof", ({ ok }) => {
    const check = (name: string, idk: P.Bytes, xpk: P.Bytes, proof: P.Bytes, valid: boolean) =>
      ok(name, { idk: h(idk), xpk: h(xpk), proof: h(proof) }, { valid });
    const { idk, xpk, proof, idSeed } = alice;
    const flip = (bytes: P.Bytes, bit: number) => bytes.map((b, i) => (i === bit >> 3 ? b ^ (1 << (bit & 7)) : b));

    check("a sender's own proof", idk, xpk, proof, true);
    check("a receiver's own proof", tv.idk, tv.xpk, tv.proof, true);
    check("someone else's identity key", tv.idk, xpk, proof, false);
    check("someone else's static key", idk, tv.xpk, proof, false);
    check("one bit wrong in the first half", idk, xpk, flip(proof, 5), false);
    check("one bit wrong in the second half", idk, xpk, flip(proof, 256 + 5), false);
    check("one bit wrong in the static key", idk, flip(xpk, 9), proof, false);
    check("a proof of zeros", idk, xpk, new Uint8Array(64), false);
    check("a signature over the bare static key", idk, xpk, P.sign(idSeed, xpk), false);
    check("a signature over the label and key without the array", idk, xpk, P.sign(idSeed, P.concat(P.utf8("contrail static key v1"), xpk)), false);
    check("a signature under another label", idk, xpk, P.sign(idSeed, P.encode(["contrail static key v2", xpk])), false);

    const s = P.littleEndian(proof.subarray(32));
    check("S with the group order added, which is the same signature not canonically encoded", idk, xpk, P.concat(proof.subarray(0, 32), P.toLittleEndian(s + P.L)), false);

    // R is the identity, so the signature needs no nonce, and R has a second encoding.
    const scalar = P.littleEndian(ed25519.utils.getExtendedPublicKey(idSeed).head.map((b, i) => (i === 0 ? b & 248 : i === 31 ? (b & 127) | 64 : b)));
    const identityTwice = P.toLittleEndian(2n ** 255n - 19n + 1n);
    const k = challenge(identityTwice, idk, P.proofInput(xpk));
    check("R not canonically encoded", idk, xpk, P.concat(identityTwice, P.toLittleEndian(reduce(k * scalar))), false);

    // For a small-order key, R = identity and S = 0 verify in a lenient library as
    // soon as the hash is a multiple of 8, so look for a static key that makes it one.
    const smallOrder: [string, string][] = [
      ["the identity", "0100000000000000000000000000000000000000000000000000000000000000"],
      ["the point of order 2", "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"],
      ["a point of order 4", "0000000000000000000000000000000000000000000000000000000000000000"],
      ["the other point of order 4", "0000000000000000000000000000000000000000000000000000000000000080"],
      ["a point of order 8", "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05"],
      ["a second point of order 8", "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85"],
      ["a third point of order 8", "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a"],
      ["a fourth point of order 8", "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa"],
      ["the identity, not canonically encoded", "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"],
      ["the identity with the sign bit set", "0100000000000000000000000000000000000000000000000000000000000080"],
      ["a point of order 4, not canonically encoded", "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"],
      ["the other point of order 4, not canonically encoded", "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"],
    ];
    const forged = P.concat(Point.ZERO.toBytes(), new Uint8Array(32));
    for (const [what, encoded] of smallOrder) {
      const key = P.unhex(encoded);
      let n = 0;
      let statik: P.Bytes;
      do statik = fixed(`static key for a small-order identity ${n++}`);
      while (challenge(forged.subarray(0, 32), key, P.proofInput(statik)) % 8n !== 0n);
      check(`${what} as identity key, with a signature that lenient libraries accept`, key, statik, forged, false);
    }
    check("an identity key that is not on the curve", P.unhex(`02${"00".repeat(31)}`), xpk, proof, false);
  });
}

function relayAuth(): VectorFile {
  return file("relay_auth", ({ ok }) => {
    const nonce = fixed("relay nonce");
    const base = { idSeed: h(alice.idSeed), host: "contrail.sh", room: tv.deviceId, role: "sender", nonce: h(nonce) };
    ok("a sender", base);
    ok("a receiver, in its own room", { ...base, idSeed: h(tv.idSeed), role: "receiver" });
    ok("a host value with a port", { ...base, host: "192.168.1.5:8080" });
    ok("an IPv6 host value", { ...base, host: "[::1]:8080" });
    ok("another nonce", { ...base, nonce: "00".repeat(32) });
  });
}

interface EnvelopeFields {
  v?: number;
  from?: string;
  to?: string;
  type?: string;
  seq?: number;
  ch?: P.Bytes | undefined;
  body?: P.Bytes;
}
const sample = (over: EnvelopeFields & Record<string, unknown> = {}) => ({
  v: 1,
  from: alice.deviceId,
  to: tv.deviceId,
  type: "msg",
  seq: 0,
  ch,
  body: P.unhex("a0"),
  ...over,
});

function envelopeEncode(): VectorFile {
  return file("envelope.encode", ({ ok }) => {
    const enc = (name: string, over: EnvelopeFields & Record<string, unknown>) => ok(name, { envelope: P.toJson(sample(over)) as object });
    enc("a message", {});
    enc("the largest seq in one byte", { seq: 23 });
    enc("the smallest seq that takes two bytes", { seq: 24 });
    enc("the largest seq that takes two bytes", { seq: 255 });
    enc("the smallest seq that takes three bytes", { seq: 256 });
    enc("the largest seq that takes three bytes", { seq: 65_535 });
    enc("the smallest seq that takes five bytes", { seq: 65_536 });
    enc("the largest seq that takes five bytes", { seq: 4_294_967_295 });
    enc("the smallest seq that takes nine bytes", { seq: 4_294_967_296 });
    enc("the largest seq that JSON holds exactly", { seq: Number.MAX_SAFE_INTEGER });
    enc("an empty body", { body: new Uint8Array(0) });
    enc("a body of 23 bytes", { body: fixed("body", 23) });
    enc("a body of 24 bytes", { body: fixed("body", 24) });
    enc("a body of 256 bytes", { body: P.concat(fixed("a", 64), fixed("b", 64), fixed("c", 64), fixed("d", 64)) });
    enc("a handshake message", { type: "hs.1", body: P.encode({ n: fixed("n", 48), p: "qr" }) });
    enc("to the relay, without a channel", { to: "relay", type: "relay.token", seq: 7, ch: undefined, body: P.encode({}) });
    enc("a type that takes a two byte head", { type: "a.type.from.a.later.version" });
    enc("version 2, which only a bye may answer", { v: 2, type: "msg" });
  });
}

function envelopeDecode(): VectorFile {
  return file("envelope.decode", ({ ok, fails }) => {
    const good = sample();
    const canonical = P.encode(good);
    const json = P.toJson(good) as Record<string, unknown>;
    const field = (key: string, value: P.Value | string): [string, string] => [text(key), typeof value === "string" ? value : h(P.encode(value))];
    const fields: [string, string][] = [
      field("v", h(P.encode(1))),
      field("ch", h(P.encode(ch))),
      field("to", text(tv.deviceId)),
      field("seq", h(P.encode(0))),
      field("body", h(P.encode(good.body))),
      field("from", text(alice.deviceId)),
      field("type", text("msg")),
    ];
    if (rawMap(...fields) !== h(canonical)) throw new Error("the hand-made envelope is not canonical");
    const without = (key: string) => fields.filter(([k]) => k !== text(key));
    const swap = (key: string, value: string) => fields.map(([k, v]): [string, string] => [k, k === text(key) ? value : v]);
    const accept = (name: string, bytes: string, envelope: unknown = json) => ok(name, { bytes }, { envelope });
    const refuse = (name: string, bytes: string) => fails(name, { bytes });

    accept("deterministic encoding", h(canonical));
    accept("keys in another order", rawMap(...[...fields].reverse()));
    accept("a seq in more bytes than it needs", rawMap(...swap("seq", "1b0000000000000000")));
    accept("a length in more bytes than it needs", rawMap(...swap("to", raw("7a00000014", P.utf8(tv.deviceId)))));
    accept("a map header in more bytes than it needs", raw("b807", rawMap(...fields).slice(2)));
    accept("a large seq", rawMap(...swap("seq", "1b001fffffffffffff")), { ...json, seq: Number.MAX_SAFE_INTEGER });
    accept("no channel, as on relay.* envelopes", rawMap(...without("ch").map(([k, v]): [string, string] => (k === text("type") ? [k, text("relay.peer")] : k === text("from") ? [k, text("relay")] : [k, v]))), {
      v: 1,
      from: "relay",
      to: tv.deviceId,
      type: "relay.peer",
      seq: 0,
      body: { $bytes: "a0" },
    });
    accept("a type from the future", rawMap(...swap("type", text("later.type"))), { ...json, type: "later.type" });
    accept("a version from the future", rawMap(...swap("v", "02")), { ...json, v: 2 });
    accept("an unknown field that is a map", rawMap(...fields, field("zz", { deep: [1, { a: null }, true] })));
    accept("an unknown field that is a negative number", rawMap(...fields, field("zz", h(P.encode(-500)))));
    accept("an unknown field that is null", rawMap(...fields, field("zz", "f6")));
    accept("an unknown field that is a floating point number", rawMap(...fields, field("zz", "fb3ff8000000000000")));
    accept("an unknown field that is a half precision number", rawMap(...fields, field("zz", "f93e00")));
    accept("an unknown field that is undefined, a simple value", rawMap(...fields, field("zz", "f7")));
    accept("an unknown field that has a tag", rawMap(...fields, field("zz", "c11a514b67b0")));
    accept("an unknown field that is a 64-bit integer", rawMap(...fields, field("zz", "1bffffffffffffffff")));

    refuse("nothing at all", "");
    refuse("not a map", h(P.encode([1, 2])));
    refuse("a byte missing at the end", h(canonical.subarray(0, -1)));
    refuse("a byte too many", raw(canonical, "00"));
    refuse("two envelopes in one", raw(canonical, canonical));
    refuse("a key that is there twice", raw("a8", rawMap(...fields).slice(2), text("seq"), "01"));
    refuse("a key that is there twice, spelled in different lengths", raw("a8", rawMap(...fields).slice(2), "7803736571", "00"));
    refuse("an unknown key that is there twice", rawMap(...fields, field("zz", h(P.encode(1))), field("zz", h(P.encode(2)))));
    refuse("a key that is there twice inside an unknown field", rawMap(...fields, field("zz", raw("a2", text("a"), "01", text("a"), "01"))));
    refuse("a key that is a number", rawMap(...fields, ["01", "00"]));
    refuse("a key that is a map, inside an unknown field", rawMap(...fields, field("zz", raw("a1", "a0", "00"))));
    refuse("an indefinite length map", raw("bf", rawMap(...fields).slice(2), "ff"));
    refuse("an indefinite length body", rawMap(...swap("body", "5f41a0ff")));
    refuse("an indefinite length type", rawMap(...swap("type", "7f636d7367ff")));
    refuse("a reserved length", rawMap(...swap("seq", "1c00")));
    refuse("a length that goes past the end", rawMap(...swap("body", "5bffffffffffffffff")));
    refuse("text that is not UTF-8", rawMap(...swap("type", "63ff7367")));
    refuse("text with half of a surrogate pair", rawMap(...swap("type", "63eda080")));
    for (const key of ["v", "from", "to", "type", "seq", "body"]) refuse(`no ${key}`, rawMap(...without(key)));
    refuse("v as text", rawMap(...swap("v", text("1"))));
    refuse("a negative v", rawMap(...swap("v", "20")));
    refuse("a negative seq", rawMap(...swap("seq", "20")));
    refuse("a floating point seq", rawMap(...swap("seq", "f90000")));
    refuse("seq as null", rawMap(...swap("seq", "f6")));
    refuse("from as bytes", rawMap(...swap("from", h(P.encode(P.utf8(alice.deviceId))))));
    refuse("body as text", rawMap(...swap("body", text("a0"))));
    refuse("body as a map", rawMap(...swap("body", "a0")));
    refuse("a channel of 15 bytes", rawMap(...swap("ch", h(P.encode(ch.subarray(1))))));
    refuse("a channel of 17 bytes", rawMap(...swap("ch", h(P.encode(P.concat(ch, Uint8Array.of(0)))))));
    refuse("a channel that is text", rawMap(...swap("ch", text("0123456789abcdef"))));
  });
}

const SID = "q7Yh2_Lk-0Zx";

export const SAMPLE_MESSAGES: [string, P.CborMap & { type: string; body: P.CborMap }][] = [
  ["hello", { type: "hello", id: 1, body: { name: "Ada's phone", kind: "phone", app: "contrail-ios/0.1.0", proto: [1] } }],
  ["an answer to hello", { type: "hello", re: 1, body: { name: "Küche 📺", kind: "tv", app: "contrail-linux/0.1.0", proto: [1, 2] } }],
  ["pair.state, waiting for a number", { type: "pair.state", body: { state: "pending", method: "number", timeout: 60 } }],
  ["pair.state, accepted as a guest", { type: "pair.state", body: { state: "accepted", remember: false } }],
  ["pair.answer", { type: "pair.answer", id: 2, body: { number: "07" } }],
  ["pair.forget, an empty body", { type: "pair.forget", id: 3, body: {} }],
  [
    "caps with every field",
    {
      type: "caps",
      body: {
        modes: ["url", "mirror", "file"],
        video: [
          { codec: "h265", width: 3840, height: 2160, fps: 60 },
          { codec: "h264", width: 1920, height: 1080, fps: 30 },
        ],
        audio: ["opus"],
        mime: ["video/mp4", "application/vnd.apple.mpegurl", "image/png"],
        screen: { width: 3840, height: 2160 },
        volume: true,
        features: ["later.feature"],
      },
    },
  ],
  ["session.open that takes over", { type: "session.open", id: 24, body: { sid: SID, mode: "url", takeover: "b1b1b1b1", title: "Holiday" } }],
  ["session.close", { type: "session.close", body: { sid: SID, reason: "replaced" } }],
  [
    "media.load of a URL with every field",
    {
      type: "media.load",
      id: 25,
      body: {
        sid: SID,
        url: "https://media.example/film.mp4?token=a%20b",
        mime: "video/mp4",
        title: "Film",
        poster: "https://media.example/film.jpg",
        startAt: 90_000,
        paused: false,
      },
    },
  ],
  ["media.load of a file", { type: "media.load", id: 26, body: { sid: SID, file: { id: 1, name: "clip.mov", size: 5_368_709_120 }, mime: "video/quicktime" } }],
  ["play without a sid", { type: "play", id: 27, body: {} }],
  ["pause with a sid", { type: "pause", id: 28, body: { sid: SID } }],
  ["stop", { type: "stop", id: 29, body: {} }],
  ["seek", { type: "seek", id: 256, body: { position: 3_600_000 } }],
  ["volume, both fields", { type: "volume", id: 65_536, body: { level: 100, muted: false } }],
  ["volume, only muted", { type: "volume", id: 31, body: { muted: true } }],
  ["rtc.offer", { type: "rtc.offer", id: 32, body: { sid: SID, gen: 1, sdp: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n" } }],
  ["rtc.answer", { type: "rtc.answer", re: 32, body: { sid: SID, gen: 1, sdp: "v=0\r\n" } }],
  ["rtc.ice", { type: "rtc.ice", body: { sid: SID, gen: 1, candidate: "candidate:1 1 udp 2130706431 192.168.1.20 50000 typ host", mid: "0", mline: 0 } }],
  ["rtc.ice, no more candidates", { type: "rtc.ice", body: { sid: SID, gen: 1, candidate: "" } }],
  [
    "status with everything",
    {
      type: "status",
      body: {
        rev: 41,
        state: "playing",
        session: { sid: SID, mode: "url", owner: { id: alice.deviceId, name: "Ada's phone" } },
        media: { title: "Film", poster: "https://media.example/film.jpg", mime: "video/mp4", duration: 5_400_000, position: 90_000, live: false, seekable: true },
        volume: { level: 40, muted: false },
        hidden: "page",
      },
    },
  ],
  ["status, idle", { type: "status", body: { rev: 0, state: "idle", volume: { level: 0, muted: true } } }],
  [
    "status with an error",
    {
      type: "status",
      re: 9,
      body: {
        rev: 300,
        state: "error",
        session: { sid: SID, mode: "url", owner: { id: alice.deviceId, name: "" } },
        volume: { level: 40, muted: false },
        error: { code: "load_failed", message: "404" },
      },
    },
  ],
  ["status.get", { type: "status.get", id: 33, body: {} }],
  ["ping", { type: "ping", id: 34, body: {} }],
  ["ok", { type: "ok", re: 34, body: {} }],
  ["error with an owner", { type: "error", re: 35, body: { code: "busy", message: "Someone else is casting", owner: "Bo's laptop" } }],
  ["bye", { type: "bye", body: { reason: "done" } }],
];

function messageEncode(): VectorFile {
  return file("message.encode", ({ ok }) => {
    for (const [name, message] of SAMPLE_MESSAGES) ok(name, { message: P.toJson(message) as object });
  });
}

function messageDecode(): VectorFile {
  return file("message.decode", ({ ok, fails }) => {
    for (const [name, message] of SAMPLE_MESSAGES) ok(name, { bytes: h(P.encode(message)) }, { message: P.toJson(message) });
    const play = { type: "play", id: 4, body: { sid: SID } };
    const sid = h(P.encode(SID));
    ok("keys in another order", { bytes: rawMap([text("type"), text("play")], [text("id"), "04"], [text("body"), rawMap([text("sid"), sid])]) }, { message: play });
    ok("an id in more bytes than it needs", { bytes: rawMap([text("id"), "1a00000004"], [text("body"), rawMap([text("sid"), sid])], [text("type"), text("play")]) }, { message: play });
    ok("an unknown field beside the known ones", { bytes: h(P.encode({ ...play, later: { a: 1 } })) }, { message: play });
    ok("an unknown field in the body", { bytes: h(P.encode({ ...play, body: { sid: SID, later: [P.unhex("00ff")] } })) }, { message: play });
    ok("a floating point number in an unknown field of the body", { bytes: rawMap([text("id"), "04"], [text("body"), rawMap([text("sid"), sid], [text("later"), "f93e00"])], [text("type"), text("play")]) }, { message: play });

    fails("no type", { bytes: h(P.encode({ id: 1, body: {} })) });
    fails("no body", { bytes: h(P.encode({ type: "ping", id: 1 })) });
    fails("type as a number", { bytes: h(P.encode({ type: 1, body: {} })) });
    fails("body as a list", { bytes: h(P.encode({ type: "ping", body: [] })) });
    fails("body as bytes", { bytes: h(P.encode({ type: "ping", body: P.unhex("a0") })) });
    fails("body as null", { bytes: h(P.encode({ type: "ping", body: null })) });
    fails("a negative id", { bytes: h(P.encode({ type: "ping", id: -1, body: {} })) });
    fails("id as text", { bytes: h(P.encode({ type: "ping", id: "1", body: {} })) });
    fails("re as text", { bytes: h(P.encode({ type: "ok", re: "1", body: {} })) });
    fails("not a map", { bytes: h(P.encode("ping")) });
    fails("cut short", { bytes: h(P.encode(play).subarray(0, -3)) });
    fails("a byte too many", { bytes: raw(P.encode(play), "f6") });
    fails("a key that is there twice", { bytes: raw("a3", text("body"), "a0", text("type"), text("ping"), text("type"), text("ping")) });
    fails("a key that is there twice in the body", { bytes: rawMap([text("body"), raw("a2", text("sid"), sid, text("sid"), sid)], [text("type"), text("play")]) });
    fails("a key in the body that is not text", { bytes: rawMap([text("body"), raw("a1", "01", "00")], [text("type"), text("ping")]) });
    fails("an indefinite length body", { bytes: rawMap([text("body"), raw("bf", text("sid"), sid, "ff")], [text("type"), text("play")]) });
  });
}

function codeParse(): VectorFile {
  return file("code.parse", ({ ok, fails }) => {
    const is = (name: string, typed: string, pub: string, sec: string) => ok(name, { text: typed }, { public: pub, secret: sec });
    is("as shown", "K7 4M9X", "K7", "4M9X");
    is("in lower case", "k7 4m9x", "K7", "4M9X");
    is("without a space", "K74M9X", "K7", "4M9X");
    is("with a dash", "k7-4m9x", "K7", "4M9X");
    is("spaces and dashes everywhere", "  k - 7 4m-9x  ", "K7", "4M9X");
    is("a no-break space, as copied from a page", "K7\u00a04M9X", "K7", "4M9X");
    is("an en dash, as some keyboards put in", "K7\u20134M9X", "K7", "4M9X");
    is("a tab and a line end, as pasted", "K7\t4M9X\n", "K7", "4M9X");
    is("B, S, Z and U, which people type for 8, 5, 2 and V", "BS ZUBS", "85", "2V85");
    is("the same in lower case", "bs zubs", "85", "2V85");
    is("a public half of 3 characters", "K7D 4M9X", "K7D", "4M9X");
    is("a public half of 4 characters", "K7DQ 4M9X", "K7DQ", "4M9X");
    is("a public half of 12 characters", "23456789ACDE 4M9X", "23456789ACDE", "4M9X");
    is("grouped differently, which changes nothing", "K74 M9X", "K7", "4M9X");
    is("the whole alphabet, first part", "23 4567", "23", "4567");
    is("the whole alphabet, second part", "89 ACDE", "89", "ACDE");
    is("the whole alphabet, third part", "FG HJKM", "FG", "HJKM");
    is("the whole alphabet, fourth part", "NP QRTV", "NP", "QRTV");
    is("the whole alphabet, last part", "WX YWXY", "WX", "YWXY");
    for (const c of ["0", "1", "I", "L", "O"]) {
      fails(`${c}, which is never in a code, in the secret half`, { text: `K7 4M9${c}` });
      fails(`${c}, which is never in a code, in the public half`, { text: `K${c} 4M9X` });
    }
    fails("a lower case l", { text: "k7 4m9l" });
    fails("nothing", { text: "" });
    fails("only spaces", { text: "   " });
    fails("only the secret half", { text: "4M9X" });
    fails("one character short", { text: "K 4M9X" });
    fails("a public half of 13 characters", { text: "23456789ACDEF 4M9X" });
    fails("a full stop", { text: "K7.4M9X" });
    fails("an underscore", { text: "K7_4M9X" });
    fails("a Cyrillic letter that looks like K", { text: "\u041a7 4M9X" });
    fails("a digit of another script", { text: "K\u0667 4M9X" });
    fails("a pairing link typed as a code", { text: "https://contrail.sh/c/mfrggzdfmztwq2lknnwg" });
  });
}

const DEVICE = tv.deviceId;
const K = P.base64url(secret);

function linkParse(): VectorFile {
  return file("link.parse", ({ ok, fails }) => {
    const is = (name: string, url: string, relay: string | null, direct: string[] = []) =>
      ok(name, { url }, { deviceId: DEVICE, relay, direct, secret: h(secret) });
    is("the usual link", `https://contrail.sh/c/${DEVICE}?r=contrail.sh#k=${K}`, "contrail.sh");
    is("no r: the link's own host", `https://cast.example.org/c/${DEVICE}#k=${K}`, "cast.example.org");
    is("no r: the link's own host and port", `https://cast.example.org:8443/c/${DEVICE}#k=${K}`, "cast.example.org:8443");
    is("no r and plain http: the full origin", `http://192.168.1.5:8080/c/${DEVICE}#k=${K}`, "http://192.168.1.5:8080");
    is("no r on localhost, where http is what clients assume", `http://localhost:8080/c/${DEVICE}#k=${K}`, "localhost:8080");
    is("no r on 127.0.0.1", `http://127.0.0.1:8080/c/${DEVICE}#k=${K}`, "127.0.0.1:8080");
    is("no r on [::1]", `http://[::1]:8080/c/${DEVICE}#k=${K}`, "[::1]:8080");
    is("no r and https on localhost: the full origin", `https://localhost:8443/c/${DEVICE}#k=${K}`, "https://localhost:8443");
    is("r wins over the link's own host", `https://contrail.sh/c/${DEVICE}?r=relay.example.org#k=${K}`, "relay.example.org");
    is("r with a port", `https://relay.example.org:8443/c/${DEVICE}?r=relay.example.org:8443#k=${K}`, "relay.example.org:8443");
    is("r percent encoded", `https://relay.example.org:8443/c/${DEVICE}?r=relay.example.org%3A8443#k=${K}`, "relay.example.org:8443");
    is("r as a full origin", `http://192.168.1.5:8080/c/${DEVICE}?r=http://192.168.1.5:8080#k=${K}`, "http://192.168.1.5:8080");
    is("r as a full origin, percent encoded", `http://192.168.1.5:8080/c/${DEVICE}?r=http%3A%2F%2F192.168.1.5%3A8080#k=${K}`, "http://192.168.1.5:8080");
    is("one direct address", `https://contrail.sh/c/${DEVICE}?r=contrail.sh&a=192.168.1.20:27272#k=${K}`, "contrail.sh", ["192.168.1.20:27272"]);
    is("two direct addresses, in order", `https://contrail.sh/c/${DEVICE}?a=192.168.1.20%3A27272&r=contrail.sh&a=10.0.0.7%3A27273#k=${K}`, "contrail.sh", ["192.168.1.20:27272", "10.0.0.7:27273"]);
    is("a direct IPv6 address", `https://contrail.sh/c/${DEVICE}?r=contrail.sh&a=%5Bfd00%3A%3A20%5D%3A27272#k=${K}`, "contrail.sh", ["[fd00::20]:27272"]);
    is("an empty r: no relay", `https://contrail.sh/c/${DEVICE}?r=&a=192.168.1.20:27272#k=${K}`, null, ["192.168.1.20:27272"]);
    is("the app's own scheme", `contrail://c/${DEVICE}?r=contrail.sh#k=${K}`, "contrail.sh");
    is("the app's own scheme with a full origin", `contrail://c/${DEVICE}?r=http%3A%2F%2F192.168.1.5%3A8080#k=${K}`, "http://192.168.1.5:8080");
    is("the app's own scheme with no relay", `contrail://c/${DEVICE}?r=&a=192.168.1.20%3A27272#k=${K}`, null, ["192.168.1.20:27272"]);
    is("unknown query parameters", `https://contrail.sh/c/${DEVICE}?utm_source=poster&r=contrail.sh&x#k=${K}`, "contrail.sh");
    is("unknown fragment parameters before and after", `https://contrail.sh/c/${DEVICE}?r=contrail.sh#x=1&k=${K}&later=2`, "contrail.sh");
    is("scheme and host in upper case", `HTTPS://CONTRAIL.SH/c/${DEVICE}?r=contrail.sh#k=${K}`, "contrail.sh");

    const fails1 = (name: string, url: string) => fails(name, { url });
    fails1("the app's own scheme without r", `contrail://c/${DEVICE}#k=${K}`);
    fails1("no secret", `https://contrail.sh/c/${DEVICE}?r=contrail.sh`);
    fails1("an empty fragment", `https://contrail.sh/c/${DEVICE}?r=contrail.sh#`);
    fails1("the secret in the query, where a relay would see it", `https://contrail.sh/c/${DEVICE}?r=contrail.sh&k=${K}`);
    fails1("an empty secret", `https://contrail.sh/c/${DEVICE}?r=contrail.sh#k=`);
    fails1("a secret one character short", `https://contrail.sh/c/${DEVICE}?r=contrail.sh#k=${K.slice(1)}`);
    fails1("a secret one character long", `https://contrail.sh/c/${DEVICE}?r=contrail.sh#k=${K}A`);
    fails1("a secret with a character that is not base64url", `https://contrail.sh/c/${DEVICE}?r=contrail.sh#k=!${K.slice(1)}`);
    fails1("a device ID one character short", `https://contrail.sh/c/${DEVICE.slice(1)}?r=contrail.sh#k=${K}`);
    fails1("a device ID one character long", `https://contrail.sh/c/${DEVICE}a?r=contrail.sh#k=${K}`);
    fails1("a device ID in upper case", `https://contrail.sh/c/${DEVICE.toUpperCase()}?r=contrail.sh#k=${K}`);
    fails1("a device ID with a character that is not base32", `https://contrail.sh/c/1${DEVICE.slice(1)}?r=contrail.sh#k=${K}`);
    fails1("no device ID", `https://contrail.sh/c/?r=contrail.sh#k=${K}`);
    fails1("another path", `https://contrail.sh/d/${DEVICE}?r=contrail.sh#k=${K}`);
    fails1("another scheme", `ftp://contrail.sh/c/${DEVICE}?r=contrail.sh#k=${K}`);
    fails1("another app's scheme", `other://c/${DEVICE}?r=contrail.sh#k=${K}`);
    fails1("r with a path", `https://contrail.sh/c/${DEVICE}?r=contrail.sh%2Fevil#k=${K}`);
    fails1("r with a user name", `https://contrail.sh/c/${DEVICE}?r=contrail.sh%40evil.example#k=${K}`);
    fails1("r with another scheme", `https://contrail.sh/c/${DEVICE}?r=ftp%3A%2F%2Fcontrail.sh#k=${K}`);
    fails1("not a link", "K7 4M9X");
    fails1("nothing", "");
  });
}

function linkBuild(): VectorFile {
  return file("link.build", ({ ok }) => {
    const base = { deviceId: DEVICE, relay: "contrail.sh", direct: [] as string[], secret: h(secret) };
    ok("the usual link", base);
    ok("a relay with a port", { ...base, relay: "relay.example.org:8443" });
    ok("a relay on plain http", { ...base, relay: "http://192.168.1.5:8080" });
    ok("a relay on localhost, which is http", { ...base, relay: "localhost:8080" });
    ok("direct addresses as well", { ...base, direct: ["192.168.1.20:27272", "[fd00::20]:27272"] });
    ok("no relay", { ...base, relay: null, direct: ["192.168.1.20:27272"] });
    ok("a secret with both characters that differ from plain base64", { ...base, secret: "fbfffefbfffefbfffefbfffefbfffefb" });
    ok("a secret of zeros", { ...base, secret: "00".repeat(16) });
  });
}

function hostValue(): VectorFile {
  return file("relay.host_value", ({ ok, fails }) => {
    const is = (name: string, relay: string, host: string) => ok(name, { relay }, { host });
    is("a host", "contrail.sh", "contrail.sh");
    is("a host with a port", "contrail.sh:8443", "contrail.sh:8443");
    is("the default port of https is left out", "contrail.sh:443", "contrail.sh");
    is("port 80 with https is kept", "contrail.sh:80", "contrail.sh:80");
    is("lower case", "Relay.Example.ORG", "relay.example.org");
    is("localhost", "localhost", "localhost");
    is("localhost with a port", "localhost:8080", "localhost:8080");
    is("localhost uses http, so port 80 is left out", "localhost:80", "localhost");
    is("localhost uses http, so port 443 is kept", "localhost:443", "localhost:443");
    is("127.0.0.1 uses http, so port 80 is left out", "127.0.0.1:80", "127.0.0.1");
    is("[::1] with a port", "[::1]:8080", "[::1]:8080");
    is("[::1] uses http, so port 80 is left out", "[::1]:80", "[::1]");
    is("another private address uses https", "192.168.1.5:80", "192.168.1.5:80");
    is("a full http origin", "http://192.168.1.5:8080", "192.168.1.5:8080");
    is("a full http origin on port 80", "http://relay.example.org:80", "relay.example.org");
    is("a full http origin on port 443", "http://relay.example.org:443", "relay.example.org:443");
    is("a full http origin without a port", "http://relay.example.org", "relay.example.org");
    is("a full https origin on localhost", "https://localhost:8443", "localhost:8443");
    is("a full https origin on localhost, default port", "https://localhost:443", "localhost");
    fails("nothing", { relay: "" });
    fails("a path", { relay: "contrail.sh/c" });
    fails("a full origin with a path", { relay: "http://192.168.1.5:8080/c" });
    fails("a user name", { relay: "someone@contrail.sh" });
    fails("another scheme", { relay: "ftp://contrail.sh" });
    fails("a port that is not a number", { relay: "contrail.sh:port" });
    fails("a port that is too large", { relay: "contrail.sh:65536" });
  });
}

function psk(): VectorFile {
  return file("psk", ({ ok, fails }) => {
    ok("from a pairing secret", { kind: "qr", ikm: h(secret) });
    ok("from a pairing secret of zeros", { kind: "qr", ikm: "00".repeat(16) });
    ok("from a CPace key", { kind: "code", ikm: h(P.concat(fixed("isk one"), fixed("isk two"))) });
    ok("the same input for the other kind gives another key", { kind: "code", ikm: h(secret) });
    fails("an unknown kind", { kind: "nfc", ikm: h(secret) });
  });
}

const scalar = (label: string): P.Bytes => fixed(label).map((b, i) => (i === 31 ? b & 0x0f : b));

function cpace(): VectorFile {
  return file("cpace", ({ ok, fails }) => {
    const ci = P.cpaceCi(alice.deviceId, tv.deviceId, "K7");
    const ya = scalar("ya");
    const yb = scalar("yb");
    const input = (prs: string, sid = ch, c = ci) => ({ prs: P.utf8(prs), sid, ci: c });
    const both = (name: string, i: { prs: P.Bytes; sid: P.Bytes; ci: P.Bytes }) => {
      const shareA = P.cpaceShare({ ...i, scalar: ya });
      const shareB = P.cpaceShare({ ...i, scalar: yb });
      const fields = { prs: h(i.prs), sid: h(i.sid), ci: h(i.ci) };
      ok(`${name}, sender's side`, { role: "a", ...fields, scalar: h(ya), peer: h(shareB) });
      ok(`${name}, receiver's side`, { role: "b", ...fields, scalar: h(yb), peer: h(shareA) });
    };
    both("the right code", input("4M9X"));
    both("another code", input("4M9Y"));
    both("another channel", input("4M9X", fixed("another channel", 16)));
    both("another public half", input("4M9X", ch, P.cpaceCi(alice.deviceId, tv.deviceId, "K7D")));
    both("sender and receiver the other way round", input("4M9X", ch, P.cpaceCi(tv.deviceId, alice.deviceId, "K7")));

    const right = P.cpaceShare({ ...input("4M9X"), scalar: ya });
    ok("a wrong code gives the receiver another key and no error", {
      role: "b",
      prs: h(P.utf8("4M9Y")),
      sid: h(ch),
      ci: h(ci),
      scalar: h(yb),
      peer: h(right),
    });
    const bad = (name: string, peer: string, role = "a") =>
      fails(name, { role, prs: h(P.utf8("4M9X")), sid: h(ch), ci: h(ci), scalar: h(ya), peer });
    bad("the identity as the receiver's share", "00".repeat(32));
    bad("the identity as the sender's share", "00".repeat(32), "b");
    bad("a share of 31 bytes", h(right.subarray(1)));
    bad("a share of 33 bytes", raw(right, "00"));
    bad("an empty share", "");
    for (const { category, encoding } of draft.supplementary_not_from_cpace_draft.invalid_encodings)
      bad(`RFC 9496, appendix A.2, ${category.toLowerCase()}: ${encoding.slice(0, 8)}`, encoding);
  });
}

const DRAFT_SOURCE =
  "Test vectors from draft-irtf-cfrg-cpace-21, Copyright (c) 2026 IETF Trust and the persons identified as the document authors; subject to BCP 78 and the IETF Trust Legal Provisions. " +
  "The draft's example has associated data (ADa, ADb), which Contrail leaves empty, so the cases with its keys check the shares and not the ISK.";

function cpaceDraft(): VectorFile {
  return file(
    "cpace",
    ({ ok, fails }) => {
      const t = draft.protocol[0]!;
      const fields = { prs: t.PRS, sid: t.sid, ci: t.CI };
      ok("B.3.2, Ya", { role: "a", ...fields, scalar: t.ya, peer: t.Yb }, { share: t.Ya });
      ok("B.3.3, Yb", { role: "b", ...fields, scalar: t.yb, peer: t.Ya }, { share: t.Yb });
      for (const v of draft.scalar_mult_vfy_invalid) fails(v.name, { role: "a", ...fields, scalar: v.s, peer: v.Y });
      for (const v of draft.scalar_mult_vfy_invalid) fails(`${v.name}, as the responder`, { role: "b", ...fields, scalar: v.s, peer: v.Y });
    },
    DRAFT_SOURCE,
  );
}

function cpaceCi(): VectorFile {
  return file("cpace.ci", ({ ok }) => {
    const base = { sender: alice.deviceId, receiver: tv.deviceId, public: "K7" };
    ok("a public half of 2 characters", base);
    ok("a public half of 3 characters", { ...base, public: "K7D" });
    ok("the devices the other way round", { ...base, sender: tv.deviceId, receiver: alice.deviceId });
  });
}

function noise(): VectorFile {
  return file("noise", ({ ok, fails }) => {
    const identityOf = (id: P.Identity): string => h(P.encode({ key: id.idk, proof: id.proof }));
    const base = { sender: alice.deviceId, receiver: tv.deviceId, ch: h(ch) };
    const initiator = { static: h(alice.staticKey), ephemeral: h(fixed("initiator ephemeral")) };
    const responder = { static: h(tv.staticKey), ephemeral: h(fixed("responder ephemeral")) };
    const xx = (p: "qr" | "code", key: P.Bytes) => ({
      p,
      ...base,
      psk: h(key),
      initiator: { ...initiator, payloads: ["", identityOf(alice)] },
      responder: { ...responder, payloads: [identityOf(tv)] },
    });
    ok("first contact by link", xx("qr", P.psk("qr", secret)));
    ok("first contact by typed code", xx("code", P.psk("code", P.concat(fixed("isk one"), fixed("isk two")))));
    ok("the kind of handshake is in the prologue, so the same key gives other messages", xx("code", P.psk("qr", secret)));
    ok("another channel gives other messages", { ...xx("qr", P.psk("qr", secret)), ch: h(fixed("another channel", 16)) });
    ok("a paired device", {
      p: "ik",
      ...base,
      initiator: { ...initiator, payloads: [identityOf(alice)] },
      responder: { ...responder, payloads: [""] },
    });
    ok("empty payloads everywhere", { p: "ik", ...base, initiator: { ...initiator, payloads: [""] }, responder: { ...responder, payloads: [""] } });
    fails("a psk of 31 bytes", { ...xx("qr", P.psk("qr", secret)), psk: "00".repeat(31) });
    fails("an unknown kind of handshake", { ...xx("qr", P.psk("qr", secret)), p: "nfc" });
  });
}

export function generate(): Map<string, VectorFile> {
  return new Map([
    ["identity.json", identity()],
    ["verify_proof.json", verifyProof()],
    ["relay_auth.json", relayAuth()],
    ["envelope.encode.json", envelopeEncode()],
    ["envelope.decode.json", envelopeDecode()],
    ["message.encode.json", messageEncode()],
    ["message.decode.json", messageDecode()],
    ["code.parse.json", codeParse()],
    ["link.parse.json", linkParse()],
    ["link.build.json", linkBuild()],
    ["relay.host_value.json", hostValue()],
    ["psk.json", psk()],
    ["cpace.json", cpace()],
    ["cpace-draft.json", cpaceDraft()],
    ["cpace.ci.json", cpaceCi()],
    ["noise.json", noise()],
  ]);
}

export const serialise = (f: VectorFile): string => `${JSON.stringify(f, null, 2)}\n`;

export const digest = (text: string): string => h(sha256(P.utf8(text))).slice(0, 16);
