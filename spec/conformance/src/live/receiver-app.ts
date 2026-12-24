import { newIdentity, toJson } from "../protocol/index.ts";
import type * as P from "../protocol/index.ts";
import { Inbox, check, equal, fail, skip, sleep } from "../harness/check.ts";
import { listed, runMode } from "../harness/cli.ts";
import { show } from "../harness/match.ts";
import type { Test } from "../harness/runner.ts";
import { ModelSender, type Pairing, type SenderTarget } from "../model/sender.ts";
import { type Options, UsageError } from "../options.ts";
import { messageProblem } from "../schema/messages.ts";
import { type Person, Terminal, waitForPerson } from "./person.ts";

type Body = Record<string, any>;
interface Event {
  event: string;
  [key: string]: any;
}

/** A sender that the suite plays against a real receiver. */
export class LiveSender {
  readonly identity: P.Identity = newIdentity();
  events = new Inbox<Event>("the receiver", (e) => `${e.event} ${show(e["body"] ?? {})}`);
  readonly problems: string[] = [];
  model: ModelSender | null = null;
  pairing: Pairing | null = null;
  status: Body = {};
  caps: Body = {};

  constructor(
    readonly name: string,
    private readonly tls: { rejectUnauthorized?: boolean; ca?: string } | undefined,
  ) {}

  start(target: SenderTarget): void {
    this.model?.stop();
    this.events = new Inbox<Event>("the receiver", (e) => `${e.event} ${show(e["body"] ?? {})}`);
    this.model = new ModelSender({
      target,
      identity: this.identity,
      name: this.name,
      tls: this.tls,
      seen: (m) => {
        const wrong = messageProblem(m, "receiver");
        if (wrong) this.problems.push(`${m.type}: ${wrong}`);
      },
      emit: (event, fields) => {
        if (event === "paired") this.pairing = fields["pairing"];
        if (event === "status") this.status = fields["body"];
        if (event === "caps") this.caps = fields["body"];
        this.events.push({ event, ...fields });
      },
    });
  }

  async ask(type: string, body: Body = {}): Promise<Body> {
    if (!this.model) return skip("this sender is not connected");
    const answer = await this.model.request(type, body).catch((e: Error) => fail(`${type} got no answer: ${e.message}`, "an answer within 10 s", "nothing"));
    return { type: answer.type, body: toJson(answer.body) as Body };
  }

  async ok(type: string, body: Body = {}): Promise<void> {
    const a = await this.ask(type, body);
    if (a["type"] !== "ok") fail(`${type} was refused`, "ok", show(a));
  }

  async until(fits: (status: Body) => boolean, what: string, timeout = 5000): Promise<Body> {
    if (fits(this.status)) return this.status;
    return (await this.events.next((e) => e.event === "status" && fits(e["body"]), `a status with ${what}`, timeout))["body"];
  }
}

export interface ReceiverAppEnv {
  person: Person;
  wait: number;
  target: SenderTarget;
  media: string | undefined;
  mime: string | undefined;
  ada: LiveSender;
  bo: LiveSender;
  sid: string;
  /** Whether both have been accepted. */
  paired: Set<LiveSender>;
}

const T: Test<ReceiverAppEnv>[] = [];
const test = (id: string, section: string, title: string, run: (env: ReceiverAppEnv) => Promise<void>): void => {
  // A person may be slow, and `wait` has its own limit.
  T.push({ id: `app.${id}`, section, title, run, timeout: 3_600_000 });
};

const newSid = (): string => `t${Math.random().toString(36).slice(2, 12).padEnd(10, "0")}`;

async function pair(env: ReceiverAppEnv, sender: LiveSender): Promise<void> {
  const { person, wait } = env;
  sender.start(env.target);
  const outcome = sender.events.next((e) => e.event === "paired" || e.event === "failed", "the receiver's decision", wait * 1000);
  outcome.catch(() => {});
  const first = await Promise.race([outcome, sender.events.next((e) => e.event === "pair.state" && e["body"].state === "pending", "pair.state", 15_000)]);
  let done = first;
  if (first.event === "pair.state") {
    let state = first["body"];
    if (state.method === undefined) {
      const next = await Promise.race([outcome, waitForPerson(person, wait, `"${sender.name}" waits behind another prompt. Answer that one first.`, sender.events.next((e) => e.event === "pair.state" && e["body"].method !== undefined, "a prompt for this sender", wait * 1000))]);
      if (next.event === "pair.state") state = next["body"];
    }
    done =
      state.method === "number"
        ? await waitForPerson(person, wait, `The receiver shows a two-digit number for "${sender.name}". Type it here and press Enter, or answer the prompt on the receiver.`, outcome, (line) => {
            void sender.ask("pair.answer", { number: line.replace(/\D/g, "").slice(0, 2) }).then((a) => {
              if (a["type"] === "error") person.say("The receiver says that this is not the number.");
            });
          })
        : await waitForPerson(person, wait, `The receiver should ask about "${sender.name}". Allow it on its screen, or with POST /v1/approval on its local API.`, outcome);
  }
  if (done.event === "failed") fail("the receiver did not let the sender in", "an accepted sender", `failed with reason ${done["reason"]}`);
  env.paired.add(sender);
  await sender.until((s) => s["state"] !== undefined, "a state");
}

