import { expect, test } from "bun:test";
import { join } from "node:path";
import { Failure, Inbox, check, equal, skip } from "../src/harness/check.ts";
import { difference } from "../src/harness/match.ts";
import { type Test, matcher, runTests } from "../src/harness/runner.ts";

const env = async () => null;
const make = (id: string, run: Test<null>["run"], more: Partial<Test<null>> = {}): Test<null> => ({ id, section: "1", title: id, run, ...more });

test("a skipped test is never a pass, and a crash is a failure", async () => {
  const results = await runTests(
    [
      make("a.passes", async () => {}),
      make("a.skips", async () => skip("no such feature")),
      make("a.fails", async () => equal(1, 2, "the number")),
      make("a.crashes", async () => (undefined as never as { x: number }).x as never),
      make("a.hangs", () => new Promise(() => {}), { timeout: 50 }),
      make("a.slow", async () => {}, { slow: true }),
      make("a.limits", async () => {}, { limits: true }),
      make("a.cleanup-fails", async (_, t) => t.onEnd(() => check(false, "left over"))),
    ],
    { env },
  );
  expect(Object.fromEntries(results.map((r) => [r.id, r.outcome]))).toEqual({
    "a.passes": "passed",
    "a.skips": "skipped",
    "a.fails": "failed",
    "a.crashes": "failed",
    "a.hangs": "failed",
    "a.slow": "skipped",
    "a.limits": "skipped",
    "a.cleanup-fails": "failed",
  });
  expect(results.find((r) => r.id === "a.skips")!.reason).toBe("no such feature");
  expect(results.find((r) => r.id === "a.fails")).toMatchObject({ expected: "2", actual: "1" });
});

test("--only takes a piece of an id, several of them, or a pattern", () => {
  const ids = ["relay.routing.forward", "relay.routing.order", "relay.http.cors"];
  const picks = (p: string | undefined) => ids.filter(matcher(p));
  expect(picks(undefined)).toEqual(ids);
  expect(picks("routing")).toEqual(ids.slice(0, 2));
  expect(picks("order,cors")).toEqual(ids.slice(1));
  expect(picks("relay.*.cors")).toEqual(["relay.http.cors"]);
  expect(picks("relay.routing.*")).toEqual(ids.slice(0, 2));
  expect(picks("relay.r*order")).toEqual(["relay.routing.order"]);
});

test("an inbox gives each thing to one reader, and says what came when nothing fits", async () => {
  const inbox = new Inbox<number>("somewhere");
  inbox.push(1);
  const two = inbox.next((n) => n === 2, "a two");
  inbox.push(3);
  inbox.push(2);
  expect(await two).toBe(2);
  expect(await inbox.next((n) => n === 1, "a one")).toBe(1);
  await expect(inbox.next((n) => n === 9, "a nine", 20)).rejects.toMatchObject({ message: "a nine did not come", actual: expect.stringContaining("1; 3; 2") });
  await inbox.none((n) => n === 9, "a nine", 20);
  await expect(inbox.none((n) => n === 3, "a three", 20)).rejects.toBeInstanceOf(Failure);
  inbox.break(new Failure("gone"));
  await expect(inbox.next((n) => n === 9, "a nine")).rejects.toThrow("gone");
});

test("fields that were not expected are ignored at any depth, and the rest is compared", () => {
  expect(difference({ a: { b: 1 } }, { a: { b: 1, c: 2 }, d: 3 })).toBeNull();
  expect(difference({ a: [1, 2] }, { a: [1, 2, 3] })).toContain("3 items");
  expect(difference({ a: null }, { a: undefined })).toContain("a is undefined");
  expect(difference({ a: { b: 1 } }, { a: {} })).toContain("a.b is missing");
});

const main = join(import.meta.dir, "../src/main.ts");
const run = async (...args: string[]): Promise<{ code: number; out: string }> => {
  const p = Bun.spawn(["bun", main, ...args], { stdout: "pipe", stderr: "pipe" });
  const out = (await new Response(p.stdout).text()) + (await new Response(p.stderr).text());
  return { code: await p.exited, out };
};

test("the command line: exit codes, --list, --json, and a driver that dies", async () => {
  expect((await run()).code).toBe(2);
  expect((await run("nonsense")).code).toBe(2);
  expect((await run("relay")).code).toBe(2);
  expect((await run("relay", "http://127.0.0.1:9")).code).toBe(1);
  expect((await run("vectors", "--only", "no-such-test")).code).toBe(1);

  const list = await run("client", "--list", "--role", "sender");
  expect(list.code).toBe(0);
  expect(list.out).toContain("sender.pair.code");
  expect(list.out).not.toContain("receiver.pair.code");

  const report = join(process.env["TMPDIR"] ?? "/tmp", `contrail-report-${process.pid}.json`);
  const vectors = await run("vectors", "--only", "psk", "--json", report);
  expect(vectors.code).toBe(0);
  const json = await Bun.file(report).json();
  await Bun.file(report).delete();
  expect(json).toMatchObject({ suite: "contrail-conformance", mode: "vectors", failed: 0, skipped: 0 });
  expect(json.passed).toBe(json.tests.length);

  const dead = await run("vectors", "--", "sh", "-c", "echo oh no >&2; exit 3");
  expect(dead.code).toBe(1);
  expect(dead.out).toContain("oh no");
}, 30_000);
