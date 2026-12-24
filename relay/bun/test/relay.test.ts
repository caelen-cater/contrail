import { describe, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { encode, MAX_ENVELOPE } from "@contrail/relay-core";
import { Client, Device, envelope, signIn, start, tempDir } from "./helpers.ts";

const post = (url: string, token: unknown, body: unknown = {}) =>
  fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });

describe.concurrent("over real sockets", () => {
  test("two devices meet in a room and talk both ways", async () => {
    const relay = await start();
    const [tv, phone] = [new Device(), new Device()];
    const receiver = await signIn(relay.http, tv, tv.id);
    expect(receiver.ready).toMatchObject({ type: "relay.ready", id: tv.id, online: true, peers: [], ping: 30 });
    const sender = await signIn(relay.http, phone, tv.id);
    expect(sender.ready).toMatchObject({ online: true });
    expect(await receiver.told()).toEqual({ type: "relay.peer", id: phone.id, online: true });

    const there = envelope({ from: phone.id, to: tv.id, body: crypto.getRandomValues(new Uint8Array(40_000)) });
    sender.send(there);
    expect(await receiver.next()).toEqual(there);
    const back = envelope({ from: tv.id, to: phone.id });
    receiver.send(back);
    expect(await sender.next()).toEqual(back);
  });

  test("ping is answered before and after signing in", async () => {
    const relay = await start();
    const { id } = new Device();
    const early = new Client(`ws://${relay.host}/v1/ws?room=${id}`);
    await early.next();
    early.send("ping");
    expect(await early.next()).toBe("pong");
    const later = await signIn(relay.http, new Device(), id);
    later.send("ping");
    expect(await later.next()).toBe("pong");
  });

  test("ten seconds to sign in, and a ping does not make it longer", async () => {
    const relay = await start();
    const client = new Client(`ws://${relay.host}/v1/ws?room=${new Device().id}`);
    await client.next();
    const from = performance.now();
    const pings = setInterval(() => client.send("ping"), 1_000);
    expect(await client.closed).toBe(4002);
    clearInterval(pings);
    expect(performance.now() - from).toBeWithin(9_900, 11_500);
  }, 15_000);

  test("three silent intervals are too many, and pings prevent it", async () => {
    const relay = await start({ PING_SECONDS: "1" });
    const { id } = new Device();
    const silent = await signIn(relay.http, new Device(), id);
    const alive = await signIn(relay.http, new Device(), id);
    expect(silent.ready["ping"]).toBe(1);
    const from = performance.now();
    const pings = setInterval(() => alive.send("ping"), 900);
    expect(await silent.closed).toBe(4002);
    expect(performance.now() - from).toBeWithin(2_900, 4_000);
    await Bun.sleep(2_000);
    expect(alive.socket.readyState).toBe(WebSocket.OPEN);
    clearInterval(pings);
  }, 10_000);

  test("senders hear of a lost receiver after 2 seconds and before 5, and of a brief absence not at all", async () => {
    const relay = await start();
    const tv = new Device();
    const first = await signIn(relay.http, tv, tv.id);
    const sender = await signIn(relay.http, new Device(), tv.id);
    first.socket.terminate();
    await Bun.sleep(1_000);
    const second = await signIn(relay.http, tv, tv.id);
    await Bun.sleep(2_500);
    expect(sender.waiting).toBe(0);
    const from = performance.now();
    second.socket.close();
    expect(await sender.told(6_000)).toEqual({ type: "relay.peer", id: tv.id, online: false });
    expect(performance.now() - from).toBeWithin(1_990, 5_000);
    await signIn(relay.http, tv, tv.id);
    expect(await sender.told()).toEqual({ type: "relay.peer", id: tv.id, online: true });
  }, 15_000);

  test("a second receiver replaces the first with 4001", async () => {
    const relay = await start();
    const tv = new Device();
    const first = await signIn(relay.http, tv, tv.id);
    await signIn(relay.http, tv, tv.id);
    expect(await first.closed).toBe(4001);
  });

  test("oversized frames close with 4009, and enormous ones with 1009", async () => {
    const relay = await start();
    const { id } = new Device();
    const phone = new Device();
    const large = await signIn(relay.http, phone, id);
    large.send(envelope({ from: phone.id, to: id, body: new Uint8Array(MAX_ENVELOPE) }));
    expect(await large.closed).toBe(4009);
    const enormous = await signIn(relay.http, phone, id);
    enormous.send(new Uint8Array(1_000_000));
    expect(await enormous.closed).toBe(1009);
  });

  test("a receiver that stops reading is cut off, and nobody else notices", async () => {
    const relay = await start({}, {});
    const tv = new Device();
    const stuck = await signIn(relay.http, tv, tv.id);
    const phones = [new Device(), new Device(), new Device(), new Device()];
    const senders = await Promise.all(phones.map((phone) => signIn(relay.http, phone, tv.id)));
    stuck.socket.pause();
    const body = new Uint8Array(60_000);
    for (let i = 0; i < 80; i++) {
      senders.forEach((sender, n) => sender.send(envelope({ from: phones[n]!.id, to: tv.id, seq: i, body })));
    }
    for (const sender of senders) {
      let message: Record<string, unknown>;
      do message = await sender.told(6_000);
      while (message["type"] !== "relay.peer");
      expect(message).toMatchObject({ id: tv.id, online: false });
      expect(sender.socket.readyState).toBe(WebSocket.OPEN);
    }
  }, 15_000);

  test("whatever arrives, the relay stays up", async () => {
    const relay = await start({}, {});
    const { id } = new Device();
    const phone = new Device();
    const codes = new Set<number>();
    for (let i = 0; i < 150; i++) {
      const signedIn = i % 2 === 0;
      const client = signedIn ? await signIn(relay.http, phone, id) : new Client(`ws://${relay.host}/v1/ws?room=${id}`);
      await client.opened;
      const good = envelope({ from: phone.id, to: id });
      const bytes = i % 3 === 0 ? crypto.getRandomValues(new Uint8Array(1 + (i % 90))) : good;
      for (let flip = 0; flip <= i % 5; flip++) bytes[Math.floor(Math.random() * bytes.length)]! ^= 1 << (flip % 8);
      client.send(bytes);
      if (signedIn && i % 4 === 0) client.send("nonsense");
      if (!signedIn) codes.add(await client.closed);
      else client.socket.terminate();
    }
    expect([...codes]).toEqual([4000]);
    expect((await fetch(`${relay.http}/healthz`)).status).toBe(200);
    expect(relay.logs.filter(({ level }) => level === "error")).toEqual([]);
  }, 20_000);
});

