import { expect, test } from "bun:test";
import { type Result, runTests } from "../src/harness/runner.ts";
import { LiveSender, type ReceiverAppEnv, receiverAppTests } from "../src/live/receiver-app.ts";
import type { Person } from "../src/live/person.ts";
import { type SenderAppEnv, Stage, offerProblem, senderAppTests } from "../src/live/sender-app.ts";
import { ModelSender } from "../src/model/sender.ts";
import * as P from "../src/protocol/index.ts";
import { fileApp } from "./file-app.ts";
import { failures } from "./support.ts";

const ready = (stage: Stage) => stage.events.next((e) => e.event === "offer" && e["code"] !== null, "an offer", 5000);

const receiverEnv = (stage: Stage, person: Person, target: ReceiverAppEnv["target"]): ReceiverAppEnv => ({
  person,
  wait: 10,
  target,
  media: "https://media.example/film.mp4",
  mime: "video/mp4",
  ada: new LiveSender("A", undefined),
  bo: new LiveSender("B", undefined),
  sid: "",
  paired: new Set(),
});

test.concurrent("receiver mode, by link, with someone who types the number", async () => {
  const stage = new Stage(0, "127.0.0.1");
  await ready(stage);
  // Reads the number off the receiver, as a person would, and gets it wrong at first.
  const person: Person = {
    say: () => {},
    listen: (take) => {
      let listening = true;
      void stage.events
        .next((e) => e.event === "approval", "a prompt", 5000)
        .then(({ number }) => {
          if (!listening) return;
          take(String((Number(number) + 1) % 100).padStart(2, "0"));
          take(` ${number} `);
        })
        .catch(() => {});
      return () => void (listening = false);
    },
  };
  const env = receiverEnv(stage, person, { link: stage.link });
  try {
    const results = await runTests([...receiverAppTests], { lanes: 1, env: async () => env });
    expect(failures(results)).toEqual([]);
    expect(results.filter((r) => r.outcome === "skipped")).toEqual([]);
  } finally {
    env.ada.model?.stop();
    env.bo.model?.stop();
    await stage.stop();
  }
}, 40_000);

/** Runs `receiver` mode with someone at the receiver who allows everyone. */
async function withAllower(stage: Stage, over: (stage: Stage) => Partial<ReceiverAppEnv>): Promise<Result[]> {
  await ready(stage);
  const person: Person = {
    say: () => void stage.events.next((e) => e.event === "approval", "a prompt", 5000).then((e) => stage.receiver.approve(e["approval"], true, true)),
    listen: () => () => {},
  };
  const env = { ...receiverEnv(stage, person, { link: stage.link }), ...over(stage) };
  try {
    return await runTests([...receiverAppTests], { lanes: 1, env: async () => env });
  } finally {
    env.ada.model?.stop();
    env.bo.model?.stop();
    await stage.stop();
  }
}

test.concurrent("receiver mode, by code, with someone who answers the prompt on the receiver, and no media", async () => {
  const results = await withAllower(new Stage(0, "127.0.0.1"), (stage) => ({ target: { code: stage.code!, relay: stage.relayHost }, media: undefined, mime: undefined }));
  expect(failures(results)).toEqual([]);
  expect(results.find((r) => r.id === "app.cast")).toMatchObject({ outcome: "skipped", reason: "it needs --media <url>" });
}, 40_000);

test.concurrent("receiver mode notices a receiver that is wrong", async () => {
  const results = await withAllower(new Stage(0, "127.0.0.1", ["says-replaced-to-nobody", "url-in-status"]), () => ({}));
  expect(results.filter((r) => r.outcome === "failed").map((r) => r.id)).toEqual(["app.cast", "app.takeover"]);
}, 40_000);

const OFFER = [
  "v=0", "o=- 1 1 IN IP4 127.0.0.1", "s=-", "t=0 0", "a=group:BUNDLE 0", "m=video 9 UDP/TLS/RTP/SAVPF 96 102", "a=sendonly",
  "a=rtpmap:96 VP8/90000", "a=rtpmap:102 H264/90000", "a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f", "",
].join("\r\n");

test.concurrent("sender mode, with an app that does what it is told", async () => {
  const stage = new Stage(0, "127.0.0.1");
  await ready(stage);
  let app!: ModelSender;
  const sid = "t0000000001";
  const send = (type: string, body: P.CborMap): void => void app.request(type, body).catch(() => {});
  const does: [string, () => void][] = [
    ["Open this link", () => (app = new ModelSender({ target: { link: stage.link }, identity: P.newIdentity(), emit: () => {} }))],
    ["Cast the address", () => (send("session.open", { sid, mode: "url" }), send("media.load", { sid, url: "https://media.example/a.mp4" }))],
    ["Press pause", () => send("pause", { sid })],
    ["Seek to", () => send("seek", { sid, position: 300_000 })],
    ["Press play", () => send("play", { sid })],
    ["Change the volume", () => send("volume", { level: 20 })],
    ["Stop the cast", () => send("stop", { sid })],
    ["Send a photo", () => {
      const file = { id: 1, name: "photo.jpg", size: 50_000 };
      const camera = fileApp(file);
      const cast = `${sid}f`;
      send("session.open", { sid: cast, mode: "file" });
      send("media.load", { sid: cast, file, mime: "image/jpeg" });
      void camera
        .offer()
        .then((sdp) => app.request("rtc.offer", { sid: cast, gen: 1, sdp }))
        .then(({ body }) => camera.answered(String(body["sdp"])));
    }],
    ["can mirror", () => (send("session.open", { sid: `${sid}m`, mode: "mirror" }), send("rtc.offer", { sid: `${sid}m`, gen: 1, sdp: OFFER }))],
  ];
  const person: Person = {
    say: (text) => {
      const number = /Type (\d\d) into it/.exec(text)?.[1];
      if (number) send("pair.answer", { number });
      else does.find(([words]) => text.includes(words))?.[1]();
    },
    listen: () => () => {},
  };
  const env: SenderAppEnv = { person, wait: 10, stage, file: true, paired: false, casting: false };
  try {
    const results = await runTests([...senderAppTests], { lanes: 1, env: async () => env });
    expect(failures(results)).toEqual([]);
    expect(results.filter((r) => r.outcome === "skipped")).toEqual([]);
  } finally {
    app.stop();
    await stage.stop();
  }
}, 40_000);

test("an offer without the baseline codec is noticed", () => {
  expect(offerProblem(OFFER)).toBeNull();
  expect(offerProblem(OFFER.replace("42e01f", "64001f"))).toContain("constrained baseline");
  expect(offerProblem(OFFER.replace("packetization-mode=1", "packetization-mode=0"))).toContain("packetization");
  expect(offerProblem(OFFER.replace("H264", "H265"))).toContain("H.264");
  expect(offerProblem(OFFER.replace("a=group:BUNDLE 0\r\n", ""))).toContain("BUNDLE");
});
