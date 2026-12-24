import * as P from "../protocol/index.ts";
import { SAMPLE_MESSAGES } from "../vectors/generate.ts";

export interface Sample {
  good: P.Value[];
  bad: P.Value[];
}

const id = P.identityFrom(new Uint8Array(32).fill(1), new Uint8Array(32).fill(2));
const tv = P.identityFrom(new Uint8Array(32).fill(3), new Uint8Array(32).fill(4));
const key = id.idk;
const sig = id.proof;
const ch = new Uint8Array(16).fill(5);
const bytes = new Uint8Array(48).fill(6);
const sid = "t0000000001";
const later = { later: [1, null, { a: true }] };
const peer = { v: 1, from: id.deviceId, to: tv.deviceId, type: "msg", seq: 0, ch, body: bytes };
const fromRelay = { v: 1, from: "relay", to: id.deviceId, type: "relay.peer", seq: 3, body: bytes };
const toRelay = { v: 1, from: id.deviceId, to: "relay", type: "relay.token", seq: 3, body: bytes };
const challenge = { nonce: key, host: "contrail.sh", time: 1_798_000_000_000, proto: [1] };
const auth = { key, role: "sender", host: "contrail.sh", sig, app: "contrail-web/0.1.0" };
const ready = { id: id.deviceId, online: true, peers: [id.deviceId], token: "abc", expires: 1_798_000_000_000, ping: 30 };
const caps = { modes: ["url"], video: [{ codec: "h264", width: 1920, height: 1080, fps: 30 }], audio: ["opus"], mime: ["video/mp4"], screen: { width: 1, height: 1 }, volume: true, features: [] };
const status = { rev: 1, state: "idle", volume: { level: 100, muted: false } };
const media = { position: 0, live: false, seekable: true };

const drop = (o: P.CborMap, k: string): P.CborMap => Object.fromEntries(Object.entries(o).filter(([name]) => name !== k));