test("a Host header that is no host is a bad request, not a failure", async () => {
  const relay = await start();
  for (const host of ["a b", "", "[::1", "a:99999", "<script>"]) {
    const answer = await new Promise<string>((resolve) => {
      let text = "";
      const socket = connect(relay.httpPort!, "127.0.0.1", () => socket.write(`GET /v1/turn HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`));
      socket.on("data", (data) => (text += data)).on("close", () => resolve(text));
    });
    expect(answer).toStartWith("HTTP/1.1 400 ");
    expect(answer).toContain("bad_request");
  }
  expect(relay.logs.filter(({ level }) => level === "error")).toEqual([]);
});

describe.concurrent("restarts", () => {
  test("codes, tokens and the released code's rest survive", async () => {
    const DATA_DIR = tempDir();
    const before = await start({ DATA_DIR });
    const tv = new Device();
    const { ready } = await signIn(before.http, tv, tv.id);
    const register = async (relay: { http: string }, body: object) =>
      (await (await post(`${relay.http}/v1/pair/code`, ready["token"], body)).json()) as { code: string; ttl: number };
    const released = await register(before, {});
    const { code } = await register(before, {});
    await before.stop();

    const after = await start({ DATA_DIR });
    expect(await (await fetch(`${after.http}/v1/pair/code/${code}`)).json()).toEqual({ deviceId: tv.id });
    expect((await fetch(`${after.http}/v1/pair/code/${released.code}`)).status).toBe(404);
    expect(await register(after, { renew: code })).toEqual({ code, ttl: 600 });
    expect((await register(after, { renew: released.code })).code).toBe(code);
  });

  test("codes survive a relay that is killed, not stopped", async () => {
    const DATA_DIR = tempDir();
    const main = join(import.meta.dir, "../src/main.ts");
    const child = Bun.spawn(["bun", main], {
      env: { ...process.env, DATA_DIR, HTTP_PORT: "0", HTTPS_PORT: "off", WEB_DIR: "/nonexistent" },
      stdout: "pipe",
      stderr: "ignore",
    });
    let output = "";
    let port: number | undefined;
    for await (const chunk of child.stdout) {
      output += new TextDecoder().decode(chunk);
      const started = output.split("\n").find((line) => line.includes('"started"'));
      if (started && output.endsWith("\n")) {
        port = (JSON.parse(started) as { http: number }).http;
        break;
      }
    }
    const tv = new Device();
    const { ready } = await signIn(`http://127.0.0.1:${port}`, tv, tv.id);
    const { code } = (await (await post(`http://127.0.0.1:${port}/v1/pair/code`, ready["token"])).json()) as { code: string };
    child.kill("SIGKILL");
    await child.exited;
    const after = await start({ DATA_DIR });
    expect(await (await fetch(`${after.http}/v1/pair/code/${code}`)).json()).toEqual({ deviceId: tv.id });
  });

  test("stopping closes every socket with 1001 and frees the port", async () => {
    const relay = await start();
    const { id } = new Device();
    const clients = [
      await signIn(relay.http, new Device(), id),
      await signIn(relay.http, new Device(), id),
      new Client(`ws://${relay.host}/v1/ws?room=${id}`),
    ];
    await clients[2]!.opened;
    const from = performance.now();
    await relay.stop();
    expect(performance.now() - from).toBeLessThan(2_000);
    expect(await Promise.all(clients.map((client) => client.closed))).toEqual([1001, 1001, 1001]);
    expect(await fetch(relay.http).then(() => "answered", () => "refused")).toBe("refused");
  });

  test("secrets are made once and only their owner can read them", async () => {
    const DATA_DIR = tempDir();
    const TURN_SECRET_FILE = join(DATA_DIR, "turn/secret");
    const env = { DATA_DIR, TURN_URLS: "turn:t.example:3478", TURN_SECRET_FILE, HTTPS_PORT: "0" };
    await (await start(env)).stop();
    const files = ["token-secret", "turn/secret", "tls/key.pem"].map((name) => join(DATA_DIR, name));
    const contents = files.map((file) => readFileSync(file, "utf8"));
    for (const file of files) expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(contents[0]).toMatch(/^[0-9a-f]{64}\n$/);
    expect(contents[1]).toMatch(/^[0-9a-f]{64}\n$/);
    await (await start(env)).stop();
    expect(files.map((file) => readFileSync(file, "utf8"))).toEqual(contents);
  });
});

