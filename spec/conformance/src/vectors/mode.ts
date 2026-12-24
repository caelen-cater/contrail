import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { Driver, DriverError, type DriverLike } from "../client/driver.ts";
import { equal, fail, skip } from "../harness/check.ts";
import { listed, runMode } from "../harness/cli.ts";
import { difference, show } from "../harness/match.ts";
import type { Test } from "../harness/runner.ts";
import { ModelDriver } from "../model/driver.ts";
import type { Options } from "../options.ts";
import * as P from "../protocol/index.ts";
import type { VectorCase, VectorFile } from "./types.ts";
import { VECTOR_DIR, staleFiles } from "./write.ts";

const SECTIONS: Record<string, string> = {
  identity: "3",
  verify_proof: "3",
  relay_auth: "5.2",
  "envelope.encode": "4",
  "envelope.decode": "2, 4",
  "message.encode": "10.1",
  "message.decode": "2, 10.1",
  "code.parse": "8.3",
  "link.parse": "8.2",
  "link.build": "8.2",
  "relay.host_value": "5.1",
  psk: "8.2, 8.3",
  cpace: "8.3",
  "cpace.ci": "8.3",
  noise: "9.1, 9.2",
};

const slug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** A link can be written in more than one right way, so links are compared by what they mean. */
function meaning(what: string, answer: Record<string, unknown>): unknown {
  if (what !== "link.build" || typeof answer["url"] !== "string") return answer;
  try {
    const link = P.parseLink(answer["url"]);
    return { path: new URL(answer["url"]).pathname, origin: new URL(answer["url"]).origin, ...link, secret: P.hex(link.secret) };
  } catch (e) {
    return fail("the link cannot be read back", "a link as in section 8.2", `${answer["url"]} (${e instanceof Error ? e.message : e})`);
  }
}

export async function checkCase(driver: DriverLike, what: string, c: VectorCase): Promise<void> {
  let answer: Record<string, unknown>;
  try {
    answer = await driver.call(what, c.in);
  } catch (e) {
    if (!(e instanceof DriverError)) throw e;
    if (e.code === "unknown") return skip(`the driver does not know "${what}"`);
    if (c.error) return;
    return fail(`${what} refused what it has to accept: ${show(c.in)}`, show(c.out), `error ${e.code}`);
  }
  if (c.error) {
    const { id: _, ok: __, ...rest } = answer;
    return fail(`${what} accepted what it has to refuse: ${show(c.in)}`, "an error", show(rest));
  }
  const wrong = difference(meaning(what, c.out!), meaning(what, answer));
  if (wrong) fail(`${what} gave the wrong answer: ${wrong}. The input was ${show(c.in)}`, show(c.out), show(Object.fromEntries(Object.keys(c.out!).map((k) => [k, answer[k]]))));
}

export async function vectorTests(dir = VECTOR_DIR): Promise<Test<DriverLike>[]> {
  const tests: Test<DriverLike>[] = [];
  for (const name of (await readdir(dir)).filter((n) => n.endsWith(".json")).sort()) {
    const file = (await Bun.file(join(dir, name)).json()) as VectorFile;
    for (const c of file.cases)
      tests.push({
        id: `vectors.${name.replace(/\.json$/, "")}.${slug(c.name)}`,
        section: SECTIONS[file.do] ?? "2",
        title: `${file.do}: ${c.name}`,
        run: (driver) => checkCase(driver, file.do, c),
      });
  }
  return tests;
}

export async function vectorsMode(o: Options): Promise<number> {
  const tests = await vectorTests();
  const own = o.command.length === 0;
  if (own)
    tests.push({
      id: "vectors.files-are-current",
      section: "2",
      title: "The files are what the generator makes",
      run: async () => equal(await staleFiles(), [], "the list of files that are out of date"),
    });
  if (listed(tests, o)) return 0;
  const driver = own ? new ModelDriver() : new Driver(o.command);
  try {
    const hello = await driver.call("hello");
    console.log(`Checking ${own ? "the suite's own code" : `${hello["name"]} ${hello["version"]}`} against ${VECTOR_DIR}\n`);
    if (hello["vectors"] !== true) {
      console.error("This driver says that it has no functions for the vectors.");
      return 1;
    }
    return await runMode("vectors", own ? "self" : o.command.join(" "), tests, o, { lanes: 8, env: async () => driver });
  } finally {
    await driver.stop();
  }
}
