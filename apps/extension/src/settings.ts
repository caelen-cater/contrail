/** What the extension keeps in the browser. Nothing of it leaves this computer. */
import type { ContrailStorage, Device } from '@contrail/sdk'

export const SITE = 'contrail.sh'
const KEYS = { site: 'contrail.site', displays: 'contrail.displays' }

/** Where the menu leaves what somebody has pointed at, for the popup that opens next. */
export const WISH = 'wish'
/** Where an order waits for the window that carries it out. */
export const ORDER = 'order'

type Area = 'local' | 'session'

/** An offscreen document has no `chrome.storage`, so the background keeps things for it. */
export type Keep =
  | { readonly to: 'background'; readonly do: 'get'; readonly area: Area; readonly key: string }
  | { readonly to: 'background'; readonly do: 'set'; readonly area: Area; readonly key: string; readonly value: string }

const keptIn = (area: Area): ContrailStorage => chrome.storage
  ? {
      get: async key => (await chrome.storage[area].get(key))[key] as string | undefined,
      set: (key, value) => chrome.storage[area].set({ [key]: value }),
      watch: changed => chrome.storage.onChanged.addListener((changes, where) => {
        if (where === area) Object.keys(changes).forEach(changed)
      }),
    }
  : {
      get: async key => ((await chrome.runtime.sendMessage({ to: 'background', do: 'get', area, key } satisfies Keep)) as { value?: string }).value,
      set: (key, value) => chrome.runtime.sendMessage({ to: 'background', do: 'set', area, key, value } satisfies Keep),
    }

export const storage = keptIn('local')
/** For displays that let this browser in only for a visit. It is empty again when the browser closes. */
export const visits = keptIn('session')

export const readSite = async (): Promise<string> => (await storage.get(KEYS.site)) || SITE
export const writeSite = async (site: string): Promise<void> => storage.set(KEYS.site, site)

/** A host as people type or paste it, `null` when it is none. A bare one means https, so only plain http has to be written down. */
export function hostIn(text: string): string | null {
  const [, scheme = 'https://', rest = ''] = /^(https?:\/\/)?(.*)$/is.exec(text.trim())!
  try {
    const { host, hostname, username } = new URL(`${scheme}${rest}`)
    if (username || !/^localhost$|\.[^.]|^\[/.test(hostname)) return null
    return scheme.toLowerCase() === 'http://' ? `http://${host}` : host
  } catch {
    return null
  }
}

/** The list as it was left, for the first picture of a popup, before anything else has started. */
export async function remembered(): Promise<{ known: Device[]; site: string }> {
  const [site, ...lists] = await Promise.all([readSite(), visits.get(KEYS.displays), storage.get(KEYS.displays)])
  try {
    const kept = lists.flatMap(list => JSON.parse(list ?? '[]') as { id: string; name: string; usedAt: number }[])
    return { site, known: kept.sort((a, b) => b.usedAt - a.usedAt).map(({ id, name }) => ({ id, name, known: true })) }
  } catch {
    return { site, known: [] }
  }
}
