/** Firefox's window for sharing a window or a screen: the browser opens its picker for nothing but a click in a page, and the page has to stay. */
import { version } from '../package.json' with { type: 'json' }
import { hostOf } from './host.ts'
import { lineTo, serve } from './line.ts'
import { ORDER } from './settings.ts'
import type { Order } from './shown.ts'
import { Stage } from './stage.ts'
import { mount } from './ui/view.ts'
import type { Asked } from './window.ts'

const stage = await Stage.open(hostOf(true), `contrail-extension/${version}`)
serve(() => stage, 'share')
chrome.runtime.onMessage.addListener((message: Asked, _from, reply) => {
  if (message.to === 'share') reply(stage.isBusy)
})
const order = (await chrome.storage.session.get(ORDER))[ORDER] as Order | undefined
void chrome.storage.session.remove(ORDER)

const view = mount(document.getElementById('app')!, {
  here: { tab: null, tabs: 'never', picture: null, video: null, moves: false, wish: null },
  first: stage.shown,
  allow() {},
})
view.connect(lineTo(stage))
if (order) stage.obey(order)

addEventListener('beforeunload', event => {
  if (stage.shown.live) event.preventDefault()
})
// Otherwise the display waits for more, with the last picture on it.
addEventListener('pagehide', () => stage.obey({ do: 'cancel' }))
