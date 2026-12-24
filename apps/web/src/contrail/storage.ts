/** What this browser keeps: its own keys and the displays it knows. */
import { core } from './core.ts'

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

/** The keys of this browser, made on first use. Without storage they last as long as the page. */
export function identity(): Uint8Array {
  const read = () => {
    try {
      const bytes = toBytes(localStorage.getItem(IDENTITY) ?? '')
      core.deviceId(bytes)
      return bytes
    } catch {
      return null
    }
  }
  const stored = read()
  if (stored) return stored
  const fresh = core.newIdentity()
  try {
    localStorage.setItem(IDENTITY, toText(fresh))
  } catch {
    return fresh
  }
  // Another tab may have made keys at the same moment. Whatever is stored now counts.
  return read() ?? fresh
}

/** Displays that know this browser are kept for good. Those it visits as a guest go with the tab. */
export class KnownDisplays {
  all(): KnownDisplay[] {
    const guests = list(sessionStore())
    const kept = list(localStore()).filter(({ id }) => !guests.some(guest => guest.id === id))
    return [...guests, ...kept].sort((a, b) => b.usedAt - a.usedAt)
  }

  get(id: string): KnownDisplay | undefined {
    return this.all().find(display => display.id === id)
  }

  save(display: KnownDisplay, guest: boolean): void {
    this.remove(display.id)
    const store = guest ? sessionStore() : localStore()
    write(store, [display, ...list(store)])
  }

  used(id: string): void {
    for (const store of [sessionStore(), localStore()]) {
      write(store, list(store).map(display => (display.id === id ? { ...display, usedAt: Date.now() } : display)))
    }
  }

  remove(id: string): void {
    for (const store of [sessionStore(), localStore()]) write(store, list(store).filter(display => display.id !== id))
  }

  /** Calls back when another tab changes the list. */
  watch(changed: () => void): void {
    addEventListener('storage', event => event.key === DISPLAYS && changed())
  }
}

export function ownName(): string {
  return localStore()?.getItem(NAME) || guessName(navigator)
}

export function setOwnName(name: string): void {
  try {
    localStore()?.setItem(NAME, name)
  } catch {
    // It is then forgotten with the page.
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

function localStore(): Storage | null {
  try {
    return localStorage
  } catch {
    return null
  }
}

function sessionStore(): Storage | null {
  try {
    return sessionStorage
  } catch {
    return null
  }
}

function list(store: Storage | null): KnownDisplay[] {
  try {
    const stored: unknown = JSON.parse(store?.getItem(DISPLAYS) ?? '[]')
    return Array.isArray(stored) ? stored : []
  } catch {
    return []
  }
}

function write(store: Storage | null, displays: KnownDisplay[]): void {
  try {
    store?.setItem(DISPLAYS, JSON.stringify(displays))
  } catch {
    // Storage is full or switched off. The display will ask for its code next time.
  }
}
