import { networkInterfaces } from "node:os";
import { Inbox, check, equal, fail, skip, sleep } from "../harness/check.ts";
import { listed, runMode } from "../harness/cli.ts";
import { show } from "../harness/match.ts";
import type { Test } from "../harness/runner.ts";
import { ModelReceiver, type ReceiverFault } from "../model/receiver.ts";
import type { Options } from "../options.ts";
import * as P from "../protocol/index.ts";
import { ModelRelay } from "../relay/model.ts";
import { messageProblem } from "../schema/messages.ts";
import { type Candidate, FileReader } from "./file.ts";
import { type Person, Terminal, waitForPerson } from "./person.ts";

type Body = Record<string, any>;
interface Event {
  event: string;
  [key: string]: any;
}

/** A pretend receiver whose player is a clock. */
export class Stage {
  readonly events = new Inbox<Event>("the sender app", (e) => `${e.event} ${show({ ...e, event: undefined })}`);
  readonly messages = new Inbox<P.Message>("the sender app", (m) => `${m.type} ${show(P.toJson(m.body))}`);
  readonly problems: string[] = [];
  readonly relay: ModelRelay;
  readonly receiver: ModelReceiver;
  link = "";
  code: string | null = null;
  /** Whoever wants to hear of the app's ICE candidates, and the ones that nobody has heard yet. */
  onCandidate: ((candidate: Candidate) => void) | null = null;
  private base = 0;
  private since = 0;
  private state = "idle";
  readonly duration = 600_000;

  constructor(
    port: number,
    readonly address: string,
    faults: ReceiverFault[] = [],
  ) {
    this.relay = new ModelRelay({ port, hostname: "0.0.0.0" });
    const p = this.relay.server.port;
    this.relayHost = P.relayHostOf(new URL(`http://${address}:${p}`));
    this.relay.accept(P.hostValue(this.relayHost));
    this.receiver = new ModelReceiver({
      relay: `localhost:${p}`,
      linkRelay: this.relayHost,
      identity: P.newIdentity(),
      name: "Conformance receiver",
      faults,
      policy: { approvalMethod: "number", rotateCode: false },
      caps: {
        modes: ["url", "mirror", "file"],
        video: [{ codec: "h264", width: 1920, height: 1080, fps: 30 }],
        audio: ["opus"],
        mime: ["video/mp4", "video/webm", "audio/mpeg", "audio/mp4", "application/vnd.apple.mpegurl", "image/png", "image/jpeg"],
        screen: { width: 1920, height: 1080 },
        volume: true,
      },
      position: () => this.position,
      seen: (_, m) => {
        const wrong = messageProblem(m, "sender");
        if (wrong) this.problems.push(`${m.type}: ${wrong}`);
        this.messages.push(m);
      },
      emit: (event, fields) => this.happened({ event, ...fields }),
    });
  }

  readonly relayHost: string;

  private get position(): number {
    return Math.min(this.duration, Math.round(this.base + (this.state === "playing" ? performance.now() - this.since : 0)));
  }

  private play(state: string, base = this.position): void {
    this.base = base;
    this.since = performance.now();
    this.state = state;
    this.receiver.player(state, { position: base, duration: this.duration, live: false, seekable: true });
  }

  private happened(e: Event): void {
    if (e.event === "offer") {
      this.link = e["url"];
      this.code = e["code"];
    }
    if (e.event === "player") {
      const { order } = e;
      if (order === "load") setTimeout(() => this.play("playing", e["startAt"] ?? 0), 400);
      if (order === "pause") queueMicrotask(() => this.play("paused"));
      if (order === "play") queueMicrotask(() => this.play("playing"));
      if (order === "seek") queueMicrotask(() => this.play(this.state, e["position"]));
      if (order === "close") this.state = "idle";
      if (order === "rtc.ice") this.onCandidate?.(e as unknown as Candidate);
    }
    this.events.push(e);
  }

  async stop(): Promise<void> {
    this.receiver.stop();
    await sleep(100);
    await this.relay.stop();
  }
}

export interface SenderAppEnv {
  person: Person;
  wait: number;
  stage: Stage;
  /** Whether there is a file that the app can send. */
  file: boolean;
  paired: boolean;
  casting: boolean;
}

