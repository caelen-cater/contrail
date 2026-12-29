// The living sky behind the page: the engine of sky/ on a canvas that fills the window, with the camera where the
// scroll puts it (way.js). It is fetched and started only when the page asks and nobody types or scrolls, and it
// shows nothing until everything is made and every station of the flight has been drawn once where nobody sees it.
// Then it takes over from the stills while the page rests, never in the middle of a scroll. Until then, wherever it
// cannot run or is too slow, and whenever the browser takes the graphics card away, the stills stand. While nobody
// scrolls it goes on drawing, more slowly, so that wind, water and traffic live.
import { alone, indexOf, ramp, stations, type State } from './flight.ts'
import type { Stage } from './stage.ts'
import { IN, type Stills } from './stills.ts'
import { displayCorners, momentOf, viewAt, type Lib } from './way.js'

interface Sky {
  readonly quality: string
  readonly cost: number
  readonly whole: Promise<unknown>
  readonly places: unknown
  size(width: number, height: number): void
  draw(moment: unknown): void
  where(point: number[]): { x: number; y: number; ahead: boolean } | null
  screen(source: TexImageSource): void
  onagain(listener: () => void): void
  stop(): void
}
type Module = Lib & { makeSky(canvas: HTMLCanvasElement, options: Record<string, unknown>): Promise<Sky> }

export interface Living extends Stage {
  /** Fetch the sky and begin. Asked once the page is idle, or at the first scroll. */
  start(): void
  /** The picture is hidden behind solid ground, or seen again. */
  cover(hidden: boolean): void
  /** Told after every picture, when `display` knows where the display in that picture is. */
  ondraw: (() => void) | null
  /** Draws the picture of this state at once and waits for the card: for the tools that film the page. */
  shoot(state: State, clock: number): void
  readonly live: boolean
  /** How far it is: waiting, fetching, starting, living, or why it is not there. */
  readonly said: string
  /** The step the sky runs at, and the milliseconds of the card that a frame costs there, as far as it says. */
  /** How many pictures it has drawn. */
  readonly frames: number
  readonly pace: { step: string; cost: number; size: [number, number] } | null
}

/** How many pixels the picture may have: the engine draws its dear parts smaller still, by its own step. */
const MOST = { desk: 1.7e6, hand: 1.2e6 }
/** Milliseconds between two pictures while the page moves, while nothing moves, and after half a minute in which nobody has moved the page. */
const MOVING = 1000 / 31, AT_REST = 1000 / 24, ASLEEP = 1000 / 15
/**
 * Milliseconds of the card that a frame may cost. Above it the engine takes a plainer step, and on the plainest the
 * stills come back. The sky is far away and moves slowly, so it is drawn in every second frame of a moving page, and
 * each of its pictures may take most of one frame of the screen, but not more: measured on a hosted Mac, 13 held the
 * sky to a small picture that was soft behind sharp words, and 20 let the whole page fall to thirty frames a second.
 */
const BUDGET = 15
/** Pictures a second that are drawn unseen before it takes over, and how many of the place where the page rests it wants first: the engine is sharp after ten. */
const UNSEEN = 1000 / 14, CALM = 12
/** Milliseconds for which a key or a turn of the wheel keeps the start waiting, and for which the card may be gone before the stills stay for good. */
const KEYS = 5000, WHEEL = 450, GONE = 15_000

