/** What the parts of the extension ask the browser for, and cannot all do themselves: an offscreen document has none of its interfaces. */
import { placeOf, put } from './page.ts'
import { storage, visits, type Keep } from './settings.ts'
import type { What } from './shown.ts'

type Media = What & { kind: 'media' }

export type Ask =
  | Keep
  | { readonly to: 'background'; readonly do: 'tab'; readonly tabId: number }
  | { readonly to: 'background'; readonly do: 'mark'; readonly name: string | null }
  | { readonly to: 'background'; readonly do: 'place'; readonly what: Media }
  | { readonly to: 'background'; readonly do: 'player'; readonly what: Media; readonly position: number | null }

export async function answer(ask: Ask): Promise<unknown> {
  switch (ask.do) {
    case 'get': return (ask.area === 'local' ? storage : visits).get(ask.key)
    case 'set': return (ask.area === 'local' ? storage : visits).set(ask.key, ask.value)
    case 'tab': return __BROWSER__ === 'chrome' ? chrome.tabCapture.getMediaStreamId({ targetTabId: ask.tabId }) : null
    case 'mark': return mark(ask.name)
    case 'place': return inPage(ask.what, placeOf, [ask.what.url])
    case 'player': return inPage(ask.what, put, [ask.what.url, ask.position])
  }
}

/** Runs something where the player is. The page may be gone, or not be ours to look into. */
async function inPage<A extends unknown[], R>({ player }: Media, func: (...args: A) => R, args: A): Promise<R | null> {
  if (!player) return null
  const target = { tabId: player.tabId, frameIds: [player.frameId] }
  const [done] = await chrome.scripting.executeScript({ target, func, args }).catch(() => [])
  return (done?.result as R | undefined) ?? null
}

export async function mark(name: string | null): Promise<void> {
  const folder = name === null ? 'icons/icon' : 'icons/on'
  await chrome.action.setIcon({ path: { 16: `${folder}-16.png`, 32: `${folder}-32.png` } })
  await chrome.action.setTitle({ title: name === null ? 'Send to Contrail' : `Contrail: on ${name}` })
}
