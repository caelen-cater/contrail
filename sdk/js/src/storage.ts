/** What a sender keeps: its own keys, its name and the displays it knows. */
import type { ContrailStorage } from './api.ts'

const IDENTITY = 'contrail.identity'
const DISPLAYS = 'contrail.displays'
const NAME = 'contrail.name'

export interface KnownDisplay {
  id: string
  name: string
  /** The engine's own bytes, as base64. */
  pairing: string
  usedAt: number
}

export const toText = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes))
export const toBytes = (text: string): Uint8Array => Uint8Array.from(atob(text), char => char.charCodeAt(0))

/** The browser's own storage. Reading it can throw where a page may not keep anything. */
const webStorage = (which: 'localStorage' | 'sessionStorage'): ContrailStorage => ({
  get(key) {
    try {
      return globalThis[which].getItem(key)
    } catch {
      return null
    }
  },
  set(key, value) {
    try {
      globalThis[which].setItem(key, value)
    } catch {
      // Storage is full or switched off. What was to be kept goes with the page.
    }
  },
  watch: changed => globalThis.addEventListener?.('storage', ({ key, storageArea }) => {
    try {
      if (key !== null && storageArea === globalThis[which]) changed(key)
    } catch {
      // Then there is nothing in it either.
    }
  }),
})

/** For whoever brings storage for what stays, and none for what goes with the visit. */
function untilTheEnd(): ContrailStorage {
  const kept = new Map<string, string>()
  return { get: key => kept.get(key) ?? null, set: (key, value) => void kept.set(key, value) }
}

const isPromise = (value: unknown): value is PromiseLike<unknown> => typeof (value as PromiseLike<unknown> | null)?.then === 'function'

/** One storage that can be read without waiting. Quick ones are asked every time, because other tabs write to them too. */
class Shelf {
  readonly #storage: ContrailStorage
  readonly #seen = new Map<string, string | null>()
  #quick = true

  constructor(storage: ContrailStorage, keys: readonly string[], changed: () => void) {
    this.#storage = storage
    storage.watch?.(key => {
      if (keys.includes(key)) void this.load([key]).then(changed)
    })
  }

  async load(keys: readonly string[]): Promise<void> {
    await Promise.all(keys.map(async key => {
      const value = this.#storage.get(key)
      if (!isPromise(value)) return
      this.#quick = false
      this.#seen.set(key, (await value) ?? null)
    }))
  }

  get(key: string): string | null {
    if (!this.#quick) return this.#seen.get(key) ?? null
    const value = this.#storage.get(key)
    return isPromise(value) ? null : value ?? null
  }

  set(key: string, value: string): Promise<void> {
    this.#seen.set(key, value)
    return Promise.resolve(this.#storage.set(key, value))
  }
}

/** Displays that know this sender are kept for good. Those it visits as a guest go with the tab. */
export class Kept {
  readonly #lasting: Shelf
  readonly #visits: Shelf
  readonly #watchers = new Set<() => void>()
  /** Where nothing can be stored, a name still holds for as long as the page. */
  #name = ''

  constructor({ storage, visitStorage }: { storage?: ContrailStorage; visitStorage?: ContrailStorage } = {}) {
    const changed = () => this.#watchers.forEach(tell => tell())
    this.#lasting = new Shelf(storage ?? webStorage('localStorage'), [DISPLAYS, NAME], changed)
    this.#visits = new Shelf(visitStorage ?? (storage ? untilTheEnd() : webStorage('sessionStorage')), [DISPLAYS], changed)
  }

  /** Reads everything once. Only slow storage needs it. */
  async load(): Promise<void> {
    await Promise.all([this.#lasting.load([IDENTITY, DISPLAYS, NAME]), this.#visits.load([DISPLAYS])])
  }

  /** Calls back when somebody else has changed the list, such as another tab. */
  watch(changed: () => void): void {
    this.#watchers.add(changed)
  }

  /** The keys of this sender, made on first use. Without storage they last as long as the page. */
  async identity(engine: { newIdentity(): Uint8Array; deviceId(identity: Uint8Array): string }): Promise<Uint8Array> {
    const read = () => {
      try {
        const bytes = toBytes(this.#lasting.get(IDENTITY) ?? '')
        engine.deviceId(bytes)
        return bytes
      } catch {
        return null
      }
    }
    const stored = read()
    if (stored) return stored
    const fresh = engine.newIdentity()
    await this.#lasting.set(IDENTITY, toText(fresh)).catch(() => {})
    // Another tab may have made keys at the same moment. Whatever is stored now counts.
    await this.#lasting.load([IDENTITY])
    return read() ?? fresh
  }

  get name(): string {
    return this.#lasting.get(NAME) || this.#name || guessName(globalThis.navigator ?? { userAgent: '' })
  }

  set name(name: string) {
    this.#name = name.trim()
    void this.#lasting.set(NAME, this.#name).catch(() => {})
  }

  all(): KnownDisplay[] {
    const guests = list(this.#visits)
    const kept = list(this.#lasting).filter(({ id }) => !guests.some(guest => guest.id === id))
    return [...guests, ...kept].sort((a, b) => b.usedAt - a.usedAt)
  }

  get(id: string): KnownDisplay | undefined {
    return this.all().find(display => display.id === id)
  }

  save(display: KnownDisplay, guest: boolean): void {
    this.remove(display.id)
    const shelf = guest ? this.#visits : this.#lasting
    write(shelf, [display, ...list(shelf)])
  }

  used(id: string): void {
    for (const shelf of [this.#visits, this.#lasting]) {
      if (list(shelf).some(display => display.id === id)) {
        write(shelf, list(shelf).map(display => (display.id === id ? { ...display, usedAt: Date.now() } : display)))
      }
    }
  }

  remove(id: string): void {
    for (const shelf of [this.#visits, this.#lasting]) {
      const others = list(shelf).filter(display => display.id !== id)
      if (others.length < list(shelf).length) write(shelf, others)
    }
  }
}

/** What the display calls this browser, such as "Chrome on Mac". */
export function guessName({ userAgent: agent, maxTouchPoints = 0 }: { userAgent: string; maxTouchPoints?: number }): string {
  const browser = [[/Edg/, 'Edge'], [/OPR\//, 'Opera'], [/Firefox|FxiOS/, 'Firefox'], [/SamsungBrowser/, 'Samsung Internet'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']] as const
  const ipad = /iPad/.test(agent) || (/Macintosh/.test(agent) && maxTouchPoints > 1)
  const system = [[/iPhone/, 'iPhone'], [/Android/, 'Android'], [/CrOS/, 'Chromebook'], [/Windows/, 'Windows'], [/Macintosh/, 'Mac'], [/Linux/, 'Linux']] as const
  const first = (names: readonly (readonly [RegExp, string])[]) => names.find(([pattern]) => pattern.test(agent))?.[1]
  const place = ipad ? 'iPad' : first(system)
  return [first(browser) ?? 'A browser', place && `on ${place}`].filter(Boolean).join(' ')
}

function list(shelf: Shelf): KnownDisplay[] {
  try {
    const stored: unknown = JSON.parse(shelf.get(DISPLAYS) ?? '[]')
    return Array.isArray(stored) ? stored : []
  } catch {
    return []
  }
}

function write(shelf: Shelf, displays: KnownDisplay[]): void {
  void shelf.set(DISPLAYS, JSON.stringify(displays)).catch(() => {}) // It asks for its code again next time.
}
