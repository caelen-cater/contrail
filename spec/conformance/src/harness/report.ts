import type { Result, Test } from "./runner.ts";

const colour = process.stdout.isTTY && !process.env["NO_COLOR"];
const paint = (code: number, text: string): string => (colour ? `\x1b[${code}m${text}\x1b[0m` : text);

export function printResult(r: Result, verbose: boolean): void {
  if (r.outcome === "passed") {
    console.log(`${paint(32, "pass")}  ${r.id}  ${paint(2, `${r.ms} ms`)}`);
  } else if (r.outcome === "skipped") {
    console.log(`${paint(33, "skip")}  ${r.id}  ${paint(2, r.reason ?? "")}`);
  } else {
    console.log(`${paint(31, "FAIL")}  ${r.id}  ${paint(2, `${r.ms} ms`)}`);
    console.log(`      ${r.title} (section ${r.section})`);
    console.log(`      what happened: ${r.reason}`);
    if (r.expected !== undefined) console.log(`      expected:      ${r.expected}`);
    if (r.actual !== undefined) console.log(`      got:           ${r.actual}`);
  }
  if ((verbose || r.outcome === "failed") && r.log.length > 0)
    for (const line of r.log.slice(verbose ? 0 : -12)) console.log(`      ${paint(2, `| ${line}`)}`);
}

export interface Summary {
  passed: number;
  failed: number;
  skipped: number;
}

export function summarise(results: Result[], ms: number): Summary {
  const count = (o: string) => results.filter((r) => r.outcome === o).length;
  const s = { passed: count("passed"), failed: count("failed"), skipped: count("skipped") };
  console.log("");
  console.log(`${s.passed} passed, ${s.failed} failed, ${s.skipped} skipped, in ${(ms / 1000).toFixed(1)} s`);
  if (s.failed > 0) {
    console.log("Failed:");
    for (const r of results) if (r.outcome === "failed") console.log(`  ${r.id}  (PROTOCOL.md, section ${r.section})`);
  }
  if (results.length === 0) console.log("No test has that name. --list shows them all.");
  return s;
}

export function printList<Env>(tests: Test<Env>[], wanted: (id: string) => boolean): void {
  for (const t of tests) {
    if (!wanted(t.id)) continue;
    const flag = t.slow ? "  [--slow]" : t.limits ? "  [--limits]" : "";
    console.log(`${t.id.padEnd(52)} ${t.section.padEnd(6)} ${t.title}${flag}`);
  }
}

export async function writeJson(path: string, mode: string, target: string, results: Result[], ms: number): Promise<void> {
  const report = {
    suite: "contrail-conformance",
    protocol: 1,
    mode,
    target,
    ms: Math.round(ms),
    passed: results.filter((r) => r.outcome === "passed").length,
    failed: results.filter((r) => r.outcome === "failed").length,
    skipped: results.filter((r) => r.outcome === "skipped").length,
    tests: results,
  };
  await Bun.write(path, `${JSON.stringify(report, null, 2)}\n`);
}