const T: Test<SenderAppEnv>[] = [];
const test = (id: string, section: string, title: string, run: (env: SenderAppEnv) => Promise<void>): void => {
  T.push({ id: `app.${id}`, section, title, run, timeout: 3_600_000 });
};

const message = (env: SenderAppEnv, type: string): Promise<P.Message> => env.stage.messages.next((m) => m.type === type, type, env.wait * 1000 + 1000);
const order = (env: SenderAppEnv, name: string): Promise<Event> =>
  env.stage.events.next((e) => e.event === "player" && e["order"] === name, `the player's order ${name}`, env.wait * 1000 + 1000);
const ask = <T>(env: SenderAppEnv, what: string, work: Promise<T>): Promise<T> => {
  work.catch(() => {});
  return waitForPerson(env.person, env.wait, what, work);
};
const needPaired = (env: SenderAppEnv): void => {
  if (!env.paired) skip("the app has not paired");
};
const needCast = (env: SenderAppEnv): void => {
  needPaired(env);
  if (!env.casting) skip("the app has not cast a URL");
};

test("connect", "8, 9", "The app connects through the relay and finishes a handshake", async (env) => {
  const { stage } = env;
  const hello = await ask(
    env,
    `Open this link in your sender app:\n\n     ${stage.link}\n\n     or type the code ${stage.code} with the relay ${stage.relayHost}`,
    message(env, "hello"),
  );
  check((hello.body["proto"] as unknown[])?.includes(1), "hello does not list protocol version 1", "a list with 1", hello.body["proto"]);
  check(hello.id !== undefined, "hello has no id, so it cannot be answered", "an id", hello);
});

test("approval", "8.4", "The app asks for the number and sends it in pair.answer", async (env) => {
  const { stage } = env;
  const { number } = await stage.events.next((e) => e.event === "approval", "the prompt", 5000);
  const answer = await ask(env, `The app should now ask for a number. Type ${number} into it.`, message(env, "pair.answer"));
  equal(answer.body["number"], number, "the number the app sent. Typing it again is fine");
  await stage.messages.next((m) => m.type === "caps", "the app's caps after it was accepted", 10_000);
  env.paired = true;
});

