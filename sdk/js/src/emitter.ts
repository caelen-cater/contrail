import type { Unsubscribe } from './api.ts'

/** Typed events for the classes that implement the interface. */
export class Emitter<Events> {
  readonly #handlers = new Map<keyof Events, Set<(value: never) => void>>()

  on<E extends keyof Events>(event: E, handler: (value: Events[E]) => void): Unsubscribe {
    const set = this.#handlers.get(event) ?? new Set()
    this.#handlers.set(event, set.add(handler as (value: never) => void))
    return () => set.delete(handler as (value: never) => void)
  }

  protected emit<E extends keyof Events>(event: E, value: Events[E]): void {
    for (const handler of [...(this.#handlers.get(event) ?? [])]) {
      try {
        (handler as (value: Events[E]) => void)(value)
      } catch (thrown) {
        // As the browser does it with its own events: the console says so, and everybody else hears of it all the same.
        reportError(thrown)
      }
    }
  }
}
