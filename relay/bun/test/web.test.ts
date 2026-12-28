import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { MemoryAssets } from "../src/assets.ts";
import { Device, start, tempDir } from "./helpers.ts";

function webFolder(): string {
  const parent = tempDir();
  const folder = join(parent, "dist");
  mkdirSync(join(folder, "assets"), { recursive: true });
  writeFileSync(join(parent, "secret.txt"), "secret");
  writeFileSync(join(folder, "index.html"), "<!doctype html><title>Contrail</title>");
  writeFileSync(join(folder, ".hidden"), "hidden");
  writeFileSync(join(folder, "manifest.webmanifest"), "{}");
  writeFileSync(join(folder, "assets/app-1.js"), "export const a = 1;\n".repeat(500));
  writeFileSync(join(folder, "assets/core-2.wasm"), new Uint8Array(5000));
  return folder;
}

test("the web sender comes with the right types and a way to ask whether it changed", async () => {
  const relay = await start({ WEB_DIR: webFolder() });
  const type = async (path: string) => (await fetch(relay.http + path)).headers.get("Content-Type");
  expect(await type("/")).toStartWith("text/html");
  expect(await type("/assets/app-1.js")).toStartWith("text/javascript");
  // Browsers only compile WebAssembly while it streams in when the type is exactly this.
  expect(await type("/assets/core-2.wasm")).toBe("application/wasm");
  expect(await type("/manifest.webmanifest")).toBe("application/manifest+json");

  const page = await fetch(`${relay.http}/c/${new Device().id}`);
  expect(await page.text()).toContain("Contrail");
  const again = await fetch(`${relay.http}/`, { headers: { "If-None-Match": page.headers.get("ETag")! } });
  expect(again.status).toBe(304);
  expect(again.headers.get("Content-Security-Policy")).not.toBeNull();
  expect((await (await fetch(`${relay.http}/.well-known/contrail`)).json() as { features: string[] }).features).toContain("web");
});

test("only a TURN server is listed as one, and the log says the same", async () => {
  const has = async (env: Record<string, string>) => {
    const relay = await start(env);
    const { features } = (await (await fetch(`${relay.http}/.well-known/contrail`)).json()) as { features: string[] };
    const { fields } = relay.logs.find(({ event }) => event === "started")!;
    expect(fields["turn"]).toBe(features.includes("turn"));
    return features.includes("turn");
  };
  expect(await has({})).toBe(false);
  expect(await has({ TURN_URLS: "stun:t.example:3478" })).toBe(false);
  expect(await has({ TURN_URLS: "stun:t.example:3478,turn:t.example:3478", TURN_SECRET: "x" })).toBe(true);
});

test("nothing outside the folder can be had", async () => {
  const relay = await start({ WEB_DIR: webFolder() });
  for (const path of ["/../secret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2f..%2fsecret.txt", "/.hidden", "/assets", "/assets/"]) {
    const answer = await fetch(relay.http + path);
    expect(answer.status).toBe(404);
    expect(await answer.text()).not.toContain("secret");
  }
});

test("large files go out compressed to those who can read it", async () => {
  const folder = webFolder();
  const assets = new MemoryAssets(folder);
  await assets.compressed;
  const get = (accept: string) =>
    assets.get("/assets/app-1.js", new Request("http://x/", { headers: { "Accept-Encoding": accept } }))!;
  const bytes = async (response: Response) => new Uint8Array(await response.arrayBuffer());
  const plain = await bytes(get("identity"));
  const small = get("gzip, deflate, br, zstd");
  expect(small.headers.get("Content-Encoding")).toBe("br");
  expect(small.headers.get("Vary")).toBe("Accept-Encoding");
  expect(new Uint8Array(brotliDecompressSync(await bytes(small)))).toEqual(plain);
  const zipped = get("br;q=0, gzip;q=0.5");
  expect(zipped.headers.get("Content-Encoding")).toBe("gzip");
  expect(new Uint8Array(gunzipSync(await bytes(zipped)))).toEqual(plain);
});

test("without a web sender the relay still runs, and says so", async () => {
  const relay = await start({ WEB_DIR: join(tempDir(), "missing") });
  expect((await fetch(`${relay.http}/`)).status).toBe(404);
  expect(relay.logs).toContainEqual(expect.objectContaining({ event: "web_sender_missing" }));
});
