import type { Subprocess } from "bun";
import { Failure, Inbox, skip, sleep } from "../harness/check.ts";

export interface DriverEvent {
  event: string;
  handle?: number;
  [key: string]: any;
}

/** The driver answered {"ok":false}. */
export class DriverError extends Error {
  constructor(
    readonly request: string,
    readonly code: string,
  ) {
    super(`the driver answered "${request}" with the error ${code}`);
  }
}

/** Something that answers driver requests: a program on the other end of a pipe, or code in this process. */
export interface DriverLike {
  readonly events: Inbox<DriverEvent>;
  call(what: string, fields?: Record<string, unknown>, timeout?: number): Promise<Record<string, any>>;
  stop(): Promise<void>;
}

export class Driver implements DriverLike {
  readonly events = new Inbox<DriverEvent>("the driver");
  private readonly waiting = new Map<number, { what: string; resolve: (v: Record<string, any>) => void; reject: (e: Error) => void }>();
  private readonly process: Subprocess<"pipe", "pipe", "pipe">;
  private readonly errors: string[] = [];
  private id = 1;
  private over: Failure | null = null;

  constructor(command: string[]) {
    this.process = Bun.spawn(command, { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    void this.readLines(this.process.stdout, (line) => this.line(line));
    const lastWords = this.readLines(this.process.stderr, (line) => {
      this.errors.push(line);
      if (this.errors.length > 40) this.errors.shift();
    });
    void this.process.exited.then(async (code) => {
      // A child of the driver can hold its standard error open.
      await Promise.race([lastWords, sleep(500)]);
      const tail = this.errors.slice(-8).join("\n        ");
      this.over = new Failure("the driver stopped", "a running driver", `exit code ${code}${tail ? `. Its last words:\n        ${tail}` : ""}`);
      this.events.break(this.over);
      for (const w of this.waiting.values()) w.reject(this.over);
      this.waiting.clear();
    });
  }

  get running(): boolean {
    return this.over === null;
  }

  private async readLines(stream: ReadableStream<Uint8Array>, take: (line: string) => void): Promise<void> {
    const decoder = new TextDecoder();
    let held = "";
    for await (const chunk of stream) {
      held += decoder.decode(chunk, { stream: true });
      const lines = held.split("\n");
      held = lines.pop()!;
      for (const line of lines) if (line.trim() !== "") take(line);
    }
  }

  private line(line: string): void {
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      const wrong = new Failure("the driver wrote something that is not JSON to its standard output", "one JSON object per line", line.slice(0, 300));
      this.events.break(wrong);
      for (const w of this.waiting.values()) w.reject(wrong);
      this.waiting.clear();
      return;
    }
    if (typeof m.event === "string") {
      this.events.push(m);
      return;
    }
    const w = this.waiting.get(m.id);
    if (!w) return;
    this.waiting.delete(m.id);
    if (m.ok === true) w.resolve(m);
    else w.reject(new DriverError(w.what, String(m.error)));
  }

  call(what: string, fields: Record<string, unknown> = {}, timeout = 15_000): Promise<Record<string, any>> {
    if (this.over) return Promise.reject(this.over);
    const id = this.id++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Failure(`the driver did not answer "${what}"`, `an answer within ${timeout / 1000} s`, "nothing"));
      }, timeout);
      const end =
        <T>(f: (v: T) => void) =>
        (v: T) => {
          clearTimeout(timer);
          f(v);
        };
      this.waiting.set(id, { what, resolve: end(resolve), reject: end(reject) });
      void this.write(`${JSON.stringify({ id, do: what, ...fields })}\n`);
    });
  }

  private async write(line: string): Promise<void> {
    try {
      this.process.stdin.write(line);
      await this.process.stdin.flush();
    } catch {
      // The driver is gone. Its exit says so to everyone who waits.
    }
  }

  async stop(): Promise<void> {
    if (this.over) return;
    this.process.stdin.end();
    const left = await Promise.race([this.process.exited, new Promise((r) => setTimeout(() => r("late"), 2000))]);
    if (left === "late") this.process.kill();
  }
}

/** Asks for something a driver may not have, and skips the test if so. */
export async function ask(driver: DriverLike, what: string, fields: Record<string, unknown> = {}, timeout?: number): Promise<Record<string, any>> {
  try {
    return await driver.call(what, fields, timeout);
  } catch (e) {
    if (e instanceof DriverError && e.code === "unknown") return skip(`the driver does not know "${what}"`);
    if (e instanceof DriverError) throw new Failure(e.message, "an answer", `error ${e.code}`);
    throw e;
  }
}
