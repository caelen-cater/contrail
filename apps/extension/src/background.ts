/**
 * The part that is always there, and mostly asleep: the menu on the right mouse button, the icon, and what an
 * offscreen document has to ask for because it has none of the browser's interfaces itself.
 */
import { placeOf, put } from './page.ts'
import { storage, visits, WISH, type Keep } from './settings.ts'
import type { What } from './shown.ts'

type Media = What & { kind: 'media' }

export type Ask =
  | Keep
  | { readonly to: 'background'; readonly do: 'tab'; readonly tabId: number }
  | { readonly to: 'background'; readonly do: 'mark'; readonly name: string | null }
  | { readonly to: 'background'; readonly do: 'place'; readonly what: Media }
  | { readonly to: 'background'; readonly do: 'player'; readonly what: Media; readonly position: number | null }

const ACTIONS = ['link', 'video', 'audio', 'image'] as const
const NAMES: Readonly<Record<(typeof ACTIONS)[number], string>> = { link: 'Send link to Contrail', video: 'Send video to Contrail', audio: 'Send sound to Contrail', image: 'Send picture to Contrail' }

async function answer(ask: Ask): Promise<unknown> {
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

async function mark(name: string | null): Promise<void> {
  const folder = name === null ? 'icons/icon' : 'icons/on'
  await chrome.action.setIcon({ path: { 16: `${folder}-16.png`, 32: `${folder}-32.png` } })
  await chrome.action.setTitle({ title: name === null ? 'Send to Contrail' : `Contrail: on ${name}` })
}

/** `Holiday film` for `https://example.org/Holiday%20film.mp4`. */
function nameOf(address: string): string {
  const { pathname, hostname } = new URL(address)
  const file = pathname.split('/').at(-1)!.replace(/\.\w{2,5}$/, '')
  try {
    return decodeURIComponent(file) || hostname
  } catch {
    return file
  }
}

chrome.runtime.onMessage.addListener((message: Ask, _from, reply) => {
  if (message.to !== 'background') return
  // What went wrong has to arrive as something that a message can carry.
  answer(message).then(value => reply({ value }), error => reply({ error: String(error?.message ?? error) }))
  return true
})

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    for (const context of ACTIONS) chrome.contextMenus.create({ id: context, title: NAMES[context], contexts: [context], targetUrlPatterns: ['http://*/*', 'https://*/*'] })
  })
})

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const url = info.menuItemId === 'link' ? info.linkUrl : info.srcUrl
  if (!url) return
  const wish: Media = {
    kind: 'media', from: 'link', url, title: nameOf(url),
    ...(tab?.id !== undefined && (info.menuItemId === 'video' || info.menuItemId === 'audio') && { player: { tabId: tab.id, frameId: info.frameId ?? 0 } }),
  }
  void chrome.storage.session.set({ [WISH]: wish })
  // Straight from the click: Firefox opens it for nothing else.
  chrome.action.openPopup().catch(() => chrome.windows.create({ url: 'popup.html', type: 'popup', width: 376, height: 640 }))
})

// Chrome hands over a tab only when it had this permission before the icon was clicked there, and it remembers the click
// until the tab goes to another site. Starting afresh makes it forget, so that the next click counts.
if (__BROWSER__ === 'chrome') chrome.permissions.onAdded.addListener(({ permissions }) => {
  if (permissions?.includes('tabCapture')) chrome.runtime.reload()
})
