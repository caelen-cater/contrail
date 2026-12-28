/**
 * Puts together the files that the Worker serves, in `dist`.
 *
 *   bun tools/build.ts          for https
 *   bun tools/build.ts --http   for "wrangler dev", whose pages also talk to sockets without encryption
 *
 * The site has / and its pages, and the web sender has /send. Until there is a site, the web sender has / too.
 * WEB_DIR, SITE_DIR and OUT_DIR name other folders.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { webHeaders } from "@contrail/relay-core";
import { QUIET } from "../src/quiet";

const HERE = resolve(import.meta.dir, "..");
const ROOT = resolve(HERE, "../..");
const folder = (name: string, usual: string) => resolve(process.env[name] ?? usual);
const web = folder("WEB_DIR", join(ROOT, "apps/web/dist"));
const site = folder("SITE_DIR", join(ROOT, "site/dist"));
const out = folder("OUT_DIR", join(HERE, "dist"));
const scheme = process.argv.includes("--http") ? "http" : "https";

/** What Cloudflare reads and does not serve. These rules are made here, for both builds. */
const RESERVED = new Set(["_headers", "_redirects", ".assetsignore"]);

function filesIn(from: string): string[] {
  return readdirSync(from, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(from, join(entry.parentPath, entry.name)));
}

function copy(from: string, rename: (path: string) => string = (path) => path): number {
  const paths = filesIn(from);
  for (const path of paths) {
    if (RESERVED.has(path)) fail(`${join(from, path)} is a file for Cloudflare. tools/build.ts writes those.`);
    const target = join(out, rename(path));
    if (existsSync(target) && !readFileSync(target).equals(readFileSync(join(from, path)))) {
      fail(`Both builds have ${relative(out, target)}, and the two are not the same. Give one of them another name.`);
    }
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(from, path), target);
  }
  return paths.length;
}

function fail(why: string): never {
  console.error(why);
  process.exit(1);
}

if (!existsSync(join(web, "index.html"))) fail(`There is no web sender in ${web}. Build it: bun run --cwd apps/web build`);
const hasSite = existsSync(join(site, "index.html"));

rmSync(out, { recursive: true, force: true });
copy(web, (path) => (path === "index.html" ? "send.html" : path));
if (hasSite) copy(site);
else copyFileSync(join(web, "index.html"), join(out, "index.html"));

// Crawlers ask for it every day, and a file that is not there would run the Worker each time.
if (!existsSync(join(out, "robots.txt"))) writeFileSync(join(out, "robots.txt"), "User-agent: *\nDisallow: /c/\nDisallow: /v1/\n");

const page = webHeaders("/any.html", scheme);
const hashed = webHeaders("/assets/any", scheme);
const unlikePages = Object.keys(page).filter((name) => page[name] !== hashed[name]);
const size = (path: string) => statSync(join(out, path)).size;
// A rule for each file, because one for the folder would also let browsers remember for a year that a file is
// missing, and right after a deployment one can be. Cloudflare takes 100 rules. The rest is asked for each time.
const kept = filesIn(out)
  .filter((path) => path.startsWith("assets/"))
  .sort((a, b) => size(b) - size(a))
  .slice(0, 90)
  .sort();
const [main] = readFileSync(join(HERE, "wrangler.toml"), "utf8").match(/(?<=^HOSTS = ")[^" ]+/m) ?? fail("wrangler.toml has no HOSTS");
writeFileSync(
  join(out, "_headers"),
  [
    // Every file gets the headers of a page. Which names are pages is up to the site, and no page may go without them.
    rule("/*", { ...page, ...QUIET }),
    ...kept.map((path) => rule(`/${path}`, { "Cache-Control": hashed["Cache-Control"]! }, unlikePages)),
    // Files are sent without encryption to whoever asks that way. A browser does it once at most.
    rule(`https://${main}/*`, { "Strict-Transport-Security": "max-age=31536000" }),
    // The Worker redirects this name, but it does not run for files.
    rule(`https://www.${main}/*`, { Refresh: `0; url=https://${main}/:splat` }),
    rule("https://:worker.:account.workers.dev/*", { "X-Robots-Tag": "noindex" }),
  ].join("\n"),
);

function rule(path: string, set: Record<string, string>, unset: string[] = []): string {
  const lines = [...unset.map((name) => `! ${name}`), ...Object.entries(set).map(([name, value]) => `${name}: ${value}`)];
  return `${path}\n${lines.map((line) => `  ${line}\n`).join("")}`;
}

const files = filesIn(out);
const megabytes = files.reduce((sum, path) => sum + size(path), 0) / 1e6;
console.log(`${files.length} files, ${megabytes.toFixed(1)} MB, in ${relative(process.cwd(), out) || out}. ${hasSite ? "The site has /." : "There is no site yet, so the web sender has / too."}`);
