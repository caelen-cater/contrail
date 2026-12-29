import { SCENE } from 'virtual:shared'
import type { App } from '../app.ts'
import { holdsThePicture, sceneOf, type State } from '../state.ts'
import { reducedMotion } from './dom.ts'
import { canPaint, followSky, wordsPane } from '../../../../site/src/wear.ts'

interface World { now: Date; hour: number | null; place: null; weather: object | null; lite: boolean; freeze: number | null; motion: string | null; quality: string | null }
interface Scene {
  set(world: World): void
  start(): void
  stop(): void
  resize(): void
  look(): { corners?: { left?: { mean: number }; right?: { mean: number } } }
  frost(panes: { x: number; y: number; width: number; height: number; radius: number; opacity: number }[]): boolean
}

/** How bright the scene says its foot is where dark ink begins to read better on it than light ink. Measured on pictures of both. */
const FOOT_TURNS = 0.37
/** How often the scene is told the time, as the display tells it. */
const FOLLOW = 20_000
/** The live sky waits until the page has been at rest for this long. Nothing that a person is waiting for waits for it. */
const AT_REST = 1200
const HAD_SKY = 'contrail.sky'
/**
 * The weather over this page: some small clouds near the horizon and next to nothing over them, because words stand there.
 * Nobody is asked for it. The still skies have the same (site/tools/skies.mjs).
 */
const WEATHER = { code: 1, cloud: 20, temp: 16, unit: 'C', wind: { speed: 14, from: 240 }, sky: { low: 16, mid: 0, high: 5 } }

const root = document.documentElement

/** Which of the still skies this window shows: the hour that the first script chose, and the window's shape. */
const still = (): string => `${root.dataset['sky'] ?? 'gold'}-${matchMedia('(orientation: portrait)').matches ? 'tall' : 'wide'}`

/**
 * The colours of the sky are in the stylesheet. Its picture is named here, once the part that reaches the display
 * is in, so that it never queues in front of it. A browser that has had the picture before has it at hand and
 * shows it from the first moment: `showStillIfAtHand` is for that, before anything else is drawn.
 */
export function showStillIfAtHand(): void {
  try {
    if (localStorage.getItem(HAD_SKY)?.split(' ').includes(still())) root.classList.add('has-sky')
  } catch { /* no memory: it comes with the rest */ }
}

export function showStill(): void {
  root.classList.add('has-sky')
  try {
    const had = new Set(localStorage.getItem(HAD_SKY)?.split(' ') ?? [])
    localStorage.setItem(HAD_SKY, [...had.add(still())].join(' '))
  } catch { /* shown all the same */ }
}

/** Whether the computer has other things to do than paint a sky: something is being picked, sent or shared. */
const busy = (state: State): boolean =>
  holdsThePicture(state) || state.wish !== null || ['choosing', 'sending', 'mirror'].includes(sceneOf(state))

/**
 * The live sky of the display's home screen, over the still one. It is fetched when the page has come to rest at
 * something a person looks at for a while, it draws only while it is seen, and it stands still for as long as this
 * browser is sharing a screen or a camera: a cast must not lose a frame to a sky.
 */
export function startSky(host: HTMLElement, app: App): void {
  let scene: Scene | null = null
  let on = false

  /** The scene says how bright its foot is, and what stands there takes its ink from that, once the live sky is what is seen. */
  function look(): void {
    if (!on || !scene) return
    const { left, right } = scene.look().corners ?? {}
    if (left && right) root.dataset['foot'] = (left.mean + right.mean) / 2 > FOOT_TURNS ? 'dark' : 'light'
  }

  // The hours go by on a page that stays open, with the live sky or without it. Not during a cast: that is not looked at here.
  followSky(look, () => !holdsThePicture(app.store.value))

  const query = new URLSearchParams(location.search)
  const browser = navigator as Navigator & { connection?: { saveData?: boolean }; deviceMemory?: number }
  const forced = query.get('live') === '1'
  if (query.get('live') === '0' || reducedMotion()) return
  if (!forced && (browser.connection?.saveData || (browser.deviceMemory ?? 8) <= 2 || (navigator.hardwareConcurrency ?? 8) <= 2)) return

  // For pictures of the page: an hour of the scene's model day, and its own clock held still.
  const hour = query.has('hour') ? Number(query.get('hour')) : null
  const freeze = query.has('t') ? Number(query.get('t')) : null
  const world = (): World => ({ now: new Date(), hour, place: null, weather: WEATHER, lite: false, freeze, motion: forced ? 'full' : null, quality: forced ? 'least' : null })

  let asked = false
  let running = false
  let clock: ReturnType<typeof setInterval> | undefined
  let rest: ReturnType<typeof setTimeout> | undefined

  const wanted = (): boolean => !document.hidden && !busy(app.store.value)

  /** The low sun keeps out of the way of the code, as it keeps out of the way of the display's own words. */
  function clear(): void {
    // Where the card has taken the code's place, the sun stays where it was held.
    const box = document.querySelector('.code')?.getBoundingClientRect()
    if (box?.width) scene?.frost([wordsPane(box)])
  }

  function run(): void {
    if (!scene) return
    const should = wanted()
    if (should === running) return
    running = should
    clearInterval(clock)
    if (!should) return scene.stop()
    scene.set(world())
    scene.start()
    clock = setInterval(() => {
      scene?.set(world())
      clear()
    }, FOLLOW)
  }

  async function begin(): Promise<void> {
    // Asked only now: making a canvas to ask with is work too.
    if (asked || !wanted() || !atRest()) return
    asked = true
    if (!canPaint(forced)) return
    try {
      const made = (await import(/* @vite-ignore */ SCENE)) as { default: (host: HTMLElement, options: object) => Scene }
      // The still that is there already is its first picture. It says when the living sky has taken over from that, or
      // has gone again, as it does with a graphics card that was lost.
      scene = made.default(host, { stills: false, onLook: look, onShown: (now: boolean) => {
        host.classList.toggle('on', now)
        on = now
        look()
      } })
    } catch {
      return
    }
    scene.set(world())
    scene.resize()
    clear()
    run()
    addEventListener('resize', () => {
      scene?.resize()
      clear()
    })
  }

  /** At rest: the client is in, and the page shows something that a person looks at for a while with nothing on its way. */
  function atRest(): boolean {
    const state = app.store.value
    const scene = sceneOf(state)
    if (state.myId === null || state.checkingCode) return false
    return scene === 'code' || (scene === 'ready' && state.found)
  }

  function settle(): void {
    clearTimeout(rest)
    run()
    if (asked || !atRest() || !wanted()) return
    rest = setTimeout(() => (window.requestIdleCallback ?? setTimeout)(() => void begin()), AT_REST)
  }

  app.store.watch(settle)
  document.addEventListener('visibilitychange', settle)
  document.addEventListener('keydown', settle)
}
