import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Validator } from "@seriousme/openapi-schema-validator";
import * as P from "../src/protocol/index.ts";
import { ApiChecker, loadSpec } from "../src/schema/openapi.ts";
import { messageProblem } from "../src/schema/messages.ts";
import { SAMPLES } from "../src/schema/samples.ts";
import { SAMPLE_MESSAGES } from "../src/vectors/generate.ts";

const CDDL_FILE = join(import.meta.dir, "../../contrail.cddl");
const cddl = await Bun.file(CDDL_FILE).text();

/** Rules that only name a type, a group or a part that other rules cover. */
const PARTS = new Set(
  "start device-id relay-id channel-id key32 signature ms percent name title url sid public-half extra msg relay-error-ref video-cap file-ref file-read file-cancel".split(" "),
);

test("there is a sample of every structure in contrail.cddl", () => {
  const rules = [...cddl.matchAll(/^([a-z][a-z0-9-]*)(?:<[^>]*>)?\s*=/gm)].map((m) => m[1]!);
  expect(rules.length).toBeGreaterThan(50);
  expect(rules.filter((r) => !PARTS.has(r) && !SAMPLES[r])).toEqual([]);
  expect(Object.keys(SAMPLES).filter((s) => !rules.includes(s))).toEqual([]);
});

const ruby = Bun.which("ruby");
const hasCddl = ruby !== null && Bun.spawnSync([ruby, "-e", 'require "cddl"']).exitCode === 0;

test.skipIf(!hasCddl)(
  "contrail.cddl takes every good sample and no bad one (needs Ruby and: gem install cddl -v 0.12.14)",
  async () => {
    const jobs = Object.entries(SAMPLES).flatMap(([rule, { good, bad }]) =>
      [...good.map((value) => ({ value, ok: true })), ...bad.map((value) => ({ value, ok: false }))].map((j) => ({ rule, ...j })),
    );
    const check = async (part: typeof jobs): Promise<boolean[]> => {
      const run = Bun.spawn([ruby!, join(import.meta.dir, "cddl-check.rb"), CDDL_FILE], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
      run.stdin.write(JSON.stringify(part.map(({ rule, value }) => ({ rule, cbor: P.hex(P.encode(value)) }))));
      run.stdin.end();
      const answers = (await new Response(run.stdout).json()) as boolean[];
      expect(await run.exited).toBe(0);
      expect(answers.length).toBe(part.length);
      return answers;
    };
    // Reading the CDDL takes most of the time, once for each rule, so four processes share the rules.
    const rules = Object.keys(SAMPLES);
    const parts = [0, 1, 2, 3].map((n) => jobs.filter((j) => rules.indexOf(j.rule) % 4 === n));
    const results = new Map((await Promise.all(parts.map(async (part) => (await check(part)).map((ok, i) => [part[i]!, ok] as const)))).flat());
    const wrong = jobs.filter((j) => results.get(j) !== j.ok).map((j) => `${j.rule} ${j.ok ? "refuses" : "takes"} ${JSON.stringify(P.toJson(j.value))}`);
    expect(wrong).toEqual([]);
  },
  55_000,
);

test("the suite's own message check agrees with the samples", () => {
  for (const [name, m] of SAMPLE_MESSAGES) {
    const either = messageProblem(m, "sender") === null || messageProblem(m, "receiver") === null;
    expect({ name, either }).toEqual({ name, either: true });
  }
  expect(messageProblem({ type: "seek", body: {} }, "sender")).toContain("position is missing");
  expect(messageProblem({ type: "status", body: {} }, "sender")).toContain("does not send");
});

describe("OpenAPI", () => {
  for (const name of ["relay", "receiver"] as const)
    test(`${name}.yaml is valid OpenAPI 3.1, and its schemas compile`, async () => {
      const spec = await loadSpec(name);
      const result = await new Validator().validate(structuredClone(spec));
      expect(result).toMatchObject({ valid: true });
      const checker = new ApiChecker(spec);
      for (const schema of Object.keys(spec["components"].schemas)) checker.schema(schema);
    });

  test("the checker sees what is wrong with an answer", async () => {
    const api = await ApiChecker.load("relay");
    const json = "application/json";
    const none = new Headers();
    const error = { error: { code: "rate_limited", message: "x" } };
    expect(api.problem("GET", "/v1/pair/code/K7", 200, json, { deviceId: "a".repeat(20) }, none)).toBeNull();
    expect(api.problem("GET", "/v1/pair/code/K7", 200, json, { deviceId: "A".repeat(20) }, none)).toContain("pattern");
    expect(api.problem("GET", "/v1/pair/code/K7", 200, "text/html", {}, none)).toContain("content type");
    expect(api.problem("GET", "/v1/pair/code/K7", 429, json, error, none)).toContain("Retry-After");
    expect(api.problem("GET", "/v1/pair/code/K7", 429, json, error, new Headers({ "Retry-After": "7" }))).toBeNull();
    expect(api.problem("GET", "/no/such/route", 404, json, { message: "x" }, none)).toContain("required");
    expect(api.problem("POST", "/v1/pair/code", 201, json, {}, none)).toContain("no 201");
    expect(api.problem("GET", "/.well-known/contrail", 200, json, { software: "x", protocol: [], host: "x", features: [], maxEnvelope: 1 }, none)).toContain("protocol");
  });
});
