import { Foreign } from "../protocol/index.ts";

/** Shapes of version 1 messages (contrail.cddl), for checking what a device under test writes. */
type Rule = (v: unknown, at: string) => string | null;
type Shape = Record<string, Rule>;

const bytesOf = (s: string): number => new TextEncoder().encode(s).length;
const text =
  (max = Number.POSITIVE_INFINITY): Rule =>
  (v, at) =>
    typeof v !== "string" ? `${at} is not text` : bytesOf(v) > max ? `${at} is longer than ${max} bytes` : null;
const uint =
  (max = Number.MAX_SAFE_INTEGER): Rule =>
  (v, at) =>
    typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? null : `${at} is not an unsigned integer${max < Number.MAX_SAFE_INTEGER ? ` up to ${max}` : ""}`;
const bool: Rule = (v, at) => (typeof v === "boolean" ? null : `${at} is not true or false`);
const pattern =
  (p: RegExp): Rule =>
  (v, at) =>
    typeof v === "string" && p.test(v) ? null : `${at} does not match ${p.source}`;
const oneOf =
  (...allowed: string[]): Rule =>
  (v, at) =>
    allowed.includes(v as string) ? null : `${at} is ${JSON.stringify(v)}, which is none of ${allowed.join(", ")}`;
const list =
  (item: Rule, min = 0): Rule =>
  (v, at) => {
    if (!Array.isArray(v)) return `${at} is not a list`;
    if (v.length < min) return `${at} is empty`;
    for (const [i, x] of v.entries()) {
      const wrong = item(x, `${at}[${i}]`);
      if (wrong) return wrong;
    }
    return null;
  };
const map =
  (shape: Shape): Rule =>
  (v, at) => {
    if (typeof v !== "object" || v === null || Array.isArray(v) || v instanceof Uint8Array || v instanceof Foreign) return `${at} is not a map`;
    const m = v as Record<string, unknown>;
    for (const [key, rule] of Object.entries(shape)) {
      const name = key.replace(/\?$/, "");
      if (m[name] === undefined) {
        if (!key.endsWith("?")) return `${at}.${name} is missing`;
        continue;
      }
      const wrong = rule(m[name], `${at}.${name}`);
      if (wrong) return wrong;
    }
    return null;
  };

const sid = pattern(/^[A-Za-z0-9_-]{8,32}$/);
const deviceId = pattern(/^[a-z2-7]{20}$/);
const name = text(64);
const title = text(256);
const url = text(8192);

const videoCap = map({ codec: oneOf("h264", "h265", "vp8", "vp9", "av1"), width: uint(), height: uint(), fps: uint() });

const BODIES: Record<string, Rule> = {
  hello: map({ name, kind: oneOf("tv", "display", "phone", "tablet", "laptop", "desktop", "browser", "other"), app: text(), proto: list(uint(), 1) }),
  "pair.state": map({
    state: oneOf("pending", "accepted", "denied"),
    "method?": oneOf("screen", "number"),
    "remember?": bool,
    "reason?": oneOf("declined", "timeout", "policy", "wrong_number", "expired"),
    "timeout?": uint(),
  }),
  "pair.answer": map({ number: pattern(/^[0-9]{2}$/) }),
  "pair.forget": map({}),
  caps: map({
    modes: list(oneOf("url", "mirror", "file")),
    "video?": list(videoCap),
    "audio?": list(text()),
    "mime?": list(text()),
    "screen?": map({ width: uint(), height: uint() }),
    "volume?": bool,
    "features?": list(text()),
  }),
  "session.open": map({ sid, mode: oneOf("url", "mirror", "file"), "takeover?": sid, "title?": title }),
  "session.close": map({ sid, reason: oneOf("done", "ended", "replaced", "stopped", "timeout", "error", "receiver") }),
  "media.load": map({
    sid,
    "url?": url,
    "file?": map({ id: uint(), name: text(), size: uint() }),
    "mime?": text(),
    "title?": title,
    "poster?": url,
    "startAt?": uint(),
    "paused?": bool,
  }),
  play: map({ "sid?": sid }),
  pause: map({ "sid?": sid }),
  stop: map({ "sid?": sid }),
  seek: map({ position: uint(), "sid?": sid }),
  volume: map({ "level?": uint(100), "muted?": bool }),
  "rtc.offer": map({ sid, gen: uint(), sdp: text() }),
  "rtc.answer": map({ sid, gen: uint(), sdp: text() }),
  "rtc.ice": map({ sid, gen: uint(), candidate: text(), "mid?": text(), "mline?": uint() }),
  status: map({
    rev: uint(),
    state: oneOf("idle", "connecting", "loading", "playing", "paused", "buffering", "ended", "error"),
    "session?": map({ sid, mode: oneOf("url", "mirror", "file"), owner: map({ id: deviceId, name }) }),
    "media?": map({ "title?": title, "poster?": url, "mime?": text(), "duration?": uint(), position: uint(), live: bool, seekable: bool }),
    volume: map({ level: uint(100), muted: bool }),
    "hidden?": oneOf("page", "display_off"),
    "error?": map({ code: text(), message: text() }),
  }),
  "status.get": map({}),
  ping: map({}),
  ok: map({}),
  error: map({ code: text(), message: text(), "retryAfter?": uint(), "owner?": name }),
  bye: map({ reason: oneOf("done", "expired", "shutdown", "forgotten") }),
};

const FROM_SENDER = new Set("hello pair.answer pair.forget caps session.open session.close media.load play pause stop seek volume rtc.offer rtc.ice status.get ping ok error bye".split(" "));
const FROM_RECEIVER = new Set("hello pair.state caps session.close rtc.answer rtc.ice status ping ok error bye".split(" "));

/** What is wrong with a message of version 1, or null. */
export function messageProblem(message: { type: string; body: unknown }, from: "sender" | "receiver"): string | null {
  const rule = BODIES[message.type];
  if (!rule) return `there is no message type "${message.type}" in version 1`;
  if (!(from === "sender" ? FROM_SENDER : FROM_RECEIVER).has(message.type)) return `a ${from} does not send ${message.type}`;
  const wrong = rule(message.body, message.type);
  if (wrong) return wrong;
  const b = message.body as Record<string, any>;
  if (message.type === "media.load" && (b["url"] === undefined) === (b["file"] === undefined)) return "media.load has not exactly one of url and file";
  if (message.type === "pair.state" && b["state"] === "accepted" && b["remember"] === undefined) return "pair.state accepted has no remember";
  if (message.type === "status" && b["state"] === "idle" && b["session"] !== undefined) return "status is idle and has a session";
  if (message.type === "status" && b["state"] !== "idle" && b["session"] === undefined) return `status is ${b["state"]} and has no session`;
  if (message.type === "status" && b["state"] === "error" && b["error"] === undefined) return "status is error and does not say which";
  if (message.type === "caps" && from === "receiver" && b["modes"].includes("mirror") && !(b["video"] ?? []).some((v: any) => v.codec === "h264"))
    return "caps lists mirror without h264";
  return null;
}
