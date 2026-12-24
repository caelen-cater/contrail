import { Failure, Skip, within } from "./check.ts";

export interface TestContext {
  /** Lines for --verbose. They are shown with a failure too. */
  log(line: string): void;
  /** Runs when the test is over, last one first, whatever its result. */
  onEnd(cleanup: () => unknown): void;
}

export interface Test<Env> {
  /** Stable, dotted, lower case. */
  id: string;
  /** Section of PROTOCOL.md, such as "5.2". */
  section: string;
  title: string;
  /** Longest it may take, in ms. */
  timeout?: number;
  /** Waits for a minute or more: only with --slow. */
  slow?: boolean;
  /** Uses up the caller's rate limits: only with --limits. */
  limits?: boolean;
  /** Runs after the others, by itself. */
  alone?: boolean;
  run(env: Env, t: TestContext): Promise<void>;
}

export type Outcome = "passed" | "failed" | "skipped";

export interface Result {
  id: string;
  section: string;
  title: string;
  outcome: Outcome;
  ms: number;
  reason?: string;
  expected?: string;
  actual?: string;
  log: string[];
}

export interface RunOptions<Env> {
  only?: string | undefined;
  slow?: boolean;
  limits?: boolean;
  lanes?: number;
  /** Makes what a lane's tests share. Called once per lane. */
  env(lane: number): Promise<Env>;
  onResult?(result: Result): void;
}

/** A pattern is a piece of an id, or a whole id with `*` in it. */
export function matcher(pattern: string | undefined): (id: string) => boolean {
  if (pattern === undefined) return () => true;
  const options = pattern.split(",").map((p) => p.trim());
  return (id) =>
    options.some((p) =>
      p.includes("*")
        ? new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`).test(id)
        : id.includes(p),
    );
}

export async function runOne<Env>(test: Test<Env>, env: Env): Promise<Result> {
  const log: string[] = [];
  const cleanups: (() => unknown)[] = [];
  const started = performance.now();
  const base = { id: test.id, section: test.section, title: test.title, log };
  const done = (outcome: Outcome, more: Partial<Result> = {}): Result => ({
    ...base,
    outcome,
    ms: Math.round(performance.now() - started),
    ...more,
  });
  let result: Result;
  try {
    await within(test.timeout ?? 20_000, "the test", test.run(env, { log: (l) => log.push(l), onEnd: (f) => cleanups.push(f) }));
    result = done("passed");
  } catch (e) {
    result = failure(e, done);
  }
  for (const cleanup of cleanups.reverse()) {
    try {
      await within(5000, "cleaning up", Promise.resolve(cleanup()));
    } catch (e) {
      // A clean-up may hold checks of its own. It must not hide the first failure.
      if (result.outcome === "passed") result = failure(e, done);
    }
  }
  return result;
}

function failure(e: unknown, done: (outcome: Outcome, more?: Partial<Result>) => Result): Result {
  if (e instanceof Skip) return done("skipped", { reason: e.message });
  if (e instanceof Failure)
    return done("failed", {
      reason: e.message,
      ...(e.expected === undefined ? {} : { expected: e.expected }),
      ...(e.actual === undefined ? {} : { actual: e.actual }),
    });
  const text = e instanceof Error ? (e.stack ?? e.message) : String(e);
  return done("failed", { reason: `the suite hit an error it did not expect: ${text}` });
}

export async function runTests<Env>(tests: Test<Env>[], options: RunOptions<Env>): Promise<Result[]> {
  const wanted = matcher(options.only);
  const results: Result[] = [];
  const add = (r: Result): void => {
    results.push(r);
    options.onResult?.(r);
  };
  const queue: Test<Env>[] = [];
  const last: Test<Env>[] = [];
  for (const test of tests) {
    if (!wanted(test.id)) continue;
    const off = test.slow && !options.slow ? "it waits for a minute or more. Run with --slow" : test.limits && !options.limits ? "it uses up this address's rate limits. Run with --limits" : null;
    if (off) add({ id: test.id, section: test.section, title: test.title, outcome: "skipped", ms: 0, reason: off, log: [] });
    else (test.alone ? last : queue).push(test);
  }
  // Longest first, so that no lane is left alone with a long test at the end.
  queue.sort((a, b) => (b.timeout ?? 0) - (a.timeout ?? 0));
  const lanes = Math.min(options.lanes ?? 8, Math.max(1, queue.length));
  let first: Env | undefined;
  await Promise.all(
    Array.from({ length: lanes }, async (_, lane) => {
      const env = await options.env(lane);
      if (lane === 0) first = env;
      for (let test = queue.shift(); test; test = queue.shift()) add(await runOne(test, env));
    }),
  );
  for (const test of last) add(await runOne(test, first!));
  const order = new Map(tests.map((t, i) => [t.id, i]));
  return results.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
}
