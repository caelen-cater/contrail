import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { generate, serialise } from "./generate.ts";

export const VECTOR_DIR = join(import.meta.dir, "../../../vectors");

/** Names of the files that differ from what the generator makes. */
export async function staleFiles(dir = VECTOR_DIR): Promise<string[]> {
  const wanted = generate();
  const stale: string[] = [];
  for (const [name, content] of wanted) {
    const file = Bun.file(join(dir, name));
    if (!(await file.exists()) || (await file.text()) !== serialise(content)) stale.push(name);
  }
  for (const name of await readdir(dir)) if (name.endsWith(".json") && !wanted.has(name)) stale.push(name);
  return stale;
}

if (import.meta.main) {
  if (process.argv.includes("--check")) {
    const stale = await staleFiles();
    if (stale.length > 0) {
      console.error(`Out of date: ${stale.join(", ")}. Run "bun run vectors" in spec/conformance.`);
      process.exit(1);
    }
    console.log("The vector files are up to date.");
  } else {
    await mkdir(VECTOR_DIR, { recursive: true });
    let cases = 0;
    const files = generate();
    for (const [name, content] of files) {
      cases += content.cases.length;
      await Bun.write(join(VECTOR_DIR, name), serialise(content));
    }
    console.log(`Wrote ${files.size} files with ${cases} cases to ${VECTOR_DIR}`);
  }
}
