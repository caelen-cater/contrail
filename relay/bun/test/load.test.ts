import { expect, test } from "bun:test";
import { readEnvelope } from "@contrail/relay-core";
import { Device, envelope, signIn, start } from "./helpers.ts";

/** A class of sixty, all mirroring to one display and all setting up at once. */
test("60 senders in one room, each with a steady stream of envelopes in both directions", async () => {
  const SENDERS = 60;
  const EACH = 100;
  const EVERY_MS = 25;
  // The receiver answers one in five, which takes it close to what one socket may send.
  const ANSWERED = 5;
  const relay = await start();
  const tv = new Device();
  const receiver = await signIn(relay.http, tv, tv.id);

  const joining = performance.now();
  const phones = Array.from({ length: SENDERS }, () => new Device());
  const senders = await Promise.all(phones.map((phone) => signIn(relay.http, phone, tv.id)));
  const joined = performance.now() - joining;
  expect(senders.every(({ ready }) => ready["online"] === true)).toBe(true);

  const lastFrom = new Map<string, number>();
  let received = 0;
  receiver.socket.onmessage = ({ data }) => {
    const { from, type, seq, body } = readEnvelope(new Uint8Array(data as ArrayBuffer))!;
    if (type !== "msg") return;
    expect(seq).toBe((lastFrom.get(from) ?? -1) + 1);
    lastFrom.set(from, Number(seq));
    received++;
    if (Number(seq) % ANSWERED === 0) receiver.send(envelope({ from: tv.id, to: from, type, seq, body }));
  };

  const delays: number[] = [];
  const body = crypto.getRandomValues(new Uint8Array(2_000));
  const finished = senders.map(
    (sender, n) =>
      new Promise<void>((resolve) => {
        const sentAt: number[] = [];
        let next = 0;
        sender.socket.onmessage = ({ data }) => {
          const { seq, type } = readEnvelope(new Uint8Array(data as ArrayBuffer))!;
          expect([type, seq]).toEqual(["msg", next]);
          delays.push(performance.now() - sentAt[next]!);
          next += ANSWERED;
          if (next >= EACH) resolve();
        };
        const timer = setInterval(() => {
          if (sentAt.length === EACH) return clearInterval(timer);
          sender.send(envelope({ from: phones[n]!.id, to: tv.id, seq: sentAt.length, body }));
          sentAt.push(performance.now());
        }, EVERY_MS);
      }),
  );
  await Promise.all(finished);
  // The last few that get no answer are still on their way.
  for (let i = 0; i < 50 && received < SENDERS * EACH; i++) await Bun.sleep(20);

  delays.sort((a, b) => a - b);
  const [median, p99] = [delays[delays.length >> 1]!, delays[Math.floor(delays.length * 0.99)]!];
  console.log(`joined in ${joined.toFixed(0)} ms, ${received} envelopes up, ${delays.length} back, median ${median.toFixed(1)} ms, p99 ${p99.toFixed(1)} ms`);
  expect(received).toBe(SENDERS * EACH);
  expect(delays).toHaveLength((SENDERS * EACH) / ANSWERED);
  // Far above what it takes, so that a busy machine does not fail the test.
  expect(p99).toBeLessThan(500);
}, 30_000);