test("cast", "11", "The app casts a URL: session.open, then media.load", async (env) => {
  needPaired(env);
  const open = await ask(env, "Cast the address of a video in the app. Any http or https address will do: the pretend receiver does not fetch it.", message(env, "session.open"));
  equal(open.body["mode"], "url", "the mode of session.open");
  const load = await message(env, "media.load");
  equal(load.body["sid"], open.body["sid"], "sid of media.load");
  check(/^https?:\/\//.test(String(load.body["url"])), "media.load has no http address", "http or https", load.body["url"]);
  env.casting = true;
});

test("pause", "11", "Pause in the app sends pause", async (env) => {
  needCast(env);
  await ask(env, "The app should show a video that plays. Press pause in it.", order(env, "pause"));
});
test("seek", "11", "Seeking in the app sends seek", async (env) => {
  needCast(env);
  const { position } = await ask(env, "Seek to somewhere in the middle. The video is 10 minutes long.", order(env, "seek"));
  check(position > 0 && position <= env.stage.duration, "position is outside the video", `up to ${env.stage.duration}`, position);
});
test("play", "11", "Play in the app sends play", async (env) => {
  needCast(env);
  await ask(env, "Press play.", order(env, "play"));
});
test("volume", "11", "The volume in the app sends volume", async (env) => {
  needCast(env);
  await ask(env, "Change the volume in the app.", order(env, "volume"));
});

test("resume", "9.5", "After its socket drops, the app comes back by itself and says hello again", async (env) => {
  needPaired(env);
  const { stage } = env;
  stage.messages.clear();
  if (stage.relay.dropSenders(stage.receiver.id) === 0) skip("the app is not connected through the relay");
  env.person.say("The suite has cut the app's connection. Nothing to do: the app should come back by itself.");
  await stage.messages.next((m) => m.type === "hello", "hello after the drop", 20_000);
});

test("stop", "11", "Stopping in the app ends the session", async (env) => {
  needCast(env);
  await ask(env, "Stop the cast in the app.", order(env, "close"));
  env.casting = false;
});

test("mirror", "12", "The app mirrors: rtc.offer with gen 1, and H.264 constrained baseline in it", async (env) => {
  needPaired(env);
  const offer = await ask(env, "If the app can mirror a screen or a camera, start that now. It will fail, because there is no picture at this end. Press Enter here if the app cannot.", message(env, "rtc.offer"));
  equal(offer.body["gen"], 1, "gen of the first offer");
  const sdp = String(offer.body["sdp"]);
  const wrong = offerProblem(sdp);
  if (wrong) fail(`the offer is not right: ${wrong}`, "an offer as in section 12", sdp.slice(0, 200));
  env.stage.receiver.endByReceiver();
});

/** What section 12 asks of an offer. */
export function offerProblem(sdp: string): string | null {
  const video = sdp.split(/\r?\nm=/).find((part) => part.startsWith("video") || part.startsWith("m=video"));
  if (!video) return "it has no video";
  if (!/^a=group:BUNDLE /m.test(sdp)) return "it has no BUNDLE group";
  if (!/^a=(sendonly|sendrecv)\s*$/m.test(video)) return "its video is not sent";
  const h264 = [...video.matchAll(/^a=rtpmap:(\d+) H264\/90000/gm)].map((m) => m[1]);
  if (h264.length === 0) return "it does not have H.264";
  const good = h264.some((pt) => {
    const fmtp = new RegExp(`^a=fmtp:${pt} (.*)$`, "m").exec(video)?.[1] ?? "";
    return /packetization-mode=1/.test(fmtp) && /profile-level-id=42[c-fC-F4-7][0-9a-fA-F]/.test(fmtp);
  });
  return good ? null : "it has no H.264 in constrained baseline with packetization mode 1";
}

test("file", "13", "The app answers every read of a file it sends, one at the end of it too", async (env) => {
  if (!env.file) skip("it takes a file for the app to send. Run with --file");
  needPaired(env);
  const { stage } = env;
  const before = new Set(stage.events.history.map(({ item }) => item));
  const now = (name: string): Promise<Event> => stage.events.next((e) => e["order"] === name && !before.has(e), `the player's order ${name}`, env.wait * 1000 + 1000);
  const reader = new FileReader();
  stage.onCandidate = (candidate) => reader.heard(candidate);
  try {
    const load = await ask(env, "Send a photo or a video from this device. It will not be seen here. Press Enter here if the app cannot.", now("load"));
    if (load["url"]) skip("the app serves the file over HTTP, as an app on the same network may");
    const { gen, sdp } = await now("rtc.offer");
    stage.receiver.rtcAnswer(gen, await reader.answer(sdp));
    await reader.examine(load["file"]);
  } finally {
    stage.onCandidate = null;
    stage.receiver.endByReceiver();
    await reader.close();
  }
});

test("messages", "10", "Every message the app sent has the fields and types of section 10", async (env) => {
  if (env.stage.messages.history.length === 0) skip("no message came");
  equal(env.stage.problems, [], "the list of messages that are not right");
});

export const senderAppTests: readonly Test<SenderAppEnv>[] = T;

function networkAddress(): string {
  for (const list of Object.values(networkInterfaces()))
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) return a.address;
  return "localhost";
}

export async function senderMode(o: Options): Promise<number> {
  if (listed(senderAppTests, o)) return 0;
  const stage = new Stage(Number(o.values["port"] ?? 0), o.values["host"] ?? networkAddress());
  const env: SenderAppEnv = { person: new Terminal(), wait: Number(o.values["wait"] ?? 120), stage, file: o.flags.has("file"), paired: false, casting: false };
  try {
    await stage.events.next((e) => e.event === "offer" && e["code"] !== null, "the pretend receiver", 10_000);
    console.log(`A relay is running at ${stage.relayHost}, with a pretend receiver on it.`);
    console.log("The steps build on each other, so a run without --only is the usual one.");
    return await runMode("sender", stage.relayHost, senderAppTests, o, { lanes: 1, env: async () => env });
  } finally {
    await stage.stop();
  }
}
