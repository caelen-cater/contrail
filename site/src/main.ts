import { startCode } from './code-field.ts'
import { placeAt, stateAt, wordsAt, type Leg } from './flight.ts'
import { clockParts, clockText } from './hours.ts'
import { showKnown } from './known.ts'
import { makePainter } from './standin.ts'

const calm = matchMedia('(prefers-reduced-motion: reduce)')
const root = document.documentElement
const query = new URLSearchParams(location.search)

startCode(calm)
startCode(calm, '#code-again')
showKnown()
remember()
localTimes()
startSteps()
startPill()
if (query.get('flight') !== '0') startFlight()
root.classList.add('ready')

/** The hours on the page, and on the displays it shows, are written as this visitor writes the time. */
function localTimes(): void {
  const at = (text: string): Date => new Date(2026, 0, 1, Number(text.split(':')[0]), Number(text.split(':')[1]))
  for (const time of document.querySelectorAll<HTMLTimeElement>('.fix time[datetime]')) {
    const parts = clockParts(at(time.dateTime))
    time.textContent = parts.half ? `${parts.digits} ${parts.half}` : parts.digits
  }
  for (const now of document.querySelectorAll<HTMLElement>('.face-now')) {
    const digits = now.querySelector<HTMLElement>('.face-time')
    const half = now.querySelector<HTMLElement>('.face-half')
    if (!digits || !half) continue
    const [hours = '0', minutes = '0'] = (digits.textContent ?? '').split(':')
    const parts = clockParts(new Date(2026, 0, 1, (Number(hours) % 12) + (half.textContent === 'pm' ? 12 : 0), Number(minutes)))
    digits.textContent = parts.digits
    half.textContent = parts.half
    half.hidden = !parts.half
  }
  void clockText
}

/** The page that sends has the same type. It shows it at once in a browser that it knows has had it. */
function remember(): void {
  void document.fonts?.ready.then(() => {
    try { localStorage.setItem('contrail.type', '1') } catch { /* a browser that keeps nothing */ }
  })
}

/** The leg with the display holds still while the page is moved through it, and its four steps happen one after the other. */
function startSteps(): void {
  const how = document.querySelector<HTMLElement>('.leg-how')
  if (!how || !('IntersectionObserver' in window)) return
  root.classList.add('told')
  let asked = false
  const step = (): void => {
    asked = false
    const box = how.getBoundingClientRect()
    const through = -box.top / Math.max(1, box.height - innerHeight)
    const now = String(Math.min(4, Math.max(1, 1 + Math.floor(through * 4.15))))
    if (how.dataset.step === now) return
    const before = how.dataset.step
    how.dataset.step = now
    if (now === '2' && before === '1' && !calm.matches) hop()
  }
  /** The typed code leaves the page that sends and lands in the code on the display's card. */
  const hop = (): void => {
    const stage = how.querySelector<HTMLElement>('.stage')
    const mark = how.querySelector<HTMLElement>('.hop')
    const from = how.querySelector<HTMLElement>('.sender-typed .code-dash')
    const to = how.querySelector<HTMLElement>('.face-code .code-dash')
    if (!stage || !mark || !from || !to) return
    const [s, a, b] = [stage, from, to].map(el => el.getBoundingClientRect()) as [DOMRect, DOMRect, DOMRect]
    const x = a.right - s.left, y = a.top + a.height / 2 - s.top
    const dx = b.right - s.left - x, dy = b.top + b.height / 2 - s.top - y
    mark.style.setProperty('--x', `${x}px`)
    mark.style.setProperty('--y', `${y}px`)
    mark.style.setProperty('--turn', `${Math.atan2(dy, dx)}rad`)
    mark.style.setProperty('--reach', `${Math.hypot(dx, dy)}px`)
    mark.classList.remove('go')
    void mark.offsetWidth
    // After the last character has been typed.
    setTimeout(() => mark.classList.add('go'), 700)
  }
  // Only while the leg is in the window does the page's movement have to be looked at.
  const listen = (): void => { if (!asked) { asked = true; requestAnimationFrame(step) } }
  new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) addEventListener('scroll', listen, { passive: true })
    else removeEventListener('scroll', listen)
    step()
  }).observe(how)

  // Every part comes in once, as it is reached.
  const seen = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      entry.target.classList.add('seen')
      seen.unobserve(entry.target)
    }
  }, { rootMargin: '0px 0px -12% 0px' })
  for (const part of document.querySelectorAll('.leg-words, .leg figure, .leg .board')) seen.observe(part)
}

