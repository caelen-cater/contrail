/**
 * Stays connected to a relay as a display does, for a day unless told otherwise, and says how that went.
 *
 *   bun tools/soak.ts https://contrail.caelen.workers.dev [hours] [minutes between visits]
 *
 * Every half hour, unless told otherwise, somebody looks up the display's code, enters its room and sends it something.
 * Each line of the log is one JSON object. The last one is the verdict, and so is the exit code.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { decodeMap, deviceIdOf, encode, isBytes, readEnvelope, signInInput, type CborMap, type Envelope, type Role } from "@contrail/relay-core";

const [, , address, hours = "24", minutes = "30"] = process.argv;
if (!address) throw new Error("Which relay? bun tools/soak.ts <address> [hours] [minutes]");
const { origin, host } = new URL(address);
const began = Date.now();
const ends = began + Number(hours) * 3_600_000;
const VISIT_EVERY = Number(minutes) * 60_000;

const say = (event: string, fields: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ at: new Date().toISOString(), hours: +((Date.now() - began) / 3_600_000).toFixed(2), event, ...fields }));

class Device {
  readonly secret = ed25519.utils.randomSecretKey();
  readonly key = ed25519.getPublicKey(this.secret);
  readonly id = deviceIdOf(this.key);
}

interface Ready {
  readonly online: boolean;
  readonly token: string;
  readonly ping: number;
}

/** One signed-in socket. */
class Line {
  token = "";
  #seq = 0;
  #pongs = 0;
  #pings = 0;
  readonly #waiting = new Map<string, (frame: { envelope: Envelope; body: CborMap }) => void>();
  readonly closed: Promise<{ code: number; reason: string }>;

  private constructor(
    readonly device: Device,
    readonly room: string,
    readonly socket: WebSocket,
  ) {
    socket.binaryType = "arraybuffer";
    socket.onmessage = ({ data }) => {
      if (data === "pong") return void this.#pongs++;
      const envelope = readEnvelope(new Uint8Array(data as ArrayBuffer));
      if (!envelope) return say("bad_frame");
      const body = envelope.type.startsWith("relay.") ? decodeMap(envelope.body) : new Map();
      if (envelope.type === "relay.token") this.token = String(body.get("token"));
      this.#waiting.get(envelope.type)?.({ envelope, body });
    };
    this.closed = new Promise((resolve) => {
      socket.onclose = ({ code, reason }) => resolve({ code, reason });
    });
  }

  static async open(device: Device, room: string): Promise<{ line: Line; ready: Ready }> {
    const line = new Line(device, room, new WebSocket(`${origin.replace(/^http/, "ws")}/v1/ws?room=${room}`));
    const nonce = (await line.hear("relay.challenge")).body.get("nonce");
    if (!isBytes(nonce, 32)) throw new Error("no nonce in the challenge");
    const role: Role = device.id === room ? "receiver" : "sender";
    const sig = ed25519.sign(signInInput({ host, room, role, nonce }), device.secret);
    const ready = line.hear("relay.ready");
    line.send("relay", "relay.auth", encode({ key: device.key, role, host, sig, app: "contrail-soak/1" }));
    const { body } = await ready;
    line.token = String(body.get("token"));
    return { line, ready: { online: body.get("online") === true, token: line.token, ping: Number(body.get("ping")) } };
  }

