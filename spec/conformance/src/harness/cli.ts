import type { Options } from "../options.ts";
import { printList, printResult, summarise, writeJson } from "./report.ts";
import { type RunOptions, type Test, matcher, runTests } from "./runner.ts";

/** The part that every mode shares: --list, --only, --json, the summary and the exit code. */
export async function runMode<Env>(
  mode: string,
  target: string,
  tests: readonly Test<Env>[],
  o: Options,
  run: Omit<RunOptions<Env>, "only" | "slow" | "limits" | "onResult">,
): Promise<number> {
  const verbose = o.flags.has("verbose");
  const started = performance.now();
  const results = await runTests([...tests], {
    ...run,
    only: o.values["only"],
    slow: o.flags.has("slow"),
    limits: o.flags.has("limits"),
    onResult: (r) => printResult(r, verbose),
  });
  const ms = performance.now() - started;
  const s = summarise(results, ms);
  if (o.values["json"]) await writeJson(o.values["json"], mode, target, results, ms);
  return s.failed > 0 || results.length === 0 ? 1 : 0;
}

export function listed<Env>(tests: readonly Test<Env>[], o: Options): boolean {
  if (!o.flags.has("list")) return false;
  printList([...tests], matcher(o.values["only"]));
  return true;
}