function startFlight(): void {
  const canvas = document.querySelector<HTMLCanvasElement>('.air-sky')
  const plane = document.querySelector<HTMLElement>('.air-plane')
  const veil = document.querySelector<HTMLElement>('.air-veil')
  const down = document.querySelector<HTMLElement>('.down')
  const arc = document.querySelector<SVGPathElement>('#down-path')
  const between = document.querySelector<HTMLElement>('.leg-between')
  const parts = [...document.querySelectorAll<HTMLElement>('[data-station]')]
  if (!canvas || !canvas.getContext('2d') || parts.length < 2) return
  root.classList.add('fly')
  const painter = makePainter(canvas)

  let legs: Leg[] = []
  let height = 1
  let tall = false
  let shown = -1
  let wanted = 0
  let frame = 0
  let drawnAt = -1
  let drawnY = -1
  const said: string[] = []

  function measure(): void {
    height = innerHeight
    tall = innerHeight > innerWidth
    const y = scrollY
    legs = parts.map(part => { const box = part.getBoundingClientRect(); return { top: box.top + y, bottom: box.bottom + y } })
    painter.resize()
    drawnAt = -1
    ask()
  }

  function draw(): void {
    frame = 0
    const y = scrollY
    wanted = query.has('at') ? Number(query.get('at')) : placeAt(y, legs, height)
    // Whoever asked for less motion gets no flight: the sky of each part stands still, and the next one takes its place.
    if (calm.matches) wanted = Math.round(wanted)
    // The camera follows the page with a little weight, so that a turn of the wheel is a movement and not a jump.
    // A leap, as a link within the page makes, is not flown through.
    if (shown < 0 || Math.abs(wanted - shown) < 0.0004 || query.has('still') || calm.matches) shown = wanted
    else if (Math.abs(wanted - shown) > 0.5) shown = wanted - Math.sign(wanted - shown) * 0.5
    else shown += (wanted - shown) * 0.2
    if (shown !== drawnAt) {
      drawnAt = shown
      const state = stateAt(shown, tall)
      const where = painter.paint(state)
      if (plane) {
        const there = state.aircraft.there
        plane.style.opacity = there.toFixed(3)
        plane.style.transform = `translate3d(${where.x.toFixed(1)}px, ${where.y.toFixed(1)}px, 0) rotate(${(-state.aircraft.flies).toFixed(2)}deg)`
        plane.style.setProperty('--trail', `${((innerWidth * state.aircraft.trail) / 50).toFixed(0)}px`)
      }
      const words = wordsAt(shown, tall)
      veil?.style.setProperty('opacity', words.veil.toFixed(3))
      veil?.style.setProperty('--reach', `${(words.reach * 100).toFixed(0)}%`)
      parts.forEach((part, i) => {
        const there = words.there[i]!.toFixed(2)
        if (said[i] === there) return
        said[i] = there
        part.style.opacity = there
        // Words that are not there are not in the way of a click either. They stay where the keyboard and a screen reader find them.
        part.style.pointerEvents = there === '0.00' ? 'none' : ''
      })
      if (arc && where.radius && shown < 0.02) {
        const r = Math.max(320, where.radius)
        const sag = r - Math.sqrt(r * r - 300 * 300)
        arc.setAttribute('d', `M-300 ${sag.toFixed(1)}A${r.toFixed(0)} ${r.toFixed(0)} 0 0 1 300 ${sag.toFixed(1)}`)
        down?.style.setProperty('--rim', `${where.horizon.toFixed(1)}px`)
      }
    }
    if (y !== drawnY) {
      drawnY = y
      if (down) down.style.opacity = Math.max(0, 1 - y / (height * 0.14)).toFixed(3)
      if (between) {
        const leg = legs[parts.indexOf(between)]
        if (leg) {
          const through = (y + height * 0.5 - leg.top) / Math.max(1, leg.bottom - leg.top)
          const step = through < 0.4 ? '1' : through < 0.62 ? '2' : '3'
          if (between.dataset.step !== step) between.dataset.step = step
        }
      }
    }
    if (shown !== wanted) ask()
  }
  function ask(): void { if (!frame) frame = requestAnimationFrame(draw) }

  // Whoever comes to a link with the keyboard has to see it: its part of the page is brought to where its words stand.
  document.addEventListener('focusin', event => {
    const target = event.target as HTMLElement
    const part = target.closest<HTMLElement>('[data-station]')
    if (part && Number(part.style.opacity || '1') < 1 && target.matches(':focus-visible')) target.scrollIntoView({ block: 'center' })
  })
  addEventListener('scroll', ask, { passive: true })
  addEventListener('resize', measure)
  if ('ResizeObserver' in window) new ResizeObserver(measure).observe(document.body)
  void document.fonts?.ready.then(measure)
  measure()
}

/** Once the first screen has gone, the way back to the code is at the top of the window. */
function startPill(): void {
  const pill = document.querySelector<HTMLElement>('.pill')
  const hero = document.querySelector<HTMLElement>('.hero')
  if (!pill || !hero || !('IntersectionObserver' in window)) return
  new IntersectionObserver(entries => { pill.classList.toggle('on', !entries.some(entry => entry.isIntersecting)) }, { rootMargin: '-45% 0px 0px 0px' }).observe(hero)
  // The box takes the keyboard once the page has come back up to it.
  pill.addEventListener('click', () => {
    const input = document.querySelector<HTMLInputElement>('#code-input')
    const until = performance.now() + 3000
    const arrive = (): void => {
      if (scrollY > 4 && performance.now() < until) return void requestAnimationFrame(arrive)
      input?.focus({ preventScroll: true })
    }
    requestAnimationFrame(arrive)
  })
}
