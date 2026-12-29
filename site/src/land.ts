// The landing page: the code, and one flight from the edge of space down to a lit room, on which the page says
// what Contrail is. The code works before any of this has run; the flight begins when the page is otherwise idle.
import { startCode } from './code-field.ts'
import { makeLiving, type Living } from './engine.ts'
import { indexOf, keysOf, ramp, stateAt, type Key, type State } from './flight.ts'
import { startGround } from './ground.ts'
import { showKnown } from './known.ts'
import { makeStills } from './stills.ts'

const calm = matchMedia('(prefers-reduced-motion: reduce)')
const root = document.documentElement

startCode(calm)
startCode(calm, '#code-again')
// The box takes the keyboard where somebody arrives at the top of the page. Not after a reload or the back button:
// a browser that is told to give it the keyboard forgets where the page stood.
const arrival = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type ?? 'navigate'
if (arrival === 'navigate' && !location.hash && scrollY < 4 && (!document.activeElement || document.activeElement === document.body)) document.querySelector<HTMLInputElement>('#code-input')?.focus({ preventScroll: true })
showKnown()
void document.fonts?.ready.then(() => {
  try { localStorage.setItem('contrail.type', '1') } catch { /* a browser that keeps nothing */ }
})

const air = document.querySelector<HTMLElement>('.air')
const craft = air?.querySelector<HTMLElement>('.air-craft') ?? null
const trail = craft?.querySelector<HTMLElement>('.air-trail') ?? null
const again = document.querySelector<HTMLElement>('.again')
const wall = document.querySelector<HTMLElement>('.wall')
const down = document.querySelector<HTMLElement>('.down')
const face = wall?.querySelector<HTMLImageElement>('img.home-sky') ?? null
const ROOM = indexOf('room')
const words = document.querySelector<HTMLElement>('.last-words')
const lit = air?.querySelector<HTMLElement>('.air-room') ?? null
let wordsLeft = 0, roomEnd = Infinity, lift = 0
const ground = startGround(calm)
let stage: Living | null = null
let now: State | null = null
const ask = new URLSearchParams(location.search)
let keys: Key[] = []
let asked = false
let width = 1, height = 1
/** Where the stylesheet put the aircraft on the first screen. */
let start: { x: number; y: number; turn: number } | null = null

function measure(): void {
  width = innerWidth || 1
  height = innerHeight || 1
  root.classList.add('flown')
  ground.measure()
  keys = keysOf(ground.holds())
  stage?.size(width, height)
  if (craft) {
    craft.style.transform = ''
    const m = new DOMMatrixReadOnly(getComputedStyle(craft).transform)
    start = { x: m.e, y: m.f, turn: Math.atan2(m.b, m.a) }
  }
  root.classList.remove('under')
  if (words) { words.style.maxWidth = ''; wordsLeft = words.getBoundingClientRect().left }
  const end = document.querySelector<HTMLElement>('.end')
  if (end) roomEnd = end.getBoundingClientRect().bottom + scrollY
  curve()
  paint()
}

/** The words on the edge of the world follow its curve, whatever the window. */
function curve(): void {
  const path = document.querySelector<SVGPathElement>('#down-path')
  if (!path) return
  const radius = parseFloat(getComputedStyle(root).getPropertyValue('--R-px')) || height * (width < height ? 2.4 : 4.45)
  const drop = radius - Math.sqrt(radius * radius - 300 * 300)
  path.setAttribute('d', `M-300 ${drop.toFixed(2)}A${radius.toFixed(0)} ${radius.toFixed(0)} 0 0 1 300 ${drop.toFixed(2)}`)
}