const need = (env: ReceiverAppEnv, sender: LiveSender): void => {
  if (!env.paired.has(sender)) skip(`"${sender.name}" was not let in`);
};
const needCast = (env: ReceiverAppEnv): void => {
  need(env, env.ada);
  if (env.sid === "") skip(env.media ? "nothing is being cast" : "it needs --media <url>");
};
const isImage = (env: ReceiverAppEnv): boolean => env.mime?.startsWith("image/") ?? /\.(png|jpe?g|gif|webp)$/i.test(new URL(env.media ?? "http://x").pathname);

test("pair", "8", "The first sender pairs", (env) => pair(env, env.ada));

test("opening", "10.2", "It says what it can do and what it is doing", async (env) => {
  need(env, env.ada);
  check(Array.isArray(env.ada.caps["modes"]) && env.ada.caps["modes"].length > 0, "caps has no modes", "url, mirror or file", env.ada.caps);
  equal(typeof env.ada.status["rev"], "number", "the type of rev");
});

test("second-sender", "8.4", "A second sender pairs with the same link or code", (env) => {
  need(env, env.ada);
  return pair(env, env.bo);
});

test("requests", "14", "It answers ping, and an unknown request with unsupported", async (env) => {
  need(env, env.ada);
  await env.ada.ok("ping");
  const a = await env.ada.ask("later.request", { a: 1 });
  equal([a["type"], a["body"].code], ["error", "unsupported"], "the answer to an unknown request");
});

test("cast", "11", "It plays a URL", async (env) => {
  need(env, env.ada);
  if (!env.media) return skip("it needs --media <url>");
  if (!env.ada.caps["modes"].includes("url")) return skip("this receiver does not list the mode url");
  const running = env.ada.status["session"];
  const sid = newSid();
  await env.ada.ok("session.open", { sid, mode: "url", ...(running ? { takeover: running.sid } : {}) });
  env.sid = sid;
  await env.ada.ok("media.load", { sid, url: env.media, title: "Conformance test", ...(env.mime ? { mime: env.mime } : {}) });
  const s = await env.ada.until((b) => b["session"]?.sid === sid && ["playing", "error"].includes(b["state"]), "state playing", 45_000);
  if (s["state"] === "error") {
    env.sid = "";
    fail(`the receiver could not play ${env.media}`, "state playing", show(s["error"]));
  }
  equal(s["session"].owner.id, env.ada.identity.deviceId, "the owner of the session");
  check(!JSON.stringify(s).includes(env.media), "status has the media URL", "no URL", s);
});

test("both-see-it", "10.5", "Both senders get the same status", async (env) => {
  needCast(env);
  need(env, env.bo);
  const s = await env.bo.until((b) => b["session"]?.sid === env.sid && b["state"] === "playing", "the cast of the other sender");
  equal(s["session"].owner.name, env.ada.name, "the owner's name");
});

test("status-while-playing", "10.5", "status keeps coming, and its position moves", async (env) => {
  needCast(env);
  if (isImage(env)) skip("a picture has no position");
  const first = await env.ada.events.next((e) => e.event === "status" && e["body"].state === "playing", "a status while playing", 11_000);
  await sleep(1500);
  env.ada.events.clear();
  const second = await env.ada.events.next((e) => e.event === "status" && e["body"].state === "playing", "another status within 10 seconds", 11_000);
  check(second["body"].media.position > first["body"].media.position, "position stands still", `more than ${first["body"].media.position}`, second["body"].media.position);
});

test("controls", "11", "The other sender can pause, seek, play and set the volume, and both see it", async (env) => {
  needCast(env);
  need(env, env.bo);
  if (isImage(env)) skip("a picture cannot be paused or sought in");
  const { ada, bo, sid } = env;
  await bo.ok("pause", { sid });
  for (const s of [ada, bo]) await s.until((b) => b["state"] === "paused", "state paused");
  if (ada.status["media"].seekable) {
    await bo.ok("seek", { sid, position: 5000 });
    for (const s of [ada, bo]) await s.until((b) => Math.abs((b["media"]?.position ?? 0) - 5000) < 3000 && b["state"] === "paused", "position about 5000, still paused", 8000);
  }
  await bo.ok("play", { sid });
  for (const s of [ada, bo]) await s.until((b) => b["state"] === "playing", "state playing", 10_000);
  if (ada.caps["volume"] !== true) return;
  const before = ada.status["volume"].level as number;
  const level = before === 30 ? 31 : 30;
  await bo.ok("volume", { level });
  for (const s of [ada, bo]) await s.until((b) => b["volume"].level === level, `level ${level}`);
  await ada.ok("volume", { level: before });
});

