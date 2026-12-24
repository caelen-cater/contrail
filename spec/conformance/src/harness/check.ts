import { difference, show } from "./match.ts";

/** What a test throws when the thing under test is wrong. */
export class Failure extends Error {
  constructor(
    message: string,
    readonly expected?: string,
    readonly actual?: string,
  ) {
    super(message);
  }
}

export class Skip extends Error {}

export function fail(message: string, expected?: string, actual?: string): never {
  throw new Failure(message, expected, actual);
}

export const skip = (reason: string): never => {
  throw new Skip(reason);
};

export function check(ok: boolean, message: string, expected?: string, actual?: unknown): asserts ok {
  if (!ok) fail(message, expected, actual === undefined ? undefined : typeof actual === "string" ? actual : show(actual));
}

export function equal(actual: unknown, expected: unknown, what: string): void {
  const same = actual instanceof Uint8Array && expected instanceof Uint8Array ? show(actual) === show(expected) : null;
  if (same === true) return;
  const wrong = same === false ? "" : difference(expected, actual);
  if (wrong !== null) fail(`${what} is wrong${wrong ? `: ${wrong}` : ""}`, show(expected), show(actual));
}

export function oneOf(actual: unknown, allowed: readonly unknown[], what: string): void {
  if (!allowed.includes(actual)) fail(`${what} is wrong`, allowed.map(show).join(" or "), show(actual));
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Things that arrive, and the tests that wait for them. */
export class Inbox<T> {
  private readonly held: { item: T; at: number }[] = [];
  private readonly waiting = new Set<{ take: (item: T) => boolean; fail: (e: Error) => void }>();
  readonly history: { item: T; at: number }[] = [];
  private broken: Error | null = null;

  constructor(
    private readonly name: string,
    private readonly describe: (item: T) => string = show,
  ) {}

  push(item: T): void {
    const entry = { item, at: performance.now() };
    this.history.push(entry);
    for (const w of this.waiting) if (w.take(item)) return;
    this.held.push(entry);
  }

  /** Makes every present and later wait fail, when nothing can arrive any more. */
  break(error: Error): void {
    this.broken = error;
    for (const w of [...this.waiting]) w.fail(error);
  }

  /** The first item that fits, which is then taken out. */
  next<S extends T>(fits: ((item: T) => item is S) | ((item: T) => boolean), what: string, timeout = 5000): Promise<S> {
    const at = this.held.findIndex((h) => fits(h.item));
    if (at >= 0) return Promise.resolve(this.held.splice(at, 1)[0]!.item as S);
    if (this.broken) return Promise.reject(this.broken);
    return new Promise<S>((resolve, reject) => {
      const entry = {
        take: (item: T) => {
          if (!fits(item)) return false;
          done();
          resolve(item as S);
          return true;
        },
        fail: (e: Error) => {
          done();
          reject(e);
        },
      };
      const timer = setTimeout(
        () => entry.fail(new Failure(`${what} did not come`, `${what} within ${timeout / 1000} s`, this.recent())),
        timeout,
      );
      const done = () => {
        clearTimeout(timer);
        this.waiting.delete(entry);
      };
      this.waiting.add(entry);
    });
  }

  /** Fails if something that fits has arrived or arrives within `ms`. */
  async none(fits: (item: T) => boolean, what: string, ms = 600): Promise<void> {
    const found = this.held.find((h) => fits(h.item));
    if (found) fail(`${what} came, and should not have`, `no ${what}`, this.describe(found.item));
    if (this.broken) return;
    await new Promise<void>((resolve, reject) => {
      const entry = {
        take: (item: T) => {
          if (!fits(item)) return false;
          done();
          reject(new Failure(`${what} came, and should not have`, `no ${what}`, this.describe(item)));
          return true;
        },
        fail: () => {
          done();
          resolve();
        },
      };
      const timer = setTimeout(() => entry.fail(), ms);
      const done = () => {
        clearTimeout(timer);
        this.waiting.delete(entry);
      };
      this.waiting.add(entry);
    });
  }

  count(fits: (item: T) => boolean): number {
    return this.history.filter((h) => fits(h.item)).length;
  }

  clear(fits: (item: T) => boolean = () => true): void {
    for (let i = this.held.length - 1; i >= 0; i--) if (fits(this.held[i]!.item)) this.held.splice(i, 1);
  }

  private recent(): string {
    if (this.history.length === 0) return `nothing came from ${this.name}`;
    const last = this.history.slice(-6).map((h) => this.describe(h.item));
    return `from ${this.name}, most recent last: ${last.join("; ")}`;
  }
}

export async function within<T>(ms: number, what: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Failure(`${what} took too long`, `${what} within ${ms / 1000} s`, "nothing")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
