// Runs before the first picture: which of the still skies stands in for the live one, and which ink stands on it.
import { INKS, TOPS, isTone, tone } from './hours.ts'

const now = new Date()
let zone: string | undefined
try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone } catch { /* an old browser: the middle latitudes */ }
const winterOffset = Math.max(...[0, 6].map(month => new Date(now.getFullYear(), month, 1).getTimezoneOffset()))
const asked = new URLSearchParams(location.search).get('sky')
const sky = isTone(asked) ? asked : tone({ time: now.getTime(), winterOffset, zone })

const root = document.documentElement
root.dataset.sky = sky
root.dataset.code = INKS[sky].code
root.dataset.foot = INKS[sky].foot
document.querySelector('meta[name="theme-color"]')?.setAttribute('content', TOPS[sky])
