// The living sky of a display that has no browser: the page that the apps for Android and iPhone open in a web view, with the
// little of a browser that it needs. The app talks to it in the same words (`SkyOrder`, `SkyWord` in ContrailSky).
import { install as host } from './host.js'
import { makePage } from './document.js'
import { opened } from '../../../../sky/src/world/make/keep.js'

let it = null, page = null, port = null, contexts = [], card = null, programs = null

export function install(native) {
  it = host(native)
  const { turn } = it
  // What has been drawn on the canvas since the last turn is shown with this one, as a browser does it.
  it.turn = now => { const more = turn.call(it, now); for (const gl of contexts) if (gl.drawn && !gl.gone) gl.show(); return more }
  page = makePage(native, () => [card, programs], { width: 1920, height: 1080, ratio: 1 })
  const { open } = page
  page.open = canvas => { const gl = open(canvas); contexts = [gl]; return gl }
  return it
}

/**
 * @param given the card, as Swift makes it; @param list its programs, as JSON; @param land the bytes of the land and @param note where in them what is
 * @param say hears what the page says; @param width, @param height points of the display, @param ratio pixels for each
 */
export async function open(given, list, land, note, say, width, height, ratio) {
  card = given; programs = JSON.parse(list); Object.assign(page, { width, height, ratio })
  globalThis.Worker = class { postMessage() { setTimeout(() => this.onmessage?.({ data: opened(note, land) }), 0) } terminate() {} }
  await import('../../../android/shared/src/main/assets/sky/page.js')
  port = { postMessage: text => say(text), onmessage: null }
  page.tell('message', { ports: [port] })
  for (const text of early.splice(0)) port.onmessage({ data: text })
}
const early = []
export function tell(text) { if (port?.onmessage) port.onmessage({ data: text }); else early.push(text) }
export function resize(width, height, ratio) { Object.assign(page, { width, height, ratio }); page.tell('resize') }
