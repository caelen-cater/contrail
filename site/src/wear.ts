// The sky of this moment and the ink that stands on it, put on the page. The first script does it before the first
// picture, and both pages do it again as the hours pass: a page left open through an afternoon would otherwise keep
// the ink of the day on the night.
import { INKS, TOPS, isTone, tone } from './hours.ts'

/** Returns whether the sky is another one than the page had. */
export function wearSky(now: Date = new Date()): boolean {
  let zone: string | undefined
  try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone } catch { /* an old browser: the middle latitudes */ }
  const winterOffset = Math.max(...[0, 6].map(month => new Date(now.getFullYear(), month, 1).getTimezoneOffset()))
  const asked = new URLSearchParams(location.search).get('sky')
  const sky = isTone(asked) ? asked : tone({ time: now.getTime(), winterOffset, zone })

  const root = document.documentElement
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
