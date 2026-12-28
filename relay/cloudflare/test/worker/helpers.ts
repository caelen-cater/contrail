import { env, exports } from "cloudflare:workers";
import { ed25519 } from "@noble/curves/ed25519.js";
import { decodeMap, deviceIdOf, encode, isBytes, readEnvelope, signInInput, type CborMap, type Envelope, type Role } from "@contrail/relay-core";

export const HOST = "relay.test";

export class Device {
  readonly secret = ed25519.utils.randomSecretKey();
  readonly key = ed25519.getPublicKey(this.secret);
  readonly id = deviceIdOf(this.key);
}

export function call(path: string, init: RequestInit = {}): Promise<Response> {
  return exports.default.fetch(new Request(`https://${HOST}${path}`, init));
}

export const roomOf = (receiver: Device) => env.CONTRAIL_ROOMS.getByName(receiver.id);

/** A device's end of a socket. */
export class Line {
  readonly texts: string[] = [];
  readonly frames: Uint8Array[] = [];
  closed: number | null = null;
  #seq = 0;
  #wake: (() => void)[] = [];

  private constructor(
    readonly device: Device,
    readonly room: string,
    readonly socket: WebSocket,
  ) {
    socket.accept();
    socket.binaryType = "arraybuffer";
    socket.addEventListener("message", ({ data }) => {
      if (typeof data === "string") this.texts.push(data);
      else this.frames.push(new Uint8Array(data as ArrayBuffer));
      this.#stir();
    });
    socket.addEventListener("close", ({ code }) => {
      this.closed = code;
      this.#stir();
    });
  }

  static async dial(device: Device, receiver: Device, address = "192.0.2.1"): Promise<Line> {
    const answer = await call(`/v1/ws?room=${receiver.id}`, { headers: { Upgrade: "websocket", Host: HOST, "CF-Connecting-IP": address } });
    if (!answer.webSocket) throw new Error(`no socket: ${answer.status} ${await answer.text()}`);
    return new Line(device, receiver.id, answer.webSocket);
  }

  static async join(device: Device, receiver: Device, address?: string): Promise<{ line: Line; ready: CborMap }> {
    const line = await Line.dial(device, receiver, address);
    await line.signIn();
    return { line, ready: (await line.next("relay.ready")).body };
  }

  async signIn(): Promise<void> {
    const nonce = (await this.next("relay.challenge")).body.get("nonce");
    if (!isBytes(nonce, 32)) throw new Error("no nonce in the challenge");
    const role: Role = this.device.id === this.room ? "receiver" : "sender";
    const sig = ed25519.sign(signInInput({ host: HOST, room: this.room, role, nonce }), this.device.secret);
    this.send("relay", "relay.auth", encode({ key: this.device.key, role, host: HOST, sig }));
  }

  send(to: string, type = "msg", body: Uint8Array = Uint8Array.of(1)): void {
    this.socket.send(encode({ v: 1, from: this.device.id, to, type, seq: this.#seq++, ch: new Uint8Array(16), body }));
  }

  /** The next frame, which has to be of this type. */
  async next(type: string): Promise<{ envelope: Envelope; body: CborMap }> {
    await this.until(() => this.frames.length > 0, type);
    const envelope = readEnvelope(this.frames.shift()!)!;
    if (envelope.type !== type) throw new Error(`expected ${type}, got ${envelope.type}`);
    return { envelope, body: type.startsWith("relay.") ? decodeMap(envelope.body) : new Map() };
  }

  async until(test: () => boolean, what: string, timeout = 3000): Promise<void> {
    const over = performance.now() + timeout;
    while (!test()) {
      const left = over - performance.now();
      if (left <= 0) throw new Error(`waited for ${what}. Closed with ${this.closed}`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        this.#wake.push(() => (clearTimeout(timer), resolve()));
      });
    }
  }

  #stir(): void {
    for (const wake of this.#wake.splice(0)) wake();
  }
}
