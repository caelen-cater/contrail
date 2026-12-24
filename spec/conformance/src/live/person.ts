import { Failure, Skip } from "../harness/check.ts";

export interface Person {
  say(text: string): void;
  /** Hands over every line that is typed, until the function it gives back is called. */
  listen(take: (line: string) => void): () => void;
}

/** Whoever is at the terminal. */
export class Terminal implements Person {
  private early: string[] = [];
  private take: ((line: string) => void) | null = null;

  constructor() {
    void this.read();
  }

  private async read(): Promise<void> {
    for await (const line of console) {
      if (this.take) this.take(line);
      else this.early.push(line);
    }
  }

  say(text: string): void {
    console.log(`\n  >> ${text}\n`);
  }

  listen(take: (line: string) => void): () => void {
    this.take = take;
    // An Enter from before the question is no answer to it.
    for (const line of this.early.splice(0)) if (line.trim() !== "") take(line);
    return () => (this.take = null);
  }
}

/** Says what has to be done, and waits until it has been. Enter passes over it. */
export async function waitForPerson<T>(person: Person, seconds: number, what: string, work: Promise<T>, typed?: (line: string) => void): Promise<T> {
  person.say(what);
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => end(() => reject(new Failure(`nothing happened after: ${what}`, `it within ${seconds} s`, "nothing"))), seconds * 1000);
    const stop = person.listen((line) => {
      if (line.trim() === "") end(() => reject(new Skip("someone pressed Enter to pass over it")));
      else typed?.(line.trim());
    });
    const end = (settle: () => void): void => {
      clearTimeout(timer);
      stop();
      settle();
    };
    work.then(
      (value) => end(() => resolve(value)),
      (error: Error) => end(() => reject(error)),
    );
  });
}