describe.concurrent("behind a proxy", () => {
  const lookUp = (http: string, forwarded: string) =>
    fetch(`${http}/v1/pair/code/K7`, { headers: { "X-Forwarded-For": forwarded } }).then(({ status }) => status);
  const tooMany = async (http: string, forwarded: (i: number) => string) => {
    for (let i = 0; i < 60; i++) expect(await lookUp(http, forwarded(i))).toBe(404);
    return (await lookUp(http, forwarded(60))) === 429;
  };
  const env = { LIMIT_LOOKUPS_PER_MINUTE: "60" };

  test("the header of a stranger is not believed, and the log says so once", async () => {
    const relay = await start(env);
    expect(await tooMany(relay.http, (i) => `192.0.2.${i}`)).toBe(true);
    expect(relay.logs.filter(({ event }) => event === "untrusted_proxy")).toHaveLength(1);
  });

  test("that of a trusted proxy is, up to the last hop that is not trusted", async () => {
    const relay = await start({ ...env, TRUST_PROXY: "loopback, 10.0.0.0/8" });
    expect(await tooMany(relay.http, (i) => `192.0.2.${i}`)).toBe(false);
    // What the client itself wrote in front does not count.
    expect(await tooMany(relay.http, (i) => `192.0.2.${i}, 198.51.100.7, 10.1.2.3`)).toBe(true);
  });

  test("the scheme it reports decides what the host value is", async () => {
    const relay = await start({ TRUST_PROXY: "loopback" });
    const about = async (headers: Record<string, string>) =>
      ((await (await fetch(`${relay.http}/.well-known/contrail`, { headers })).json()) as { host: string }).host;
    expect(await about({ Host: "relay.lan:443", "X-Forwarded-Proto": "https" })).toBe("relay.lan");
    expect(await about({ Host: "relay.lan:443" })).toBe("relay.lan:443");
  });
});

test("the default log names no code, token, device or address in full", async () => {
  const relay = await start({ LIMIT_LOOKUPS_PER_MINUTE: "60" });
  const [tv, phone] = [new Device(), new Device()];
  const receiver = await signIn(relay.http, tv, tv.id);
  const sender = await signIn(relay.http, phone, tv.id);
  const { code } = (await (await post(`${relay.http}/v1/pair/code`, receiver.ready["token"])).json()) as { code: string };
  for (let i = 0; i < 70; i++) await fetch(`${relay.http}/v1/pair/code/${code}`, { headers: { "X-Forwarded-For": "192.0.2.55" } });
  sender.send(encode("not an envelope"));
  await sender.closed;
  receiver.socket.close();
  await receiver.closed;
  await relay.stop();
  const shown = relay.logs.filter(({ level }) => level !== "debug");
  expect(shown.length).toBeGreaterThan(4);
  const text = JSON.stringify(shown);
  for (const secret of [tv.id, phone.id, receiver.ready["token"], sender.ready["token"], "127.0.0.1", "192.0.2.55", `"${code}"`, `/${code}`]) {
    expect(text).not.toContain(secret as string);
  }
  // Debug adds addresses, never codes or tokens.
  const all = JSON.stringify(relay.logs);
  for (const secret of [tv.id, receiver.ready["token"], `/${code}`]) expect(all).not.toContain(secret as string);
});
