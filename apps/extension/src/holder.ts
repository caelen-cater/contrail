/**
 * Holds the cast of a link or of a page's video in Firefox, which has no documents that nobody sees. It is in the
 * background there, next to `background.ts`, and starts when a popup first asks for it.
 */
import { version } from '../package.json' with { type: 'json' }
import { answer, mark } from './asks.ts'
import { hostOf } from './host.ts'
import { serve } from './line.ts'
import { storage } from './settings.ts'
import { Stage } from './stage.ts'
import { findWindow } from './window.ts'

/** Firefox ends the background when it has not asked the browser for anything in 30 seconds. */
const SIGN_OF_LIFE = 20_000

let stage: Stage | null = null
let opening: Promise<Stage> | null = null
const open = () => opening ??= Stage.open(hostOf(true, answer), `contrail-extension/${version}`).then(open => stage = open)

serve(open, 'background')
setInterval(() => stage?.isBusy && void chrome.runtime.getPlatformInfo(), SIGN_OF_LIFE)

// The window for sharing takes its cast with it when somebody closes it, and may have no time to say so.
chrome.windows.onRemoved.addListener(async () => {
  if (stage?.isBusy || (await findWindow()) !== null) return
  await mark(null)
  // A link that was sent from there plays on.
  if (await Stage.hasLeftOne(storage)) await (await open()).findAgain()
})
