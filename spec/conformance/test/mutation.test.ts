import { describe, expect, test } from "bun:test";
import type { Result } from "../src/harness/runner.ts";
import type { ReceiverFault } from "../src/model/receiver.ts";
import type { SenderFault } from "../src/model/sender.ts";
import type { RelayFault } from "../src/relay/model.ts";
import { failures, runClient, runRelay } from "./support.ts";

/** Every fault, and the test that has to notice it. */
const RELAY: Record<RelayFault, string> = {
  "accepts-any-signature": "relay.signin.bad-signature",
  "accepts-any-host": "relay.signin.other-host",
  "accepts-any-role": "relay.signin.receiver-in-other-room",
  "accepts-small-order-keys": "relay.signin.small-order-key",
  "same-nonce-for-all": "relay.signin.challenge",
  "never-times-out-sign-in": "relay.signin.timeout",
  "forwards-forged-from": "relay.routing.spoofed-from",
  "lets-senders-talk": "relay.routing.sender-to-sender",
  "reaches-other-rooms": "relay.routing.rooms-are-separate",
  "re-encodes": "relay.routing.unchanged",
  "drops-unknown-types": "relay.routing.unknown-type",
  "silent-when-offline": "relay.routing.peer-offline",
  "stores-for-later": "relay.presence.receiver-arrives",
  "closes-on-unknown-relay-type": "relay.routing.to-relay-ignored",
  "ignores-malformed-frames": "relay.routing.malformed-not-cbor",
  "limit-too-low": "relay.routing.largest",
  "tells-at-once": "relay.presence.receiver-leaves",
  "never-tells": "relay.presence.receiver-leaves",
  "tells-on-replacement": "relay.presence.receiver-replaced",
  "keeps-first-receiver": "relay.presence.receiver-replaced",
  "one-socket-per-sender": "relay.presence.several-sockets",
  "errors-to-every-socket": "relay.presence.several-sockets",
  "error-without-re": "relay.routing.peer-offline",
  "no-pong": "relay.keepalive.pong",
  "grants-codes-by-name": "relay.code.not-by-name",
  "old-code-resolves": "relay.code.register",
  "code-ends-with-socket": "relay.code.outlives-socket",
  "senders-register-codes": "relay.code.receivers-only",
  "no-cors-on-errors": "relay.http.cors",
  "upgrade-before-room": "relay.http.ws-without-upgrade",
  "token-ends-with-socket": "relay.token.after-close",
  "says-peers-to-senders": "relay.signin.ready-sender",
  "no-limits": "relay.limits.turn",
  "limits-too-strict": "relay.limits.new-codes",
  "one-queue-for-the-room": "relay.limits.pake-flood",
  "turn-without-saying-so": "relay.turn.credentials",
};

const RECEIVER: Record<ReceiverFault, string> = {
  "signs-the-challenge-host": "receiver.relay.sign-in",
  "accepts-replays": "receiver.channel.replayed",
  "forged-seq-counts": "receiver.channel.altered",
  "never-replaces-the-code": "receiver.pair.five-wrong",
  "budget-resets-with-the-code": "receiver.pair.budget",
  "budget-is-not-stored": "receiver.pair.budget-survives",
  "counts-bad-shares": "receiver.pair.bad-shares",
  "tries-twice-per-exchange": "receiver.pair.one-guess-per-exchange",
  "offer-survives-a-refusal": "receiver.approval.declined",
  "shows-two-prompts": "receiver.approval.one-at-a-time",
  "acts-on-half-open-channels": "receiver.channel.half-open",
  "skips-the-proof": "receiver.pair.bad-proof",
  "answers-bye": "receiver.channel.bye-for-nothing",
  "trusts-bye": "receiver.channel.bye-envelope",
  "forgets-channels-with-the-socket": "receiver.channel.receiver-returns",
  "silent-to-version-2": "receiver.envelope.version-2",
  "silent-to-unknown-requests": "receiver.message.unknown-request",
  "status-before-the-answer": "receiver.message.answer-before-status",
  "url-in-status": "receiver.session.private-addresses",
  "poster-for-everyone": "receiver.session.private-addresses",
  "anyone-loads": "receiver.session.busy",
  "any-takeover": "receiver.session.takeover",
  "any-scheme": "receiver.session.schemes",
  "same-session-starts-again": "receiver.session.same-again",
  "same-gen-again": "receiver.rtc.generations",
  "rev-stands-still": "receiver.session.every-sender-sees",
  "says-replaced-to-nobody": "receiver.session.takeover",
  "no-fresh-token": "receiver.relay.fresh-token",
  "never-renews": "receiver.relay.renews-code",
  "drops-early-candidates": "receiver.rtc.early-candidates",
};