/** Good and bad examples of every structure in contrail.cddl that a device or relay writes. */
export const SAMPLES: Record<string, Sample> = {
  envelope: { good: [peer, fromRelay, toRelay, { ...peer, v: 2, type: "later.type", ...later }], bad: [drop(peer, "ch"), drop(peer, "seq"), "msg"] },
  "peer-envelope": { good: [peer], bad: [{ ...peer, to: "short" }, { ...peer, ch: ch.subarray(1) }, { ...peer, seq: -1 }, { ...peer, body: "text" }, { ...peer, from: id.deviceId.toUpperCase() }] },
  "from-relay-envelope": { good: [fromRelay], bad: [{ ...fromRelay, from: id.deviceId }] },
  "to-relay-envelope": { good: [toRelay], bad: [{ ...toRelay, to: id.deviceId }] },
  "relay-challenge": { good: [challenge, { ...challenge, ...later }], bad: [{ ...challenge, nonce: ch }, { ...challenge, proto: [] }, drop(challenge, "time")] },
  "relay-auth": { good: [auth, drop(auth, "app"), { ...auth, role: "receiver" }], bad: [{ ...auth, role: "relay" }, { ...auth, sig: key }, { ...auth, key: ch }] },
  "relay-ready": { good: [ready, drop(ready, "peers")], bad: [{ ...ready, peers: ["x"] }, { ...ready, online: "yes" }, drop(ready, "token")] },
  "relay-peer": { good: [{ id: id.deviceId, online: false }], bad: [{ id: id.deviceId }, { id: 1, online: true }] },
  "relay-token-request": { good: [{}, later], bad: [[]] },
  "relay-token": { good: [{ token: "abc", expires: 1 }], bad: [{ token: "abc" }] },
  "relay-error": {
    good: [{ code: "peer_offline", message: "x", re: { to: tv.deviceId, seq: 1, ch } }, { code: "internal", message: "x" }, { code: "not_allowed", message: "x", re: { to: "relay", seq: 1 } }],
    bad: [{ code: "peer_offline" }, { code: "x", message: "x", re: { to: tv.deviceId } }],
  },
  "pake-a": { good: [{ y: key, code: "K7" }, { y: key, code: "K7D" }], bad: [{ y: ch, code: "K7" }, { y: key, code: "K" }, { y: key, code: "k7" }, { y: key, code: "K0" }, { y: key }] },
  "pake-b": { good: [{ y: key }], bad: [{ y: ch }, {}] },
  "hs-1": { good: [{ n: bytes, p: "qr" }, { n: bytes, p: "later" }], bad: [{ n: bytes }, { n: "text", p: "qr" }] },
  "hs-2": { good: [{ n: bytes }], bad: [{}] },
  "hs-3": { good: [{ n: bytes }], bad: [{}] },
  "hs-identity": { good: [{ key, proof: sig }], bad: [{ key, proof: key }, { proof: sig }] },
  "bye-hint": { good: [{ reason: "bad_code" }, { reason: "rate_limited", retryAfter: 60 }, { reason: "unsupported", proto: [1] }], bad: [{}, { reason: "unsupported", proto: [] }] },
  "static-key-proof-input": { good: [["contrail static key v1", id.xpk]], bad: [["contrail static key v2", id.xpk], [id.xpk]] },
  "device-id-input": { good: [["contrail device id v1", key]], bad: [["contrail device id v1", ch]] },
  "relay-auth-input": { good: [["contrail relay auth v1", "contrail.sh", tv.deviceId, "sender", key]], bad: [["contrail relay auth v1", "contrail.sh", "room", "sender", key]] },
  "cpace-channel-input": { good: [["contrail cpace v1", id.deviceId, tv.deviceId, "K7"]], bad: [["contrail cpace v1", id.deviceId, tv.deviceId, "K7 4M9X"]] },
  "noise-prologue": { good: [["contrail noise v1", "qr", id.deviceId, tv.deviceId, ch]], bad: [["contrail noise v1", "qr", id.deviceId, tv.deviceId, key]] },
  message: { good: [...SAMPLE_MESSAGES.map(([, m]) => m), { type: "later", body: later, ...later }], bad: [{ type: "ping" }, { type: 1, body: {} }, { type: "ping", id: -1, body: {} }, { type: "ping", body: [] }] },
  "known-message": { good: SAMPLE_MESSAGES.map(([, m]) => m), bad: [{ type: "later", body: {} }, { type: "seek", body: {} }] },
  "caps-body": { good: [caps, { modes: [] }], bad: [{}, { ...caps, video: [{ codec: "h264" }] }] },
  "status-body": {
    good: [status, { ...status, media, session: { sid, mode: "url", owner: { id: id.deviceId, name: "Ada" } }, hidden: "page", error: { code: "drm", message: "x" } }],
    bad: [drop(status, "rev"), { ...status, volume: { level: 101, muted: false } }, { ...status, volume: { level: 1 } }],
  },
  "media-load-body": {
    good: [{ sid, url: "https://a.example/b.mp4" }, { sid, file: { id: 1, name: "a", size: 2 }, startAt: 5, paused: true }],
    bad: [{ sid }, { url: "https://a.example/b.mp4" }, { sid, url: "" }, { sid, file: { id: 1 } }],
  },
  "pair-state-body": { good: [{ state: "pending" }, { state: "denied", reason: "policy" }], bad: [{}, { state: "pending", timeout: "60" }] },
  "media-state": { good: [media, { ...media, duration: 5, title: "x", poster: "https://a.example/p.jpg", mime: "video/mp4" }], bad: [drop(media, "position"), { ...media, title: "x".repeat(257) }] },
  "file-request": {
    good: [{ op: "read", id: 1, file: 1, off: 0, len: 4_194_304 }, { op: "cancel", id: 4_294_967_295 }],
    bad: [{ op: "read", id: 1, file: 1, off: 0, len: 4_194_305 }, { op: "read", id: 1, off: 0, len: 1 }, { op: "cancel", id: 4_294_967_296 }, { op: "read", id: 1, file: 1, off: 0, len: 0 }],
  },
};

/** The rule in contrail.cddl for a message type. */
export const ruleFor = (type: string): string => type.replace(".", "-");

const BAD_BODIES: Record<string, P.CborMap> = {
  hello: { name: "x".repeat(65), kind: "tv", app: "x", proto: [1] },
  "pair.state": {},
  "pair.answer": { number: "7" },
  caps: {},
  "session.open": { sid: "short", mode: "url" },
  "session.close": { sid },
  "media.load": { sid },
  play: { sid: "short" },
  pause: { sid: "short" },
  stop: { sid: 5 },
  seek: { sid },
  volume: { level: 101 },
  "rtc.offer": { sid, gen: 1 },
  "rtc.answer": { sid, sdp: "x" },
  "rtc.ice": { sid, gen: 1 },
  status: { rev: 1, state: "idle" },
  error: { code: "busy" },
  bye: {},
};
for (const type of new Set(SAMPLE_MESSAGES.map(([, m]) => m.type)))
  SAMPLES[ruleFor(type)] = {
    good: SAMPLE_MESSAGES.map(([, m]) => m).filter((m) => m.type === type),
    bad: [{ type: "other", body: {} }, ...(BAD_BODIES[type] ? [{ type, body: BAD_BODIES[type] }] : [])],
  };
