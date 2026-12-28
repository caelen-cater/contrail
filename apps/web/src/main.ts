import './styles/main.css'
import { App, type Tools } from './app.ts'
import { ContrailError, type Contrail, type Device } from './contrail/api.ts'
import { captureCamera, captureScreen, captureSupport } from './contrail/capture.ts'
import { within } from './contrail/wait.ts'
import { holdsThePicture } from './state.ts'
import { plainName } from './words.ts'
import { mountPage, STOPS_SHARING } from './ui/view.ts'

/** Slow phones on slow networks still make it. A network that swallows everything does not. */
const LOAD_LIMIT = 45_000

const query = new URLSearchParams(location.search)
/**
 * Which make-believe display to talk to. Builds for people have no mock in them:
 * `vite build --mode mock` makes one that does. While developing without the
 * WebAssembly package, there is nothing else to talk to.
 */
const mock = import.meta.env.DEV || import.meta.env.MODE === 'mock' ? query.get('mock') ?? (__CORE_BUILT__ ? null : 'first') : null

async function load(): Promise<Contrail> {
  if ((import.meta.env.DEV || import.meta.env.MODE === 'mock') && mock !== null) {
    const { createMock } = await import('./contrail/mock.ts')
    return createMock(mock || 'first', Number(query.get('pace') ?? 1))
  }
  try {
    // A file of its own, so that the page is there before WebAssembly is.
    const loading = import('./contrail/client.ts').then(({ createContrail }) => createContrail({
      relay: location.host,
      app: `contrail-web/${__APP_VERSION__}`,
      iceTransportPolicy: query.get('ice') === 'relay' ? 'relay' : 'all',
    }))
    return await within(loading, LOAD_LIMIT, () => new ContrailError('page_broken', { message: 'it takes too long to load' }))
  } catch (thrown) {
    throw thrown instanceof ContrailError ? thrown : new ContrailError('page_broken', { cause: thrown })
  }
}

async function tools(): Promise<Tools> {
  const visit: Tools['visit'] = (path, how) => {
    const url = new URL(path, location.href)
    if (mock !== null) for (const name of ['mock', 'pace']) if (query.has(name)) url.searchParams.set(name, query.get(name)!)
    if (url.href === location.href) return
    history[how === 'push' ? 'pushState' : 'replaceState'](null, '', url)
  }
  if ((import.meta.env.DEV || import.meta.env.MODE === 'mock') && mock !== null) {
    const { mockCapture } = await import('./contrail/mock.ts')
    return { ...mockCapture(mock || 'first', Number(query.get('pace') ?? 1)), visit }
  }
  return { can: captureSupport(), captureScreen, captureCamera, visit }
}

/** Links open one display each and are nobody else's business. */
function keepOutOfSearch(): void {
  if (!location.pathname.startsWith('/c/')) return
  document.head.append(Object.assign(document.createElement('meta'), { name: 'robots', content: 'noindex' }))
}

/** The names that the SDK keeps, read without waiting for the client, so that the list does not pop in. */
function knownDisplays(): Device[] {
  try {
    const kept = [sessionStorage, localStorage].flatMap(store => JSON.parse(store.getItem('contrail.displays') ?? '[]') as { id: string; name: string }[])
    return kept.map(({ id, name }) => ({ id, name: plainName(name), known: true }))
  } catch {
    return []
  }
}

/**
 * The typeface is two thirds of what a first visit loads, and the part that reaches the display must not queue behind it.
 * So the page starts in the system's type, and the stylesheet names ours once that part is in. A browser that has had
 * the files before has them at hand: there the page waits a moment for them and never shows anything else.
 */
const HAD_TYPE = 'contrail.type'
const TYPE_AT_HAND = 150

function ownType(): Promise<FontFace[]> {
  document.documentElement.classList.add('has-type')
  return document.fonts.load(`17px ${getComputedStyle(document.documentElement).getPropertyValue('--font-text')}`)
}

function hadType(): boolean {
  try {
    return localStorage.getItem(HAD_TYPE) !== null
  } catch {
    return false
  }
}

if (hadType()) await Promise.race([ownType(), new Promise(resolve => setTimeout(resolve, TYPE_AT_HAND))]).catch(() => {})

const loadThenType = (): Promise<Contrail> => load().finally(() => {
  ownType().then(faces => {
    if (faces.length) localStorage.setItem(HAD_TYPE, '1')
  }).catch(() => {})
})

const app = mock === null ? new App(loadThenType, await tools(), location.host, knownDisplays()) : new App(loadThenType, await tools(), 'contrail.sh')
keepOutOfSearch()
mountPage(document.getElementById('app')!, app)
app.open(new URL(location.href))

let here = location.href
app.store.watch(() => (here = location.href))
addEventListener('popstate', () => {
  if (holdsThePicture(app.store.value) && !confirm(STOPS_SHARING)) return history.pushState(null, '', here)
  app.open(new URL(location.href))
})
addEventListener('beforeunload', event => {
  if (holdsThePicture(app.store.value)) event.preventDefault()
})
addEventListener('pagehide', event => {
  if (!event.persisted) app.session?.end()
})

// A phone that goes to sleep stops its camera and the file it is playing from.
let awake: WakeLockSentinel | null = null
async function stayAwake(): Promise<void> {
  const wanted = holdsThePicture(app.store.value) && document.visibilityState === 'visible'
  if (wanted && !awake) awake = await navigator.wakeLock?.request('screen').catch(() => null) ?? null
  else if (!wanted && awake) {
    void awake.release()
    awake = null
  }
}
app.store.watch(() => void stayAwake())
document.addEventListener('visibilitychange', () => {
  awake = null
  void stayAwake()
})
