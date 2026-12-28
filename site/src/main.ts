import { startCode } from './code-field.ts'
import { startDay } from './day.ts'
import { clockParts, clockText } from './hours.ts'
import { startSky } from './sky.ts'

const calm = matchMedia('(prefers-reduced-motion: reduce)')

startCode(calm)
startClock()
localTimes()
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

/** The hours of the other skies, and of the display, are written as this visitor writes the time. */
function localTimes(): void {
  const at = (text: string): Date => new Date(2026, 0, 1, Number(text.split(':')[0]), Number(text.split(':')[1]))
  for (const time of document.querySelectorAll<HTMLTimeElement>('.clock time[datetime]')) time.textContent = clockText(at(time.dateTime))
  const digits = document.querySelector<HTMLElement>('.face-time')
  const half = document.querySelector<HTMLElement>('.face-half')
  if (!digits || !half) return
  const parts = clockParts(at('7:18'))
  digits.textContent = parts.digits
  half.textContent = parts.half
  half.hidden = !parts.half
}