/** The display on the wall of the room is the picture's own: the page lays the display's real face exactly over it. */
function hang(): void {
  const state = now
  const there = state && wall && stage && (state.from === ROOM || (state.to === ROOM && state.mix > 0.72)) ? stage.display(state) : null
  // Night falls on the way in: by the time the glass is passed the lamps are out, and the display lights the room.
  if (lit && state) lit.style.opacity = (state.from === ROOM ? 1 : state.to === ROOM ? ramp(state.mix, 0.3, 0.7) : 0).toFixed(3)
  if (!there || !wall || !state) { root.classList.remove('roomy'); return }
  const [x, down, wide, high] = there
  // When the room is left for the ground under it, the display goes up with the wall it hangs on.
  const top = down - Math.max(0, scrollY + height - roomEnd)
  if (lit) { lit.style.setProperty('--lit-x', `${((x + wide / 2) / width * 100).toFixed(1)}%`); lit.style.setProperty('--lit-y', `${((top + high / 2) / height * 100).toFixed(1)}%`) }
  root.classList.add('roomy')
  wall.style.transform = `translate3d(${x.toFixed(1)}px, ${top.toFixed(1)}px, 0) scale(${(wide / 320).toFixed(4)})`
  // Beside the display where the wall has room for the box, and under it elsewhere.
  const beside = x - wordsLeft - 40, under = state.tall || beside < 230
  root.classList.toggle('under', under)
  if (under) root.style.setProperty('--under', `${Math.round(down + high)}px`)
  const room = under ? '' : `${Math.round(beside / 8) * 8}px`
  if (words && words.style.maxWidth !== room) { words.style.maxWidth = room; words.style.setProperty('--beside', room || '100%') }
}

function paint(): void {
  asked = false
  const y = Math.max(0, scrollY)
  if (keys.length) {
    const state = stateAt(keys, y, width < height * 0.8)
    // With less motion the pictures stand still and one is exchanged for the next.
    if (calm.matches) { state.mix = state.mix < 0.5 ? 0 : 1; state.through = () => 0.5 }
    now = state
    stage?.paint(state)
    // The face of the display in the room is fetched when the house comes into view, not while it lies unseen over the first screen.
    if (face?.dataset.src && state.to >= ROOM - 2) { face.src = face.dataset.src; delete face.dataset.src }
    if (!stage?.live) hang()
    // Behind solid ground nothing of the sky is seen, and nothing of it is drawn.
    stage?.cover(ground.covered(y))
  }
  if (craft && start) {
    // The aircraft climbs out of the light at the edge of the world, crosses the sky while its name is explained, and is gone.
    const at = y / height, on = ramp(at, 0, 1.1)
    const x = start.x + (width * 0.84 - start.x) * on, top = start.y + (height * 0.12 - start.y) * on
    craft.style.transform = `translate3d(${x.toFixed(1)}px, ${top.toFixed(1)}px, 0) rotate(${(start.turn - 0.06 * on).toFixed(4)}rad)`
    craft.style.opacity = (1 - ramp(at, 1.5, 1.9)).toFixed(3)
    // Its trail is long over the edge of the world and shorter over the words about it.
    if (trail) trail.style.transform = `scaleX(${(1 - 0.45 * ramp(at, 0.2, 0.9)).toFixed(3)})`
  }
  // The sign that the page goes on has done its work with the first turn of the wheel.
  if (down) down.style.opacity = (1 - ramp(y / height, 0.04, 0.26)).toFixed(3)
  again?.classList.toggle('on', y > height * 0.55)
  root.classList.toggle('away', y > height * 0.55)
  // At the foot of the page the room goes up with the page, and the ground under it comes into the window.
  const lifted = Math.max(0, Math.round(y + height - roomEnd))
  if (air && lifted !== lift) { lift = lifted; air.style.transform = lifted ? `translate3d(0, ${-lifted}px, 0)` : '' }
  ground.paint(y)
  if (y > 4) stage?.start()
}

if (air) {
  stage = makeLiving(air, makeStills(air), calm, ask.get('sky'))
  stage.ondraw = hang
}
measure()
addEventListener('scroll', () => { if (!asked) { asked = true; requestAnimationFrame(paint) } }, { passive: true })
addEventListener('resize', measure)
addEventListener('load', measure)
void document.fonts?.ready.then(measure)
calm.addEventListener?.('change', measure)
// What takes the keyboard is brought into the window. A browser does that by itself, but not every one does it for what stands in a part that is held still.
addEventListener('focusin', event => {
  const el = event.target as HTMLElement | null, box = el?.getBoundingClientRect()
  if (el && box && (box.bottom < 0 || box.top > height)) el.scrollIntoView({ block: 'center', behavior: 'auto' })
})
root.classList.add('ready')

// The sky is fetched when the page has nothing else to do, and never before the box for the code works.
const idle = (): void => { stage?.start() }
// A browser that cannot say when it is idle is given a few quiet seconds first.
addEventListener('load', () => { if ('requestIdleCallback' in window) requestIdleCallback(idle, { timeout: 2500 }); else setTimeout(idle, 4000) })
// For the tools that film the page and take its stills.
;(window as unknown as { flight: unknown }).flight = { stage, state: () => now }