export function makeLiving(air: HTMLElement, stills: Stills, calm: MediaQueryList, force: string | null): Living {
  const root = document.documentElement
  let sky: Sky | null = null, lib: Module | null = null, canvas: HTMLCanvasElement | null = null
  let asked = false, live = false, covered = false, said = 'waiting'
  let state: State | null = null, drawn = '', clock = 0, last = 0, frame = 0, slow = 0
  let width = innerWidth, height = innerHeight
  let before: number[] | null = null
  let shown = 0, touched = 0, count = 0
  let ready = false, warm: State[] = [], held = '', since = 0, calmly = 0, keyed = -1e9, wheeled = -1e9, away = 0
  let hook: (() => void) | null = null

  const saving = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true
  const wanted = (): boolean => !!air.dataset.sky && force !== 'off' && !calm.matches && !saving

  // Whoever types a code or moves the page does not pay for the sky: it begins, and takes over, in the quiet between.
  addEventListener('keydown', () => { keyed = performance.now() }, { passive: true, capture: true })
  let focused = performance.now()
  addEventListener('focusin', () => { focused = performance.now() })
  addEventListener('scroll', () => { wheeled = performance.now() }, { passive: true })
  const typing = (within = KEYS): boolean => performance.now() - keyed < within || [...document.querySelectorAll<HTMLInputElement>('.code-box input')].some(input => input.value !== '')
  const moved = (within = WHEEL): boolean => performance.now() - wheeled < within
  /** Between two slices of the start: not while a key or the wheel was just used, and not for longer than a few seconds. */
  const pause = (): Promise<void> => new Promise(done => {
    const from = performance.now()
    const look = (): void => { if ((typing(1200) || moved(200)) && performance.now() - from < 4000) setTimeout(look, 120); else setTimeout(done) }
    look()
  })

  /** Whether this computer has a graphics card for it. Asked before anything is fetched, on a canvas that is thrown away. */
  function able(): boolean {
    const gl = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: false })
    if (!gl) { said = 'webgl'; return false }
    const names = gl.getExtension('WEBGL_debug_renderer_info'), card = String(gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    if (!force && /swiftshader|llvmpipe|softpipe|lavapipe|basic render|software/i.test(card)) { said = 'software'; return false }
    return true
  }

  function fit(): void {
    if (!canvas) return
    const hand = matchMedia('(pointer: coarse)').matches, most = hand ? MOST.hand : MOST.desk
    const scale = Math.min(devicePixelRatio || 1, Math.sqrt(most / Math.max(1, width * height)))
    const w = Math.round(width * scale), h = Math.round(height * scale)
    if (sky) sky.size(w, h); else { canvas.width = w; canvas.height = h }
  }

  const momentAt = (at: State, seconds: number, places: unknown = sky!.places): Record<string, unknown> => momentOf(viewAt(stations, at), lib!, places, { clock: seconds, aspect: width / height })

  function giveUp(why: string): void {
    said = why
    live = ready = false
    clearTimeout(away)
    cancelAnimationFrame(frame)
    sky?.stop()
    sky = null
    canvas?.remove()
    root.classList.remove('living')
    stills.rest(false)
    if (state) stills.paint(state)
  }

  function draw(now: number): void {
    frame = requestAnimationFrame(draw)
    if (!sky || !state || document.hidden) { last = 0; return }
    const key = `${state.from} ${state.to} ${state.mix.toFixed(5)} ${state.through(state.from).toFixed(5)} ${state.tall}`
    if (!live) return void (ready && rehearse(now, key))
    if (covered || (shown <= 0 && drawn)) { last = 0; return }
    const moving = key !== drawn
    if (moving) touched = now
    if (now - last < (moving ? MOVING : now - touched > 30_000 ? ASLEEP : AT_REST) - 2) return
    const passed = last ? Math.min(0.1, (now - last) / 1000) : 0
    clock += passed
    last = now
    drawn = key
    const moment = momentAt(state, clock), camera = moment.camera as { position: number[]; moves?: number[] }
    // What rushes past the lens, from where the camera was a frame ago.
    if (moving && before && passed > 0) camera.moves = camera.position.map((v, i) => Math.max(-600, Math.min(600, (v - before![i]!) / passed)))
    before = camera.position
    sky.draw(moment)
    count++
    hook?.()
    // The plainest step and still too dear: this computer is better off with the stills.
    if (force === null && sky.quality === 'least' && sky.cost > BUDGET * 1.6) { if (moving && ++slow > 240) giveUp('slow') } else slow = Math.max(0, slow - 1)
  }

  /**
   * Before it is seen: every station is drawn once, so that the card has made what each of them needs, and then the
   * place where the page rests until that picture is sharp. Only while the page rests, so that no scroll pays for it.
   */
  function rehearse(now: number, key: string): void {
    if (key !== held) { held = key; since = now; calmly = 0 }
    if (now - since < WHEEL || moved() || typing(1500) || now - last < UNSEEN) return
    last = now
    const next = warm.shift()
    if (next) { calmly = 0; sky!.draw(momentAt({ ...next, tall: state!.tall }, 0)); return }
    sky!.draw(momentAt(state!, clock))
    if (++calmly >= CALM) arrive()
  }

  function arrive(): void {
    live = true
    said = 'living'
    drawn = ''
    last = 0
    root.classList.add('living')
    if (state) paint(state)
    // It comes in softly, over the still of the same place, and follows the page at once from then on.
    setTimeout(() => { if (!live) return; canvas?.classList.add('flying'); stills.rest(true); if (state) stills.paint(state) }, 950)
  }

  /** The browser has taken the graphics card away. The stills are the page until the sky has made everything again. */
  function gone(): void {
    if (!sky || said === 'lost') return
    live = ready = false
    said = 'lost'
    root.classList.remove('living')
    if (canvas) { canvas.classList.remove('flying'); canvas.style.opacity = '0' }
    stills.rest(false)
    if (state) stills.paint(state)
    hook?.()
    clearTimeout(away)
    away = window.setTimeout(() => giveUp('lost'), GONE)
  }
  function back(): void {
    if (said !== 'lost' || !sky) return
    clearTimeout(away)
    said = 'starting'
    held = ''
    warm = []
    ready = true
  }

  function paint(next: State): void {
    state = next
    stills.paint(next)
    // The first screen is the stylesheet's own edge of the world. It goes out into the dark, and the sky comes out of that dark.
    shown = next.from > 0 ? 1 : next.to > 0 ? ramp(next.mix, IN[0], IN[1]) : 0
    if (canvas && live) { const value = shown.toFixed(3); if (canvas.style.opacity !== value) canvas.style.opacity = value }
  }

  async function begin(): Promise<void> {
    said = 'fetching'
    lib = await import(air.dataset.sky!) as Module
    canvas = document.createElement('canvas')
    canvas.className = 'air-sky'
    air.querySelector('.air-stills')?.after(canvas)
    said = 'starting'
    fit()
    const first = (one: { places: unknown }): Record<string, unknown> => momentAt(state!, 0, one.places)
    canvas.addEventListener('webglcontextlost', gone)
    // The card is back. Making everything anew takes a slow computer a while, and that is not held against it.
    canvas.addEventListener('webglcontextrestored', () => { if (said === 'lost') { clearTimeout(away); away = window.setTimeout(() => giveUp('lost'), GONE * 12) } })
    sky = await lib.makeSky(canvas, { quality: force && force !== 'off' ? force : 'auto', budget: BUDGET, first, pause })
    fit()
    // Aircraft, weather and the land are made after the first picture, and the card stalls while it makes them: nothing is shown before.
    await sky.whole
    if (!wanted()) return giveUp('unwanted')
    sky.onagain(back)
    // The display in the house shows a home screen from the first moment it can be seen.
    const face = document.querySelector<HTMLImageElement>('.home-wall img.home-sky')
    if (face) {
      // As small as the display's own picture in the sky is.
      const give = (): void => { if (!sky) return; const small = document.createElement('canvas'); small.width = 256; small.height = 144; small.getContext('2d')?.drawImage(face, 0, 0, 256, 144); sky?.screen(small) }
      if (face.dataset.src) { face.src = face.dataset.src; delete face.dataset.src }
      if (face.complete && face.naturalWidth) give(); else face.addEventListener('load', give, { once: true })
    }
    // The stations from the foot of the flight upwards, and the middle of the change of weather over the coast.
    const cloud = indexOf('cloud')
    warm = [...stations.map((_, index) => alone(index, false)).slice(1).reverse(), { from: cloud, to: cloud + 1, mix: 0.5, through: () => 0.5, tall: false }]
    ready = true
    frame = requestAnimationFrame(draw)
  }

  calm.addEventListener?.('change', () => { if (live && calm.matches) giveUp('calm') })

  return {
    get live() { return live },
    get said() { return said },
    get frames() { return count },
    get pace() { return sky && canvas ? { step: sky.quality, cost: sky.cost, size: [canvas.width, canvas.height] as [number, number] } : null },
    get ondraw() { return hook },
    set ondraw(listener) { hook = listener },
    start() {
      if (asked || !wanted() || !state) return
      asked = true
      const quiet = (): void => {
        // Whoever has come to type a code begins within a few seconds: so long the box is left alone with them.
        const about = document.activeElement?.matches('.code-box input') === true && performance.now() - focused < KEYS
        if (typing() || moved() || about) return void setTimeout(quiet, 300)
        if (!wanted() || !able()) return
        begin().catch((error: Error & { why?: string }) => giveUp(error.why ?? 'failed'))
      }
      quiet()
    },
    cover(hidden) { covered = hidden },
    paint,
    display(at) {
      if (!live || !sky || !lib) return stills.display(at)
      const corners = displayCorners(sky.places).map(corner => sky!.where(corner))
      const [a, , c] = corners
      if (!a || !c || !a.ahead || !c.ahead) return null
      return [a.x * width, a.y * height, (c.x - a.x) * width, (c.y - a.y) * height]
    },
    size(w, h) { width = w; height = h; stills.size(w, h); fit(); drawn = '' },
    shoot(at, seconds) {
      if (!sky) return
      state = at
      drawn = ''
      clock = seconds
      last = 0
      sky.draw(momentAt(at, seconds))
      hook?.()
    },
  }
}
