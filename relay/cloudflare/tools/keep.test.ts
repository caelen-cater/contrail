import { afterAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keep, withOldPages } from "./keep";

const folder = mkdtempSync(join(tmpdir(), "keep-"));
const now = Date.parse("2026-12-28T15:00:00Z");
let served: Record<string, string> = {};
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    const body = served[new URL(request.url).pathname];
    return body === undefined
      ? new Response("no", { status: 404 })
      : new Response(body, { headers: { "Content-Type": body.startsWith("<!doctype") ? "text/html; charset=utf-8" : "text/plain" } });
  },
});
const live = `http://127.0.0.1:${server.port}`;
const list = () => JSON.parse(readFileSync(join(folder, "files.json"), "utf8"));

beforeEach(() => {
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(join(folder, "assets"), { recursive: true });
  writeFileSync(join(folder, "assets/main.new.js"), "new");
  served = {};
});
afterAll(() => {
  void server.stop(true);
  rmSync(folder, { recursive: true, force: true });
});

test("the files of the last build stay, with their day", async () => {
  served = {
    "/files.json": JSON.stringify({ "assets/main.old.js": "2026-12-27", "assets/sky.1/day.jpg": "2026-12-21", "assets/main.new.js": "2026-12-27" }),
    "/assets/main.old.js": "old",
    "/assets/sky.1/day.jpg": "sky",
  };
  expect(await keep(folder, live, now)).toEqual({ kept: ["assets/main.old.js", "assets/sky.1/day.jpg"], missed: [], fresh: [] });
  expect(readFileSync(join(folder, "assets/main.old.js"), "utf8")).toBe("old");
  expect(readFileSync(join(folder, "assets/main.new.js"), "utf8")).toBe("new");
  expect(list()).toEqual({ "assets/main.new.js": "2026-12-28", "assets/main.old.js": "2026-12-27", "assets/sky.1/day.jpg": "2026-12-21" });
});

test("after a week they go", async () => {
  served = { "/files.json": JSON.stringify({ "assets/main.old.js": "2026-12-20" }), "/assets/main.old.js": "old" };
  expect((await keep(folder, live, now)).kept).toEqual([]);
  expect(existsSync(join(folder, "assets/main.old.js"))).toBe(false);
});

test("nothing is written outside the folder of hashed files", async () => {
  const names = ["assets/../../out.js", "index.html", "/etc/x", "assets/a b.js"];
  served = { "/files.json": JSON.stringify(Object.fromEntries(names.map((name) => [name, "2026-12-28"]))), "/out.js": "x", "/index.html": "x" };
  expect(await keep(folder, live, now)).toEqual({ kept: [], missed: [], fresh: ["assets/main.new.js"] });
});

test("a relay without a list, a broken list and a file that is gone stop nothing", async () => {
  expect(await keep(folder, live, now)).toEqual({ kept: [], missed: [], fresh: ["assets/main.new.js"] });
  served = { "/files.json": "<!doctype html>" };
  expect(await keep(folder, live, now)).toEqual({ kept: [], missed: [], fresh: ["assets/main.new.js"] });
  served = { "/files.json": JSON.stringify({ "assets/gone.js": "2026-12-28" }) };
  expect(await keep(folder, live, now)).toEqual({ kept: [], missed: ["assets/gone.js"], fresh: ["assets/main.new.js"] });
  expect(list()).toEqual({ "assets/main.new.js": "2026-12-28" });
  expect((await keep(folder, "http://127.0.0.1:1", now)).kept).toEqual([]);
});

test("the old pages stand in for the new ones until those are put back", async () => {
  for (const name of ["index.html", "send.html", "new.html"]) writeFileSync(join(folder, name), `new ${name}`);
  served = { "/": "<!doctype html>old", "/send": "<!doctype html>old send" };
  const putBack = await withOldPages(folder, live);
  const pages = () => ["index.html", "send.html", "new.html"].map((name) => readFileSync(join(folder, name), "utf8"));
  expect(pages()).toEqual(["<!doctype html>old", "<!doctype html>old send", "new new.html"]);
  putBack?.();
  expect(pages()).toEqual(["new index.html", "new send.html", "new new.html"]);
  served = {};
  expect(await withOldPages(folder, live)).toBeUndefined();
});
