import { Inbox } from "../harness/check.ts";
import { type DriverEvent, DriverError, type DriverLike } from "../client/driver.ts";
import * as P from "../protocol/index.ts";
import { FUNCTIONS } from "../vectors/functions.ts";
import { ModelReceiver, type ReceiverFault } from "./receiver.ts";
import { ModelSender, type SenderFault } from "./sender.ts";

type Fields = Record<string, any>;

/** The driver protocol of DRIVER.md on top of the model client. */
export class ModelDriver implements DriverLike {
  readonly events = new Inbox<DriverEvent>("the driver");
  private readonly senders = new Map<number, ModelSender>();
  private readonly receivers = new Map<number, ModelReceiver>();
  private next = 1;

  constructor(
    private readonly faults: { sender?: SenderFault[]; receiver?: ReceiverFault[] } = {},
    private readonly onEvent?: (e: DriverEvent) => void,
  ) {}

  private emitter = (handle: number) => (event: string, fields: Fields) => {
    const e = { event, handle, ...fields };
    // An event must not overtake the answer that carries its handle.
    queueMicrotask(() => (this.onEvent ? this.onEvent(e) : this.events.push(e)));
  };

  async call(what: string, f: Fields = {}): Promise<Fields> {
    if (what === "hello") return { name: "contrail-model", version: "0.1.0", roles: ["sender", "receiver"], vectors: true };
    if (FUNCTIONS[what]) {
      try {
        return FUNCTIONS[what](f);
      } catch {
        throw new DriverError(what, "bad_request");
      }
    }
    if (what === "sender.start" || what === "receiver.start") return this.start(what, f);
    const [side, verb] = what.split(".") as [string, string];
    if (side === "sender") return this.sender(what, verb, this.senders.get(f["handle"]), f);
    if (side === "receiver") return this.receiver(what, verb, this.receivers.get(f["handle"]), f);
    throw new DriverError(what, "unknown");
  }

  private start(what: string, f: Fields): Fields {
    const handle = this.next++;
    const identity = f["identity"] ? P.identityFrom(P.unhex(f["identity"].idSeed), P.unhex(f["identity"].staticKey)) : P.newIdentity();
    const common = { identity, ...(f["name"] === undefined ? {} : { name: f["name"] }), emit: this.emitter(handle) };
    try {
      if (what === "sender.start") {
        this.senders.set(handle, new ModelSender({ ...common, target: f["target"], faults: this.faults.sender ?? [] }));
        return { handle };
      }
      const r = new ModelReceiver({
        ...common,
        relay: f["relay"],
        direct: f["direct"] ?? false,
        policy: f["policy"] ?? {},
        caps: f["caps"] ?? { modes: ["url"] },
        ...(f["state"] === undefined ? {} : { state: f["state"] }),
        faults: this.faults.receiver ?? [],
      });
      this.receivers.set(handle, r);
      return { handle, deviceId: r.id, ...(r.port === undefined ? {} : { port: r.port }) };
    } catch {
      throw new DriverError(what, "bad_request");
    }
  }

  private async sender(what: string, verb: string, s: ModelSender | undefined, f: Fields): Promise<Fields> {
    if (!s) throw new DriverError(what, "bad_request");
    if (verb === "stop") {
      s.stop();
      return {};
    }
    if (verb !== "send") throw new DriverError(what, "unknown");
    try {
      const { type, body } = await s.request(f["type"], P.fromJson(f["body"]) as Fields);
      return { answer: { type, body: P.toJson(body) } };
    } catch (e) {
      throw new DriverError(what, e instanceof Error ? e.message : "failed");
    }
  }

  private receiver(what: string, verb: string, r: ModelReceiver | undefined, f: Fields): Fields {
    if (!r) throw new DriverError(what, "bad_request");
    switch (verb) {
      case "approve":
        if (!r.approve(f["approval"], f["allow"], f["remember"] ?? true)) throw new DriverError(what, "not_found");
        return {};
      case "policy":
        Object.assign(r.policy, f["policy"]);
        return {};
      case "rotate":
        r.rotate();
        return {};
      case "player":
        r.player(f["state"], f);
        return {};
      case "rtc_answer":
        r.rtcAnswer(f["gen"], f["sdp"]);
        return {};
      case "end":
        r.endByReceiver();
        return {};
      case "stop":
        return { state: r.stop() };
      default:
        throw new DriverError(what, "unknown");
    }
  }

  async stop(): Promise<void> {
    for (const s of this.senders.values()) s.stop();
    for (const r of this.receivers.values()) r.stop();
  }
}

if (import.meta.main) {
  const write = (o: unknown): void => void process.stdout.write(`${JSON.stringify(o)}\n`);
  const driver = new ModelDriver({}, write);
  for await (const line of console) {
    if (line.trim() === "") continue;
    const { id, do: what, ...fields } = JSON.parse(line);
    driver.call(what, fields).then(
      (answer) => write({ id, ok: true, ...answer }),
      (e) => write({ id, ok: false, error: e instanceof DriverError ? e.code : "internal" }),
    );
  }
  await driver.stop();
  process.exit(0);
}
