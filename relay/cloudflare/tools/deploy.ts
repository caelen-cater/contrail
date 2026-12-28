/**
 * Deploys what tools/build.ts has put together, so that no page ever asks for a file that is not there yet.
 *
 *   bun tools/deploy.ts [what "wrangler deploy" takes]
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { keep, withOldPages } from "./keep";

/** How long a deployment may take until every one of Cloudflare's computers that answers us has it. */
const SPREAD = 30_000;

const here = resolve(import.meta.dir, "..");
const out = join(here, "dist");
const [host] = readFileSync(join(here, "wrangler.toml"), "utf8").match(/(?<=^HOSTS = ")[^" ]+/m) ?? [];
if (!host) throw new Error("wrangler.toml has no HOSTS");
const live = `https://${host}`;

const { kept, missed, fresh } = await keep(out, live);
console.log(`${fresh.length} new files, and ${kept.length} of earlier deployments stay for now.`);
if (missed.length) console.log(`These could not be fetched and end here: ${missed.join(", ")}`);

const putNewPagesBack = fresh.length > 0 ? await withOldPages(out, live) : undefined;
if (putNewPagesBack) {
  try {
    deploy();
    await Bun.sleep(SPREAD);
    await untilThere(fresh);
  } finally {
    putNewPagesBack();
  }
}
deploy();

function deploy(): void {
  const { exitCode } = Bun.spawnSync(["bunx", "wrangler", "deploy", ...process.argv.slice(2)], { cwd: here, stdio: ["inherit", "inherit", "inherit"] });
  if (exitCode !== 0) throw new Error(`wrangler ended with ${exitCode}`);
}

/** Every file, three times in a row. */
async function untilThere(names: string[]): Promise<void> {
  const until = Date.now() + 120_000;
  for (let good = 0; good < 3; ) {
    const answers = await Promise.all(names.map((name) => fetch(`${live}/${name}`, { method: "HEAD" }).then(({ ok }) => ok, () => false)));
    good = answers.every(Boolean) ? good + 1 : 0;
    if (Date.now() > until) return console.log("Some of the new files do not answer yet. The pages go up all the same.");
    if (good < 3) await Bun.sleep(1_000);
  }
}
