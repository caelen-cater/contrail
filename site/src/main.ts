import { startCode } from './code-field.ts'
import { startDay } from './day.ts'
import { clockText } from './hours.ts'
import { startSky } from './sky.ts'

const calm = matchMedia('(prefers-reduced-motion: reduce)')

startCode(calm)
startClock()
const day = startDay(calm)
startSky(calm, day)
document.documentElement.classList.add('ready')

/** The first sky is the visitor's own, and so is its clock. */
function startClock(): void {
  const time = document.querySelector<HTMLElement>('.plate-now .clock time')
  if (!time) return
  const asked = new URLSearchParams(location.search).get('hour')
  const tick = (): void => {
    const now = asked === null ? new Date() : new Date(2026, 0, 1, Math.floor(Number(asked)), Math.round((Number(asked) % 1) * 60))
    const text = clockText(now)
    if (time.textContent !== text) time.textContent = text
  }
  tick()
  setInterval(tick, 5000)
}
