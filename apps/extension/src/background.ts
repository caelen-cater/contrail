/** The part that is always there, and mostly asleep: the menu on the right mouse button, and an ear for what the other parts ask for. */
import { answer, type Ask } from './asks.ts'
import { WISH } from './settings.ts'
import type { What } from './shown.ts'

type Media = What & { kind: 'media' }

const ACTIONS = ['link', 'video', 'audio', 'image'] as const
const NAMES: Readonly<Record<(typeof ACTIONS)[number], string>> = { link: 'Send link to Contrail', video: 'Send video to Contrail', audio: 'Send sound to Contrail', image: 'Send picture to Contrail' }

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
