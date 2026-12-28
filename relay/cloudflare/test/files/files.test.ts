import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestHarness, experimental_readRawConfig, type TestHarness } from "wrangler";

const HERE = resolve(import.meta.dirname, "../..");
const folder = mkdtempSync(join(tmpdir(), "contrail-files-"));

function write(name: string, files: Record<string, string>): string {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name, path)), { recursive: true });
    writeFileSync(join(folder, name, path), text);
  }
  return join(folder, name);
}

const web = write("web", { "index.html": "the web sender", "assets/web-1a2b.js": "1", "icon.svg": "<svg/>", "licences/font.txt": "OFL" });
const site = write("site", {
  "index.html": "the site",
  "apps/index.html": "apps",
  "privacy.html": "privacy",
  "404.html": "no such page",
  "assets/site-3c4d.css": "a{}",
  "licences/font.txt": "OFL",
});

function build(out: string, siteDir: string): string {
  const env = { ...process.env, WEB_DIR: web, SITE_DIR: siteDir, OUT_DIR: join(folder, out) };
  execFileSync("bun", ["tools/build.ts"], { cwd: HERE, env, stdio: "pipe" });
  return join(folder, out);
}

async function start(directory: string): Promise<TestHarness> {
  const { rawConfig } = experimental_readRawConfig({ config: join(HERE, "wrangler.toml") });
  const { assets, account_id: _, routes: __, ...config } = rawConfig;
  const harness = createTestHarness({
    root: HERE,
    workers: [
      {
        config: {
          ...config,
          dev: { upstream_protocol: "https" },
          assets: { ...assets, directory },
          vars: { ...config.vars, TOKEN_SECRET: "only-for-tests-only-for-tests-only-for-tests" },
        },
      },
    ],
  });
  await harness.listen();
  return harness;
}

afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe("with a site", () => {
  let relay: TestHarness;
  beforeAll(async () => void (relay = await start(build("both", site))));
  afterAll(() => relay.close());

  const get = async (path: string, host = "contrail.sh") => {
    const answer = await relay.fetch(`https://${host}${path}`, { redirect: "manual" });
    return { status: answer.status, headers: answer.headers, text: await answer.text() };
  };

  it("gives the site /, and the web sender /send and every /c/", async () => {
    expect(await get("/")).toMatchObject({ status: 200, text: "the site" });
    expect(await get("/apps")).toMatchObject({ status: 200, text: "apps" });
    expect(await get("/privacy")).toMatchObject({ status: 200, text: "privacy" });
    expect(await get("/send")).toMatchObject({ status: 200, text: "the web sender" });
    expect(await get(`/c/${"a".repeat(20)}?r=contrail.sh`)).toMatchObject({ status: 200, text: "the web sender" });
    expect((await get("/c/nobody")).status).toBe(400);
  });

  it("sends every page with the headers that the relay's own pages have", async () => {
    const pages = await Promise.all(["/", "/apps", "/send", `/c/${"a".repeat(20)}`, "/no/such/page"].map((path) => get(path)));
    for (const { headers } of pages) {
      expect(headers.get("Content-Security-Policy")).toMatch(/^default-src 'none'; script-src 'self' 'wasm-unsafe-eval';/);
      expect(headers.get("Content-Security-Policy")).not.toContain("ws:;");
      expect(headers.get("Permissions-Policy")).toContain("display-capture=(self)");
      expect(headers.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
      expect(headers.get("Referrer-Policy")).toBe("no-referrer");
      expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(headers.get("X-Frame-Options")).toBe("DENY");
      expect(headers.get("Cache-Control")).toBe("no-cache, no-transform");
    }
  });

  it("lets browsers keep files with a hash in their name, of both builds", async () => {
    for (const path of ["/assets/web-1a2b.js", "/assets/site-3c4d.css"]) {
      const { status, headers } = await get(path);
      expect(status).toBe(200);
      expect(headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
      expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(headers.get("Content-Security-Policy")).toBeNull();
    }
  });

  it("does not let them remember that one is missing", async () => {
    const { status, headers, text } = await get("/assets/web-gone.js");
    expect({ status, text }).toEqual({ status: 404, text: "no such page" });
    expect(headers.get("Cache-Control")).toBe("no-cache, no-transform");
  });

  it("answers for the API and the well-known files itself", async () => {
    expect(JSON.parse((await get("/.well-known/contrail")).text)).toMatchObject({ host: "contrail.sh", features: ["pair-code", "turn", "web"] });
    for (const path of ["/v1/nothing", "/.well-known/assetlinks.json", "/.well-known/apple-app-site-association"]) {
      expect(JSON.parse((await get(path)).text)).toMatchObject({ error: { code: "not_found" } });
    }
  });

  it("sends www on to the bare name", async () => {
    const page = await get("/apps", "www.contrail.sh");
    expect(page.headers.get("Refresh")).toBe("0; url=https://contrail.sh/apps");
    const worker = await get(`/c/${"a".repeat(20)}?r=contrail.sh`, "www.contrail.sh");
    expect(worker.status).toBe(301);
    expect(worker.headers.get("Location")).toBe(`https://contrail.sh/c/${"a".repeat(20)}?r=contrail.sh`);
    expect((await get("/")).headers.get("Refresh")).toBeNull();
  });

  it("tells browsers to come back over https only", async () => {
    for (const path of ["/", `/c/${"a".repeat(20)}`]) {
      expect((await get(path)).headers.get("Strict-Transport-Security")).toBe("max-age=31536000");
    }
  });

  it("keeps the address for tests out of search engines", async () => {
    expect((await get("/", "contrail.caelen.workers.dev")).headers.get("X-Robots-Tag")).toBe("noindex");
    expect((await get("/")).headers.get("X-Robots-Tag")).toBeNull();
  });
});

describe("the build", () => {
  it("gives the web sender / as long as there is no site", () => {
    const out = build("alone", join(folder, "nothing"));
    expect(readFileSync(join(out, "index.html"), "utf8")).toBe("the web sender");
    expect(readFileSync(join(out, "robots.txt"), "utf8")).toContain("Disallow: /c/");
  });

  it("refuses two different files of the same name", () => {
    const other = write("clash", { "index.html": "the site", "icon.svg": "<svg>another</svg>" });
    expect(() => build("clashed", other)).toThrow(/Both builds have icon.svg/);
  });
});