const SENDER: Record<SenderFault, string> = {
  "signs-the-challenge-host": "sender.relay.sign-in",
  "retries-the-code": "sender.pair.wrong-code",
  "sends-the-whole-code": "sender.pair.code",
  "takes-every-pake-b": "sender.pair.second-pake-b",
  "accepts-the-identity-share": "sender.pair.bad-share",
  "skips-the-proof": "sender.pair.bad-proof",
  "forgets-on-a-bye-envelope": "sender.resume.unpaired",
  "trusts-bye": "sender.channel.bye-envelope",
  "answers-bye": "sender.channel.bye-envelope",
  "accepts-replays": "sender.channel.replayed",
  "accepts-an-older-rev": "sender.message.older-rev",
  "never-says-hello-again": "sender.resume.same-channel",
  "hurries-back": "sender.resume.back-off",
  "old-candidates": "sender.rtc.generations",
  "silent-to-version-2": "sender.envelope.version-2",
  "silent-to-unknown-requests": "sender.message.unknown",
  "comes-back-after-4003": "sender.relay.refused",
  "gives-up-on-a-lost-channel": "sender.resume.lost-channel",
  "believes-peer-offline": "sender.relay.peer-offline",
};

/** The test has to run, and fail because of what it checks and not because of a slip in the suite. */
function expectCaught(results: Result[], id: string): void {
  expect(results.map((r) => r.id)).toContain(id);
  const r = results.find((r) => r.id === id)!;
  expect(r).toMatchObject({ id, outcome: "failed" });
  expect(r.reason).not.toContain("the suite hit an error");
}

const all = <F extends string>(faults: Record<F, string>, run: (fault: F, id: string) => Promise<Result[]>): void => {
  for (const [fault, id] of Object.entries(faults) as [F, string][])
    test.concurrent(`${fault} is caught by ${id}`, async () => expectCaught(await run(fault, id), id), 45_000);
};

// In one file with the others, so that the long waits of both overlap.
test.concurrent("the suite's own relay passes every relay test", async () => {
  const results = await runRelay([]);
  expect(failures(results)).toEqual([]);
  expect(results.filter((r) => r.outcome === "passed").length).toBeGreaterThan(55);
}, 60_000);

test.concurrent("the suite's own relay passes the limit tests that take no minute", async () => {
  const results = await runRelay([], "limits", true);
  expect(failures(results)).toEqual([]);
  expect(results.filter((r) => r.outcome === "passed").map((r) => r.id)).toEqual(["relay.limits.envelopes", "relay.limits.new-codes", "relay.limits.turn", "relay.limits.pake", "relay.limits.pake-flood"]);
}, 60_000);

test.concurrent("the suite's own client passes every client test", async () => {
  const results = await runClient({});
  expect(failures(results)).toEqual([]);
  expect(results.filter((r) => r.outcome === "passed").length).toBeGreaterThan(150);
}, 60_000);

describe("a relay that is broken on purpose", () => all(RELAY, (fault, id) => runRelay([fault], id, id.includes(".limits."))));
describe("a receiver that is broken on purpose", () => all(RECEIVER, (fault, id) => runClient({ receiver: [fault] }, id)));
describe("a sender that is broken on purpose", () => all(SENDER, (fault, id) => runClient({ sender: [fault] }, id)));
