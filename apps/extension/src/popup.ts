/** What opens from the icon. It is gone as soon as somebody clicks elsewhere, so nothing depends on it. */
import { version } from '../package.json' with { type: 'json' }
import { hostOf } from './host.ts'
import { call, lineTo, type Line } from './line.ts'
import { look, type Look } from './page.ts'
import { ORDER, remembered, WISH } from './settings.ts'
import type { Order, Shown, What } from './shown.ts'
import { Stage } from './stage.ts'
import { mount, type Here } from './ui/view.ts'

/** Firefox has no offscreen documents, and no way to capture a tab either. */
const isFirefox = __BROWSER__ === 'firefox'
const app = `contrail-extension/${version}`
const settingsOnly = document.body.dataset['open'] === 'settings'

const [tab, { known, site }, session, allowed] = await Promise.all([
  chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab),
  remembered(),
  chrome.storage.session.get(WISH),
  isFirefox ? false : chrome.permissions.contains({ permissions: ['tabCapture'] }),
])
void chrome.storage.session.remove(WISH)

const FIRST: Shown = {
  scene: 'pick', what: null, device: null, checking: false, codeError: null, until: null, inside: false, numberWrong: false, replace: null, status: null, position: 0, at: 0,
  hasVolume: false, connection: 'up', error: null, note: null, live: null, known, me: '', site, codeLength: null,
}
const here: Here = {
  tab: tab?.id === undefined ? null : { id: tab.id, title: tab.title ?? '', can: canCapture(tab.url) },
  tabs: isFirefox ? 'never' : allowed ? 'yes' : 'ask',
  picture: null, video: null, moves: false,
  wish: (session[WISH] as (What & { kind: 'media' }) | undefined) ?? null,
}

/** Without an address it is one that the browser does not tell extensions about. */
function canCapture(url: string | undefined): boolean {
  return Boolean(url) && !/^(chrome|edge|about|devtools|view-source|chrome-search):|^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore|microsoftedge\.microsoft\.com\/addons)/.test(url!)
}

const view = mount(document.getElementById('app')!, {
  here, first: FIRST, settingsOnly,
  // The browser takes the popup away for its question.
  allow: () => void chrome.permissions.request({ permissions: ['tabCapture'] }).then(() => close()),
  ...(isFirefox && { launch }),
})

/** In Firefox a window or a screen has to be chosen in a page that stays, and nothing else needs one. */
function launch(order: Order): boolean {
  if (order.do === 'choose') void moveToWindow(id => chrome.windows.update(id, { focused: true }))
  else if ('what' in order && order.what.kind === 'screen') void openWindow(order)
  else return false
  return true
}

async function moveToWindow(act: (id: number) => Promise<unknown>): Promise<void> {
  const [there] = await chrome.runtime.getContexts({ contextTypes: ['TAB'] as chrome.runtime.ContextType[], documentUrls: [chrome.runtime.getURL('share.html')] })
  if (there) await act(there.windowId)
}

async function openWindow(order: Order): Promise<void> {
  // One that is still there has nothing on a display, or this popup would show that.
  await moveToWindow(id => chrome.windows.remove(id))
  await chrome.storage.session.set({ [ORDER]: order })
  await chrome.windows.create({ url: 'share.html', type: 'popup', width: 392, height: 640 })
  close()
}

if (tab?.id !== undefined && !settingsOnly) {
  const { id } = tab
  void chrome.tabs.captureVisibleTab({ format: 'jpeg', quality: 70 }).then(picture => view.update({ picture }), () => {})
  void chrome.scripting.executeScript({ target: { tabId: id }, func: look }).then(([found]) => {
    const { video, moves } = found?.result as Look
    view.update({ moves, video: video && { ...video, frameId: found!.frameId } })
  }, () => {})
}

async function stage(): Promise<Line> {
  const there = await call()
  if (there) return there
  if (isFirefox) return lineTo(await Stage.open(hostOf(true), app))
  await chrome.offscreen.createDocument({
    url: 'offscreen.html', reasons: ['USER_MEDIA', 'DISPLAY_MEDIA', 'WEB_RTC'] as chrome.offscreen.Reason[],
    justification: 'Keeps the connection to the display, and sends it the picture and sound of what was chosen, while this popup is closed.',
  }).catch(() => {}) // There is one already, which was not ready yet.
  for (;;) {
    const line = await call()
    if (line) return line
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}
view.connect(await stage())
