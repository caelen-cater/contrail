import { fail } from "../harness/check.ts";
import type { TestContext } from "../harness/runner.ts";
import * as P from "../protocol/index.ts";
import { describeEnvelope } from "../relay/client.ts";
import { Channel, type ChannelOptions } from "./channel.ts";
import { type DriverEvent, type DriverLike, ask } from "./driver.ts";
import { type Arrival, FakeRelay } from "./relay.ts";

export interface ClientEnv {
  driver(): Promise<DriverLike>;
  /** From the driver's hello. */
  roles: string[];
}

/** What sender and receiver tests share: one device under test, and the world around it. */
export class Rig {
  readonly relay = new FakeRelay();
  handle = 0;
  private readonly channels = new Map<string, Channel>();
  private readonly servers = [this.relay];
  private finished = false;

  constructor(
    readonly driver: DriverLike,
    readonly t: TestContext,
  ) {
    this.watch(this.relay);
    t.onEnd(async () => {
      this.finished = true;
      for (const s of this.servers) await s.stop();
      const problems = this.servers.flatMap((s) => s.problems);
      if (problems.length > 0) fail(`the device broke a rule that holds everywhere: ${problems[0]}`, "no such thing", problems.slice(1, 4).join("; ") || problems[0]);
    });
  }

  /** A second place the device can connect to. */
  addServer(server: FakeRelay): FakeRelay {
    this.watch(server);
    this.servers.push(server);
    return server;
  }

  private watch(server: FakeRelay): void {
    server.onArrival = (a) => {
      const { envelope: e } = a;
      if (e.type !== "msg") this.t.log(`device -> ${describeEnvelope(e)}`);
      const channel = e.ch && this.channels.get(P.hex(e.ch));
      if (!channel || e.type !== "msg") return false;
      channel.deliver(a);
      return true;
    };
  }

  problem = (text: string): void => this.relay.problem(text);

  addChannel(o: Omit<ChannelOptions, "transmit" | "problem" | "log"> & { transmit?: ChannelOptions["transmit"] }): Channel {
    const channel = new Channel({
      transmit: (raw) => this.relay.send(raw),
      problem: this.problem,
      log: (line) => !this.finished && this.t.log(line),
      ...o,
    });
    this.channels.set(P.hex(o.ch), channel);
    // Messages can overtake the end of the handshake in the suite's own queue.
    const { arrivals } = this.relay;
    const early = arrivals.history.map((h) => h.item).filter((a) => a.envelope.type === "msg" && a.envelope.ch && P.equal(a.envelope.ch, o.ch));
    arrivals.clear((a) => early.includes(a));
    for (const a of early) channel.deliver(a);
    return channel;
  }

  dropChannel(channel: Channel): void {
    this.channels.delete(P.hex(channel.ch));
  }

  /** The next envelope of a type from the device, wherever it comes in. */
  async envelope(type: string, fits: (e: P.Envelope) => boolean = () => true, timeout?: number): Promise<Arrival> {
    return this.relay.arrivals.next((a) => a.envelope.type === type && fits(a.envelope), type, timeout);
  }

  event(name: string, fits: (e: DriverEvent) => boolean = () => true, timeout?: number): Promise<DriverEvent> {
    return this.driver.events.next((e) => e.event === name && e.handle === this.handle && fits(e), `the event ${name}`, timeout);
  }

  noEvent(name: string, ms?: number, fits: (e: DriverEvent) => boolean = () => true): Promise<void> {
    return this.driver.events.none((e) => e.event === name && e.handle === this.handle && fits(e), `the event ${name}`, ms);
  }

  events(name: string): DriverEvent[] {
    return this.driver.events.history.filter((h) => h.item.event === name && h.item.handle === this.handle).map((h) => h.item);
  }

  do(what: string, fields: Record<string, unknown> = {}, timeout?: number): Promise<Record<string, any>> {
    return ask(this.driver, what, { handle: this.handle, ...fields }, timeout);
  }
}

export const identityFields = (id: P.Identity): Record<string, string> => ({ idSeed: P.hex(id.idSeed), staticKey: P.hex(id.staticKey) });
