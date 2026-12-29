import { loadAir } from './air.js'
import { facing, lens } from './card.js'
import { makeBall } from './example.js'
import { SHOTS, towards } from './shots.js'
import { makeSky } from './sky.js'
import { weather } from './weather/index.js'

const ask = new URLSearchParams(location.search), canvas = document.querySelector('canvas')
const shot = SHOTS[ask.get('shot') ?? 'ground-noon'], night = shot.night ?? 0
const width = Number(ask.get('w') ?? innerWidth * (ask.has('play') ? devicePixelRatio : 1)), height = Number(ask.get('h') ?? innerHeight * (ask.has('play') ? devicePixelRatio : 1))
canvas.width = width; canvas.height = height
const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' })
if (ask.has('sky')) shot.weather = weather(ask.get('sky'), JSON.parse(ask.get('with') ?? '{}'))
if (ask.has('sun')) shot.sun = towards(...ask.get('sun').split(',').map(Number))
if (ask.has('high')) { const { camera } = shot, high = Number(ask.get('high')); shot.camera = t => ({ ...camera(t), position: [0, high, 0] }) }

// What one frame is, in the terms that every part of the sky understands.
function frameAt(t) {
  let { position, azimuth, pitch, fov } = shot.camera(t), piece
  if (ask.has('fov')) { fov = Number(ask.get('fov')); azimuth += Number(ask.get('turn') ?? 0); pitch = Number(ask.get('pitch') ?? pitch) }
  let wide = width / height
  // A piece of the whole picture at its full size, for a close look on a machine without a graphics card.
  if (ask.has('crop')) { const [x, y] = ask.get('crop').split(',').map(Number); wide = 16 / 9; piece = [x / 1920, y / 1080, width / 1920, height / 1080] }
  const forward = towards(azimuth, pitch)
  return { gl, time: t, view: facing(forward), projection: lens(fov, wide, 1, 4e5, piece), camera: { position, forward, up: [0, 1, 0], fov, near: 1, far: 4e5, exposure: Number(ask.get('light') ?? shot.exposure ?? 5) }, size: [width, height], night }
}

// With ?took and ?passes the page says what its start and each of its passes cost, waiting for the card every time.
const one = new Uint8Array(4), few = new Float32Array(4), wait = () => { if (gl.getParameter(gl.FRAMEBUFFER_BINDING)) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, few); else gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one) }
const film = { canvas, took: {}, cost: {} }
let sky, ball, last = -9, since = 0, frames = 0
film.ready = (async () => {
  const start = performance.now(); let at = start
  const pause = () => new Promise(next => setTimeout(next))
  sky = await makeSky(gl, { pause, weather: shot.weather, sun: night ? shot.moon : shot.sun, quality: ask.get('quality') ?? 'best', air: ask.has('files') ? await loadAir(gl, 'node_modules/@takram/three-atmosphere/assets') : null, lap: ask.has('took') ? name => { wait(); film.took[name] = Math.round(performance.now() - at); at = performance.now() } : undefined })
  shot.prepare?.(sky.depth)
  sky.size(width, height)
  if (ask.has('ball')) ball = makeBall(sky, ask.get('ball').split(',').map(Number))
  if (ask.has('took')) console.warn(`took ${JSON.stringify(film.took)}, all ${Math.round(performance.now() - start)} ms`)
})()
const done = !ask.has('passes') ? undefined : name => {
  wait()
  const now = performance.now();
  (film.cost[name] ??= []).push(now - since); since = now
  if (name === 'film' && ++frames === 100) console.warn('passes ' + JSON.stringify(Object.fromEntries(Object.entries(film.cost).map(([k, v]) => [k, Math.round(v.sort((a, b) => a - b)[v.length >> 1] * 10) / 10]))))
}
film.draw = t => {
  t *= shot.haste ?? 1
  // As a visitor scrolls: backwards with ?back=6, or up to a place and no further with ?stop=2.9.
  if (ask.has('back')) t = Number(ask.get('back')) - t
  if (ask.has('stop')) t = Math.min(t, Number(ask.get('stop')))
  // After a jump, enough frames before it that the picture is complete.
  if (Math.abs(t - last) > 0.2 * (shot.haste ?? 1)) { sky.forget(); for (let i = Number(ask.get('warm') ?? 24); i > 0; i--) sky.draw(frameAt(t - i / 30)) }
  if (done) { wait(); since = performance.now(); done('nothing') }
  // With ?day=8 the sun rises by 8 degrees in a second, to see that the light follows without a jump.
  if (ask.has('day')) sky.turnTo(towards(100 + 4 * t, 20 + Number(ask.get('day')) * t))
  // With ?each=8 one call draws eight frames, so that the time spent waiting for the card counts for little.
  for (let i = Number(ask.get('each') ?? 1) - 1; i >= 0; i--) sky.draw(frameAt(t - i / 240), { done, whole: !!shot.haste, then: ball && (light => ball.draw(gl, light, 0, null, 'over')) })
  last = t
}
window.film = film

if (ask.has('play')) film.ready.then(() => { const start = performance.now(), length = Number(ask.get('play')) || 4, go = now => { film.draw(((now - start) / 1000) % length); requestAnimationFrame(go) }; requestAnimationFrame(go) })
