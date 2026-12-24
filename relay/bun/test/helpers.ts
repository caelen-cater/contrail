import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "bun:test";
import { decodeMap, encode, readEnvelope, signInInput, type CborInput, type LogFields } from "@contrail/relay-core";
// The same devices as in the core's tests.
import { Device, envelope } from "../../core/test/helpers.ts";
import { startRelay, type RunningRelay } from "../src/server.ts";
import { readSettings, type Settings } from "../src/settings.ts";

export { Device, envelope };

const cleanUp: (() => unknown)[] = [];
afterAll(async () => {
  for (const step of cleanUp.splice(0).toReversed()) await step();
});

export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "contrail-relay-"));
  cleanUp.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export interface TestRelay extends RunningRelay {
  readonly http: string;
  readonly host: string;
  readonly logs: { level: string; event: string; fields: LogFields }[];
}

export async function start(env: Record<string, string> = {}, over: Partial<Settings> = {}): Promise<TestRelay> {
  const logs: TestRelay["logs"] = [];
  const settings = {
    ...readSettings({ HTTP_PORT: "0", HTTPS_PORT: "off", DATA_DIR: env["DATA_DIR"] ?? tempDir(), WEB_DIR: "/nonexistent", ...env }),
    ...over,
  };
  const relay = await startRelay(settings, (level, event, fields = {}) => logs.push({ level, event, fields }));
  cleanUp.push(() => relay.stop());
  const host = `127.0.0.1:${relay.httpPort}`;
  return Object.assign(relay, { http: `http://${host}`, host, logs });
}

/** A device's end of a socket. Frames wait here until they are asked for. */
export class Client {
  readonly #frames: (Uint8Array | string)[] = [];
  #wake: (() => void) | null = null;
  readonly closed: Promise<number>;
  readonly opened: Promise<boolean>;
  readonly socket: WebSocket;

  constructor(url: string, options: Bun.WebSocketOptions = {}) {
    this.socket = new WebSocket(url, options);
    this.socket.binaryType = "arraybuffer";
    this.socket.onmessage = ({ data }) => {
      this.#frames.push(typeof data === "string" ? data : new Uint8Array(data));
      this.#wake?.();
    };
    this.closed = new Promise((resolve) => (this.socket.onclose = ({ code }) => resolve(code)));
    this.opened = new Promise((resolve) => {
      this.socket.onopen = () => resolve(true);
      this.socket.onerror = () => resolve(false);
    });
    cleanUp.push(() => this.socket.terminate());
  }

  get waiting(): number {
    return this.#frames.length;
  }

  async next(within = 2_000): Promise<Uint8Array | string> {
    const end = performance.now() + within;
    while (this.#frames.length === 0) {
      const left = end - performance.now();
      if (left <= 0) throw new Error(`nothing arrived in ${within} ms`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        this.#wake = () => (clearTimeout(timer), resolve());
      });
      this.#wake = null;
    }
    return this.#frames.shift()!;
  }

  /** The next frame, as an envelope from the relay. */
  async told(within?: number): Promise<Record<string, unknown>> {
    const frame = await this.next(within);
    if (typeof frame === "string") return { text: frame };
    const { type, body } = readEnvelope(frame)!;
    return { type, ...Object.fromEntries(decodeMap(body) as Map<string, unknown>) };
  }

  send(frame: Uint8Array | string): void {
    this.socket.send(frame);
  }
}


/** Dials, signs in and waits for `relay.ready`. */
export async function signIn(
  origin: string,
  device: Device,
  room: string,
  over: Record<string, CborInput> = {},
  options: Bun.WebSocketOptions = {},
): Promise<Client & { ready: Record<string, unknown> }> {
  const client = new Client(`${origin.replace(/^http/, "ws")}/v1/ws?room=${room}`, options);
  const challenge = await client.told();
  const nonce = challenge["nonce"] as Uint8Array;
  const role = device.id === room ? "receiver" : "sender";
  const host = new URL(origin).host;
  const sig = device.sign(signInInput({ host, room, role, nonce }));
  client.send(
    encode({ v: 1, from: device.id, to: "relay", type: "relay.auth", seq: 0, body: encode({ key: device.key, role, host, sig, app: "test/1", ...over }) }),
  );
  return Object.assign(client, { ready: await client.told() });
}
