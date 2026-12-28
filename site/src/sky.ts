// The live sky of the display's home screen, behind the first plate. It is fetched once the page can be read and
// used, and it draws only while it can be seen. Where it cannot run, the picture that stood in for it stays.
import type { Day } from './day.ts'

interface World { now: Date; hour: number | null; place: null; weather: null; lite: boolean; freeze: number | null; motion: string | null }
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

/** Whether a graphics card can paint it. `anyhow` also takes one that draws in software, which holds the page up while the scene starts. */
function canPaint(anyhow: boolean): boolean {
  try {
    const canvas = document.createElement('canvas')
    return Boolean(canvas.getContext('webgl', { failIfMajorPerformanceCaveat: !anyhow }))
  } catch { return false }
}

/** How long after the last key the scene waits before it starts. Starting it is work that typing should not wait for. */
const QUIET = 2500

export function startSky(calm: MediaQueryList, day: Day): void {
  const host = document.querySelector<HTMLElement>('.sky-live')
  const address = host?.dataset.scene
  const query = new URLSearchParams(location.search)
  if (!host || !address || query.get('live') === '0') return
  const browser = navigator as Navigator & { connection?: { saveData?: boolean }; deviceMemory?: number }
  // Whoever asked for less data, or has a very small computer, keeps the picture.
  if (browser.connection?.saveData || (browser.deviceMemory ?? 8) <= 1 || !canPaint(query.get('live') === '1')) return

  // For pictures of the page: an hour of the scene's model day, and its own clock held still.
  const hour = query.has('hour') ? Number(query.get('hour')) : null
  const freeze = query.has('t') ? Number(query.get('t')) : null
  const world = (): World => ({ now: new Date(), hour, place: null, weather: null, lite: false, freeze, motion: query.get('motion') ?? (calm.matches ? 'still' : null) })

  const begin = async (): Promise<void> => {
    let scene: Scene
    let on = false
    /** The scene says how bright its foot is, and what stands there takes its ink from that, once the live sky is what is seen. */
    const look = (): void => {
      if (!on) return
      const { left, right } = scene.look().corners ?? {}
      if (left && right) document.documentElement.dataset.foot = (left.mean + right.mean) / 2 > FOOT_TURNS ? 'dark' : 'light'
    }
    try {
      const made = (await import(address)) as { default: (host: HTMLElement, options: object) => Scene }
      scene = made.default(host, { lite: false, onLook: () => look() })
    } catch { return }

    const form = document.querySelector<HTMLElement>('#code')
    let seen = true
    let running = false
    let clock: ReturnType<typeof setInterval> | undefined

    /** The low sun keeps out of the way of the code, as it keeps out of the way of the display's own words. */
    const clear = (): void => {
      const box = form?.getBoundingClientRect()
      if (box?.width) scene.frost([{ x: box.left, y: box.top, width: box.width, height: box.height, radius: 0, opacity: 0 }])
    }
    const tell = (): void => { scene.set(world()) }
    const run = (): void => {
      const should = seen && !document.hidden
      if (should === running) return
      running = should
      clearInterval(clock)
      if (!should) return scene.stop()
      tell()
      scene.start()
      clock = setInterval(tell, FOLLOW)
    }

    scene.set(world())
    scene.resize()
    clear()
    run()
    // The scene shows its canvas from its first whole sky on. That is when it takes over from the picture.
    const canvas = host.querySelector('canvas')
    const shown = (): boolean => {
      if (canvas?.style.opacity !== '1') return false
      host.classList.add('on')
      on = true
      look()
      return true
    }
    if (canvas && !shown()) {
      const watch = new MutationObserver(() => { if (shown()) watch.disconnect() })
      watch.observe(canvas, { attributes: true, attributeFilter: ['style'] })
    }

    day.onFirstSky(now => { seen = now; run() })
    document.addEventListener('visibilitychange', run)
    addEventListener('resize', () => { scene.resize(); clear() })
  }

  // After the first picture, and never while somebody is typing a code: whoever has one is about to leave anyway.
  const input = document.querySelector<HTMLInputElement>('#code-input')
  let lastKey = 0
  input?.addEventListener('keydown', () => { lastKey = performance.now() })
  const quiet = (): void => {
    const wait = lastKey ? QUIET - (performance.now() - lastKey) : 0
    if (input?.value || wait > 0) setTimeout(quiet, Math.max(500, wait))
    else void begin()
  }
  const later = (): void => { setTimeout(quiet, 200) }
  if (document.readyState === 'complete') later()
  else addEventListener('load', later, { once: true })
}