  send(to: string, type: string, body: Uint8Array): void {
    this.socket.send(encode({ v: 1, from: this.device.id, to, type, seq: this.#seq++, ch: new Uint8Array(16), body }));
  }

  hear(type: string): Promise<{ envelope: Envelope; body: CborMap }> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no ${type} within 10 seconds`)), 10_000);
      this.#waiting.set(type, (frame) => {
        clearTimeout(timer);
        this.#waiting.delete(type);
        resolve(frame);
      });
    });
  }

  /** Throws when the last `ping` got no `pong`, as a device then dials again. */
  ping(): void {
    if (this.#pings > this.#pongs) throw new Error("no pong since the last ping");
    this.#pings++;
    this.socket.send("ping");
  }

  /** What a device does on a 401: it gets a fresh token and tries once more. */
  async post(path: string, body: object): Promise<Record<string, unknown>> {
    for (let tries = 1; ; tries++) {
      const answer = await fetch(`${origin}${path}`, { method: "POST", headers: { Authorization: `Bearer ${this.token}` }, body: JSON.stringify(body) });
      if (answer.ok) return (await answer.json()) as Record<string, unknown>;
      if (answer.status !== 401 || tries === 2) throw new Error(`${path} answered ${answer.status}`);
      const fresh = this.hear("relay.token");
      this.send("relay", "relay.token", encode({}));
      await fresh;
    }
  }
}

const display = new Device();
const totals = { reconnects: 0, visits: 0, failedVisits: 0, failedRenewals: 0, codesLost: 0, longestAway: 0 };
let current: Line | null = null;
let code: string | null = null;

async function renew(line: Line): Promise<void> {
  try {
    const got = String((await line.post("/v1/pair/code", code === null ? {} : { renew: code }))["code"]);
    if (code !== null && got !== code) {
      totals.codesLost++;
      say("another_code");
    }
    code = got;
  } catch (error) {
    totals.failedRenewals++;
    say("renewal_failed", { error: String(error) });
  }
}

/** Someone types the code. True when what they send arrives. */
async function visit(): Promise<boolean> {
  try {
    const looked = await fetch(`${origin}/v1/pair/code/${code}`);
    const { deviceId } = (await looked.json()) as { deviceId?: string };
    if (deviceId !== display.id) throw new Error(`the code leads elsewhere (${looked.status})`);
    if (!current) throw new Error("the display is not connected");
    const arrives = current.hear("msg");
    arrives.catch(() => {});
    const { line, ready } = await Line.open(new Device(), display.id);
    if (!ready.online) throw new Error("the relay says that the display is not there");
    line.send(display.id, "msg", Uint8Array.of(1));
    await arrives;
    line.socket.close(1000);
    return true;
  } catch (error) {
    say("visit_failed", { error: String(error) });
    return false;
  }
}

async function stayConnected(): Promise<void> {
  let wait = 500;
  let since: number | null = null;
  while (Date.now() < ends) {
    const from = Date.now();
    try {
      const { line, ready } = await Line.open(display, display.id);
      if (since !== null) totals.longestAway = Math.max(totals.longestAway, Date.now() - since);
      current = line;
      say("connected", { ping: ready.ping, ms: Date.now() - from, ...(since !== null && { away: Date.now() - since }) });
      await renew(line);
      const chores = [
        setInterval(() => {
          try {
            line.ping();
          } catch (error) {
            say("silent", { error: String(error) });
            line.socket.close(1000);
          }
        }, ready.ping * 900),
        setInterval(() => void renew(line), 300_000),
      ];
      const { code: closed, reason } = await Promise.race([line.closed, Bun.sleep(ends - Date.now()).then(() => ({ code: 0, reason: "" }))]);
      chores.forEach(clearInterval);
      if (closed === 0) return;
      since = Date.now();
      current = null;
      totals.reconnects++;
      say("closed", { code: closed, reason, lasted: Math.round((Date.now() - from) / 1000) });
      if (Date.now() - from > 30_000) wait = 500;
    } catch (error) {
      say("connect_failed", { error: String(error) });
    }
    await Bun.sleep(wait * (0.5 + Math.random()));
    wait = Math.min(wait * 2, 30_000);
  }
}

say("began", { relay: origin, for: `${hours} h`, pid: process.pid });
const connection = stayConnected();
const visits = setInterval(async () => {
  totals.visits++;
  if (!(await visit())) totals.failedVisits++;
  else say("visited", { code: "works", reconnects: totals.reconnects });
}, VISIT_EVERY);
await connection;
clearInterval(visits);
const works = await visit();
say("ended", { codeWorks: works, ...totals });
process.exit(works && totals.failedVisits === 0 && totals.codesLost === 0 ? 0 : 1);