test("takeover", "11", "Someone else's cast is busy, and can be taken over by name", async (env) => {
  needCast(env);
  need(env, env.bo);
  const { ada, bo, sid } = env;
  const mine = newSid();
  const busy = await bo.ask("session.open", { sid: mine, mode: "url" });
  equal([busy["body"].code, busy["body"].owner], ["busy", ada.name], "the answer to a session.open during someone else's cast");
  await bo.ok("session.open", { sid: mine, mode: "url", takeover: sid });
  env.sid = mine;
  const closed = await ada.events.next((e) => e.event === "session.close", "session.close for the first sender");
  equal(closed["body"], { sid, reason: "replaced" }, "session.close");
  await bo.ok("media.load", { sid: mine, url: env.media, ...(env.mime ? { mime: env.mime } : {}) });
  await bo.until((b) => b["session"]?.sid === mine && b["state"] === "playing", "state playing", 45_000);
});

test("stop", "11", "Anyone can stop it, and both see that nothing plays", async (env) => {
  needCast(env);
  await env.ada.ok("stop", { sid: env.sid });
  env.sid = "";
  for (const s of [env.ada, env.bo]) if (env.paired.has(s)) await s.until((b) => b["state"] === "idle", "state idle");
});

test("come-back", "8.4", "A sender it has met comes back without a prompt", async (env) => {
  need(env, env.ada);
  env.ada.status = {};
  env.ada.start({ pairing: env.ada.pairing! });
  const e = await env.ada.events.next((x) => x.event === "failed" || (x.event === "pair.state" && x["body"].state !== undefined), "pair.state", 15_000);
  equal([e.event, e["body"]?.state], ["pair.state", "accepted"], "the receiver's answer to a sender it knows");
  await env.ada.until((s) => s["state"] !== undefined, "a state");
});

test("goodbye", "10.3", "pair.forget is ok, and the receiver then does not know the sender", async (env) => {
  need(env, env.ada);
  for (const s of [env.bo, env.ada]) {
    if (!env.paired.has(s)) continue;
    const pairing = s.pairing!;
    await s.ok("pair.forget");
    env.paired.delete(s);
    s.start({ pairing });
    equal((await s.events.next((e) => e.event === "failed" || e.event === "status", "the receiver's answer", 15_000))["reason"], "unpaired", "the answer to a sender that was forgotten");
  }
});

test("messages", "10", "Every message it sent has the fields and types of section 10", async (env) => {
  const wrong = [...env.ada.problems, ...env.bo.problems];
  if (env.ada.model === null) skip("no message came");
  equal(wrong, [], "the list of messages that are not right");
});

export const receiverAppTests: readonly Test<ReceiverAppEnv>[] = T;

export async function receiverMode(o: Options): Promise<number> {
  if (listed(receiverAppTests, o)) return 0;
  const [link] = o.positional;
  const { code, relay, media, ca } = o.values;
  if ((link === undefined) === (code === undefined)) throw new UsageError("Give the receiver's link, or --code with --relay.");
  if (code !== undefined && relay === undefined) throw new UsageError("--code needs --relay <relay host>, which the receiver shows next to the code.");
  const tls = o.flags.has("insecure") ? { rejectUnauthorized: false } : ca ? { ca: await Bun.file(ca).text() } : undefined;
  let mime: string | undefined;
  if (media !== undefined) {
    if (!URL.canParse(media) || !/^https?:$/.test(new URL(media).protocol)) throw new UsageError("--media is an http or https address.");
    const head = await fetch(media, { method: "HEAD", signal: AbortSignal.timeout(8000) }).catch(() => null);
    if (head?.ok) mime = head.headers.get("content-type")?.split(";")[0]?.trim() || undefined;
    else console.log("This machine cannot fetch --media itself. The receiver may still be able to.");
  }
  const env: ReceiverAppEnv = {
    person: new Terminal(),
    wait: Number(o.values["wait"] ?? 120),
    target: link === undefined ? { code: code!, relay: relay! } : { link },
    media,
    mime,
    ada: new LiveSender("Conformance A", tls),
    bo: new LiveSender("Conformance B", tls),
    sid: "",
    paired: new Set(),
  };
  console.log("Checking a receiver. The steps build on each other, so a run without --only is the usual one.\n");
  try {
    return await runMode("receiver", link ?? code!, receiverAppTests, o, { lanes: 1, env: async () => env });
  } finally {
    env.ada.model?.stop();
    env.bo.model?.stop();
  }
}
