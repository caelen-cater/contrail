/** The document that holds the cast in Chrome and Edge. Nobody sees it, and it outlives the popup. */
import { version } from '../package.json' with { type: 'json' }
import { hostOf } from './host.ts'
import { serve } from './line.ts'
import { Stage } from './stage.ts'

/** How long an unused one stays, for people who only close the popup for a moment. */
const LINGER = 20_000

const stage = await Stage.open(hostOf(false), `contrail-extension/${version}`)
let lines = 0
let leaving: ReturnType<typeof setTimeout> | undefined

function leave(): void {
  clearTimeout(leaving)
  if (!lines && !stage.isBusy) leaving = setTimeout(() => !lines && !stage.isBusy && close(), LINGER)
}

chrome.runtime.onConnect.addListener(() => {
  lines++
  clearTimeout(leaving)
})
serve(() => stage, 'offscreen', () => {
  lines--
  leave()
})
stage.on('news', () => leave())

// When the browser is closed. Otherwise the display waits half a minute for more, with the last picture on it.
addEventListener('pagehide', () => stage.obey({ do: 'cancel' }))
