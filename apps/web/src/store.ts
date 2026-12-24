/** Holds one value and tells whoever listens, at most once a microtask, when it has changed. */
export class Store<T extends object> {
  #value: T
  #told = true
  readonly #listeners = new Set<(value: T) => void>()

  constructor(value: T) {
    this.#value = value
  }

  get value(): T {
    return this.#value
  }

  /** Several changes in a row reach the listeners as one. A change that changes nothing reaches nobody. */
  set(change: Partial<T>): void {
    const same = Object.entries(change).every(([key, value]) => Object.is(this.#value[key as keyof T], value))
    if (same) return
    this.#value = { ...this.#value, ...change }
    if (!this.#told) return
    this.#told = false
    queueMicrotask(() => {
      this.#told = true
      for (const listener of [...this.#listeners]) listener(this.#value)
    })
  }

  /** Calls `listener` now and after every change. */
  watch(listener: (value: T) => void): () => void {
    this.#listeners.add(listener)
    listener(this.#value)
    return () => this.#listeners.delete(listener)
  }
}
