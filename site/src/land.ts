// The landing page: the code, and one flight from the edge of space down to a lit room, on which the page says
// what Contrail is. The code works before any of this has run; the flight begins when the page is otherwise idle.
import { startCode } from './code-field.ts'
import { indexOf, keysOf, ramp, stateAt, stations, type Key } from './flight.ts'
import { startGround } from './ground.ts'
import { showKnown } from './known.ts'
import type { Stage } from './stage.ts'
import { makeStills } from './stills.ts'

const calm = matchMedia('(prefers-reduced-motion: reduce)')
const root = document.documentElement

startCode(calm)
startCode(calm, '#code-again')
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
let wordsLeft = 0
const ground = startGround(calm)
let stage: Stage | null = null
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
  if (words) { words.style.maxWidth = ''; wordsLeft = words.getBoundingClientRect().left }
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

function paint(): void {
  asked = false
  const y = Math.max(0, scrollY)
  if (keys.length) {
    const state = stateAt(keys, y, width < height * 0.8)
    // With less motion the pictures stand still and one is exchanged for the next.
    if (calm.matches) { state.mix = state.mix < 0.5 ? 0 : 1; state.through = () => 0 }
    stage?.paint(state)
    // In the room the display on the wall is the picture's own: the page lays the display's face exactly over it.
    // The face of that display is fetched when the house comes into view, not while it lies unseen over the first screen.
    if (face?.dataset.src && state.to >= ROOM - 2) { face.src = face.dataset.src; delete face.dataset.src }
    const screen = stations[ROOM]?.screen?.[state.tall ? 'tall' : 'wide']
    if (wall && stage && screen && (state.from === ROOM || (state.to === ROOM && state.mix > 0.8))) {
      const [x, top, wide] = stage.where(ROOM, screen, state)
      root.classList.add('roomy')
      wall.style.transform = `translate3d(${x.toFixed(1)}px, ${top.toFixed(1)}px, 0) scale(${(wide / 320).toFixed(4)})`
      // Beside the display, never under it.
      const room = state.tall ? '' : `${Math.max(200, Math.round((x - wordsLeft - 36) / 8) * 8)}px`
      if (words && words.style.maxWidth !== room) words.style.maxWidth = room
    } else root.classList.remove('roomy')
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
  ground.paint(y)
}

if (air) stage = makeStills(air)
measure()
addEventListener('scroll', () => { if (!asked) { asked = true; requestAnimationFrame(paint) } }, { passive: true })
addEventListener('resize', measure)
addEventListener('load', measure)
void document.fonts?.ready.then(measure)
calm.addEventListener?.('change', measure)
root.classList.add('ready')
