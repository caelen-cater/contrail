/**
 * Lets the files of earlier deployments live on for a week. For some seconds after a deployment a page can still be
 * the old one, and one that is open for hours asks for its later parts by their old names. Both would find nothing.
 * `/files.json` says which files the deployment has, each with the last day on which a build had it.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const DAYS = 7;
const DAY = 86_400_000;
export type Files = Record<string, string>;

/**
 * Takes what is worth keeping from the relay at `live` into `out`, and writes the list for the next time.
 * `fresh` are the files that the relay does not have yet.
 */
export async function keep(out: string, live: string, now = Date.now()): Promise<{ kept: string[]; missed: string[]; fresh: string[] }> {
  const today = new Date(now).toISOString().slice(0, 10);
  const files: Files = Object.fromEntries(namesIn(out).map((name) => [name, today]));
  const kept: string[] = [];
  const missed: string[] = [];
  const there = await filesAt(live);
  const fresh = Object.keys(files).filter((name) => !(name in there));
  for (const [name, day] of Object.entries(there)) {
    if (name in files || !isOurs(name) || !(now - Date.parse(day) < (DAYS + 1) * DAY)) continue;
    const answer = await fetch(`${live}/${name}`, { signal: AbortSignal.timeout(30_000) }).catch(() => undefined);
    if (!answer?.ok) {
      missed.push(name);
      continue;
    }
    mkdirSync(dirname(join(out, name)), { recursive: true });
    writeFileSync(join(out, name), new Uint8Array(await answer.arrayBuffer()));
    files[name] = day;
    kept.push(name);
  }
  writeFileSync(join(out, "files.json"), JSON.stringify(files, null, 1));
  return { kept, missed, fresh };
}

async function filesAt(live: string): Promise<Files> {
  const answer = await fetch(`${live}/files.json`, { signal: AbortSignal.timeout(30_000) }).catch(() => undefined);
  const list: unknown = answer?.ok ? await answer.json().catch(() => undefined) : undefined;
  return typeof list === "object" && list !== null && !Array.isArray(list) ? (list as Files) : {};
}

const isOurs = (name: string) => /^assets\/[\w.\-/]+$/.test(name) && !name.split("/").includes("..");

function namesIn(out: string): string[] {
  if (!existsSync(join(out, "assets"))) return [];
  return readdirSync(join(out, "assets"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(out, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
    .sort();
}

/**
 * Puts the pages that `live` has now in the place of the new ones, and returns what puts the new ones back,
 * or nothing if there are no old pages. A page that is not there yet stays the new one, because nothing leads to it.
 */
export async function withOldPages(out: string, live: string): Promise<(() => void) | undefined> {
  const fresh = new Map<string, Uint8Array>();
  for (const name of readdirSync(out).filter((name) => name.endsWith(".html"))) {
    const path = name === "index.html" ? "" : name.slice(0, -".html".length);
    const answer = await fetch(`${live}/${path}`, { signal: AbortSignal.timeout(30_000) }).catch(() => undefined);
    if (!answer?.ok || !answer.headers.get("Content-Type")?.startsWith("text/html")) continue;
    fresh.set(name, readFileSync(join(out, name)));
    writeFileSync(join(out, name), new Uint8Array(await answer.arrayBuffer()));
  }
  return fresh.size === 0 ? undefined : () => fresh.forEach((page, name) => writeFileSync(join(out, name), page));
}
