// The sky of this moment and the ink that stands on it, put on the page. The first script does it before the first
// picture, and both pages do it again as the hours pass: a page left open through an afternoon would otherwise keep
// the ink of the day on the night.
import { INKS, TOPS, isTone, sunHeight, tone } from './hours.ts'

/** Returns whether the sky is another one than the page had. */
export function wearSky(now: Date = new Date()): boolean {
  let zone: string | undefined
  try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone } catch { /* an old browser: the middle latitudes */ }
  const winterOffset = Math.max(...[0, 6].map(month => new Date(now.getFullYear(), month, 1).getTimezoneOffset()))
  const asked = new URLSearchParams(location.search).get('sky')
  const moment = { time: now.getTime(), winterOffset, zone }
  const sky = isTone(asked) ? asked : tone(moment)

  const root = document.documentElement
  // How deep the day's blue is laid on (veil.css): once and a third under a low sun, whose sky is pale, and less
  // than once under a high one. A sky that was asked for by name has no hour, and gets the middle.
  const depth = isTone(asked) ? 1.15 : Math.min(1.35, Math.max(0.9, 1.45 - sunHeight(moment) / 90))
  root.style.setProperty('--deep-1', Math.min(1, depth).toFixed(3))
  root.style.setProperty('--deep-2', Math.max(0, depth - 1).toFixed(3))
  if (root.dataset['sky'] === sky) return false
  root.dataset['sky'] = sky
  root.dataset['code'] = INKS[sky].code
  root.dataset['foot'] = INKS[sky].foot
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', TOPS[sky])
  return true
}

/** How often a page that stays open looks at the clock again. The sky takes a quarter of an hour over its fastest change. */
const LOOK_AGAIN = 60_000

/** Keeps the sky and its ink with the clock. `then` hears of every change. */
export function followSky(then: () => void = () => {}, mayNow: () => boolean = () => true): void {
  const look = (): void => {
    if (!document.hidden && mayNow() && wearSky()) then()
  }
  setInterval(look, LOOK_AGAIN)
  document.addEventListener('visibilitychange', look)
}

/**
 * Whether a graphics card can paint the live sky. One that draws in software would hold the page up for seconds while
 * the scene starts, and not every browser owns up to that when asked, so the card's name is read as well.
 * `anyhow` takes whatever can draw at all: `?live=1`, for tests and pictures on a machine without a card.
 */
export function canPaint(anyhow: boolean): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl', { failIfMajorPerformanceCaveat: !anyhow })
    if (!gl) return false
    if (anyhow) return true
    const named = gl.getExtension('WEBGL_debug_renderer_info')
    const card = String(named ? gl.getParameter(named.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER))
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return !SOFTWARE.test(card)
  } catch {
    return false
  }
}
/** The names that software renderers give themselves. */
export const SOFTWARE = /swiftshader|llvmpipe|lavapipe|softpipe|swrast|software|basic render/i

export interface Pane { x: number; y: number; width: number; height: number; radius: number; opacity: number }
/** How far past the code the sky is kept quiet, in rem: veil.css. */
const QUIET_PAST = 10

/**
 * Where the words stand on the first sky, as the scene wants to hear it: no glass, only a place that its sun keeps
 * out of, as it keeps out of the display's own words. By day that is the column from the code down to the foot, and
 * as far to the right as the sky is kept quiet, so that the sun stands in open sky beside the words and keeps all
 * its light. While the sun is low nothing is kept quiet, and it stands where the still skies have it.
 */
export function wordsPane(code: DOMRect): Pane {
  const box = { x: code.left, y: code.top, width: code.width, height: code.height, radius: 0, opacity: 0 }
  if (document.documentElement.dataset['sky'] !== 'day') return box
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
  return { ...box, width: code.width + QUIET_PAST * rem, height: Math.max(code.height, innerHeight - code.top) }
}
