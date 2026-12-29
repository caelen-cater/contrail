// The living sky behind the screens of the Android apps: the scene of the receiver for Linux (scene/) on the engine in
// sky/src (engine/), without its finished pictures, which the app shows itself. The app and this page talk over one
// message port, in JSON, and there is nothing else in the app that this page can reach.
//
// The app says  { do: 'begin', world, panes, forced }, { do: 'world', world }, { do: 'panes', panes }, { do: 'run', on }
// The page says { what: 'here', card, look }, { what: 'shown' }, { what: 'look', look }, { what: 'note', … }, { what: 'gone', why }
import scene from './scene/scene.js'
import { sample } from './sample.js'

/** The names that drawing with the processor goes by, those of an emulator included. */
const SOFTWARE = /llvmpipe|softpipe|lavapipe|swiftshader|swrast|software|basic render/i
/** So many milliseconds for a frame of the step `low`, by what the first look says, are not worth the shaders: 16 are what the sky may take, and the first look can be wrong by a factor of two. */
const HOPELESS = 48

/** The canvas has no more pixels than a television. The engine draws fewer than that on a telephone at any step, and would only enlarge its picture further. */
const MOST = 1920 * 1080
const { get: ratio } = Object.getOwnPropertyDescriptor(globalThis, 'devicePixelRatio')
Object.defineProperty(globalThis, 'devicePixelRatio', { get: () => Math.min(ratio.call(globalThis), Math.sqrt(MOST / Math.max(1, innerWidth * innerHeight))) })

const host = document.getElementById('sky')
let port = null, sky = null, running = false, told = '', over = false

const say = more => port.postMessage(JSON.stringify(more))
const gone = (why, more = {}) => { if (over) return; over = true; say({ what: 'gone', why, ...more }) }
addEventListener('error', event => port && gone('failed', { detail: `${event.message} ${event.filename ?? ''}:${event.lineno ?? ''}` }))
addEventListener('unhandledrejection', event => port && gone('failed', { detail: String(event.reason?.stack ?? event.reason).slice(0, 600) }))

/** What stands in the way of a living sky on this device, or nothing: { card, why } */
async function look() {
  const gl = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: true })
  if (!gl) return { card: 'none', why: 'webgl' }
  const names = gl.getExtension('WEBGL_debug_renderer_info'), card = String(gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
  const able = gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'), soft = SOFTWARE.test(card)
  const cost = able && !soft ? await sample(gl) : 0
  gl.getExtension('WEBGL_lose_context')?.loseContext()
  return { card, cost: Math.round(cost), why: !able ? 'halffloat' : soft ? 'software' : cost > HOPELESS ? 'slow' : null }
}

const colour = css => css.match(/[\d.]+/g).map(v => Number(v) / 255)
/** What the picture is like behind the words, as numbers. */
function tell() {
  if (!sky || over) return
  const { light, ground, top, corners } = sky.look(), next = JSON.stringify({ what: 'look', look: { light, ground: colour(ground), top: colour(top), corners } })
  if (next !== told) { told = next; port.postMessage(next) }
}
const pixels = panes => panes.map(({ x, y, width, height, radius, opacity }) => {
  const k = innerWidth / screenWidth
  return { x: x * k, y: y * k, width: width * k, height: height * k, radius: radius * k, opacity }
})
/** How many pixels wide the app counts this page. */
let screenWidth = innerWidth

/** The scene writes down how it is doing on its element. */
function watch(box) {
  let last = ''
  new MutationObserver(() => {
    const { mode, ended, made, quality, cost, answer, pace, first } = box.dataset, now = JSON.stringify([mode, ended, made, quality, cost, pace])
    if (now === last || over) return
    last = now
    say({ what: 'note', mode, made, step: quality, cost: Number(cost ?? 0), answer: Number(answer ?? 0), pace: Number(pace ?? 0), first: Number(first ?? 0) })
    if (ended) gone(ended)
  }).observe(box, { attributes: true })
}

async function begin({ world, panes, forced }) {
  const found = forced ? { card: 'whatever there is', cost: 0, why: null } : await look()
  say({ what: 'here', card: found.card, cost: found.cost })
  if (found.why) return gone(found.why)
  // The scene asks for its size once, and a page may begin before it has one
  while (!host.clientWidth) await new Promise(rest => setTimeout(rest, 50))
  sky = scene(host, { stills: false, engine: () => import('./engine/index.js'), onLook: tell, onShown: on => { if (on) { say({ what: 'shown' }); tell() } } })
  watch(host.firstElementChild)
  sky.set(world); sky.frost(pixels(panes))
  if (running) sky.start()
}

function hear(said) {
  if (over) return
  if (said.width) screenWidth = said.width
  if (said.do === 'begin') return begin(said)
  if (said.do === 'run') { running = said.on; if (sky) running ? sky.start() : sky.stop() }
  if (!sky) return
  if (said.do === 'world') sky.set(said.world)
  if (said.do === 'panes') sky.frost(pixels(said.panes))
}

addEventListener('resize', () => sky?.resize())
addEventListener('message', ({ ports }) => {
  if (port || !ports[0]) return
  port = ports[0]
  port.onmessage = ({ data }) => hear(JSON.parse(data))
})
