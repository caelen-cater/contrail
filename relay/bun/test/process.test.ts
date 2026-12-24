import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "./helpers.ts";

const source = (name: string) => join(import.meta.dir, "../src", name);

function run(file: string, env: Record<string, string>) {
  return Bun.spawn(["bun", source(file)], {
    env: { PATH: process.env["PATH"], HOME: process.env["HOME"], WEB_DIR: "/nonexistent", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
}

async function readUntil(stream: ReadableStream<Uint8Array>, wanted: string): Promise<string> {
  let text = "";
  for await (const chunk of stream) {
    text += new TextDecoder().decode(chunk);
    if (text.includes(wanted)) return text;
  }
  throw new Error(`the program ended without "${wanted}": ${text}`);
}

const freePort = () => {
  const server = Bun.serve({ port: 0, fetch: () => new Response() });
  const { port } = server;
  void server.stop(true);
  return String(port);
};

test("it starts, says where, answers the health check and stops cleanly", async () => {
  const env = { HTTP_PORT: freePort(), HTTPS_PORT: freePort(), DATA_DIR: tempDir() };
  const relay = run("main.ts", env);
  const said = await readUntil(relay.stderr, "fingerprint");
  expect(said).toContain(`http://localhost:${env.HTTP_PORT}`);
  expect(await run("health.ts", env).exited).toBe(0);
  expect(await run("health.ts", { ...env, HTTP_PORT: "off" }).exited).toBe(0);
  relay.kill("SIGTERM");
  expect(await relay.exited).toBe(0);
  expect(await run("health.ts", env).exited).toBe(1);
  const lines = (await new Response(relay.stdout).text()).trim().split("\n");
  const events = lines.map((line) => (JSON.parse(line) as { event: string }).event);
  expect(events).toContain("started");
  expect(events.at(-1)).toBe("stopped");
});

test("a port that is taken and a setting that is wrong are explained", async () => {
  const taken = Bun.serve({ port: 0, hostname: "0.0.0.0", fetch: () => new Response() });
  const busy = run("main.ts", { HTTP_PORT: String(taken.port), HTTPS_PORT: "off", DATA_DIR: tempDir() });
  expect(await busy.exited).toBe(1);
  expect(await new Response(busy.stderr).text()).toContain("HTTP_PORT");
  void taken.stop(true);

  const wrong = run("main.ts", { LOG_LEVEL: "loud", DATA_DIR: tempDir() });
  expect(await wrong.exited).toBe(1);
  expect((await new Response(wrong.stderr).text()).trim().split("\n")).toHaveLength(1);
});

test("a data folder that is not a folder is explained", async () => {
  const DATA_DIR = join(tempDir(), "file");
  writeFileSync(DATA_DIR, "");
  const relay = run("main.ts", { DATA_DIR, HTTP_PORT: "0", HTTPS_PORT: "off" });
  expect(await relay.exited).toBe(1);
  expect(await new Response(relay.stderr).text()).toContain(DATA_DIR);
});
