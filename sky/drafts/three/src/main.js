import { HalfFloatType, LinearFilter, Matrix4, PerspectiveCamera, Vector2, Vector3, WebGLRenderer, WebGLRenderTarget } from 'three'
import { loadAir, makeAir } from './air.js'
import { makeTarget } from './clouds.js'
import { makeEngine } from './engine.js'
import { makeCirrus, makeFilm, makeGlare, makePicture, makeVeil } from './picture.js'
import { SHOTS, towards } from './shots.js'
import { makeStock } from './stock.js'

const ask = new URLSearchParams(location.search)
const canvas = document.querySelector('canvas')
const shot = SHOTS[ask.get('shot') ?? 'ground-noon']
const shown = [Number(ask.get('w') ?? innerWidth), Number(ask.get('h') ?? innerHeight)]
let [width, height] = shown // the inner size, smaller on weak cards

const renderer = new WebGLRenderer({ canvas, antialias: false, depth: false, alpha: false, powerPreference: 'high-performance' })
renderer.autoClear = false
renderer.setSize(...shown, false)
const camera = new PerspectiveCamera(55, shown[0] / shown[1], 1, 4e5)

function look(t) {
  let { position, azimuth, pitch, fov } = shot.camera(t)
  if (ask.has('fov')) { fov = Number(ask.get('fov')); azimuth += Number(ask.get('turn') ?? 0); pitch = Number(ask.get('pitch') ?? pitch) }
  camera.fov = fov
  camera.position.set(...position)
  camera.up.set(0, 1, 0)
  const [x, y, z] = towards(azimuth, pitch)
  camera.lookAt(position[0] + x, position[1] + y, position[2] + z)
  // A piece of the whole picture, for a close look on a machine without a graphics card.
  if (ask.has('crop')) { const [x, y] = ask.get('crop').split(',').map(Number); camera.aspect = 16 / 9; camera.setViewOffset(1920, 1080, x, y, ...shown) }
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld()
}

const exposure = Number(ask.get('light') ?? shot.exposure ?? 5)
const film = { canvas, took: {} }
let clouds, veil, veils, picture, develop, glare, last = -9, light
film.ready = (async () => {
  const gl = renderer.getContext(), pixel = new Uint8Array(4)
  let at = performance.now()
  const lap = name => { if (ask.has('took')) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel); film.took[name] = Math.round(performance.now() - at); at = performance.now() }
  const tables = await (ask.has('files') ? loadAir : makeAir)(renderer)
  lap('air')
  look(0)
  const stock = ask.get('engine') === 'stock'
  clouds = stock ? makeStock({ renderer, camera, tables, shot, preset: ask.get('preset') ?? 'high' })
    : makeEngine({ renderer, camera, tables, shot, quality: ask.get('quality') ?? 'best', seed: ask.has('seed') ? Number(ask.get('seed')) : undefined, lap })
  ;[width, height] = shown.map(v => Math.round(v * (clouds.inner ?? 1)))
  clouds.size(width, height)
  if (ask.has('clear')) clouds.uniforms.thick.value = 0
  light = new WebGLRenderTarget(width, height, { type: HalfFloatType, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter })
  const own = {
    sunTowards: { value: new Vector3(...(shot.night ? shot.moon : shot.sun)) }, fromClip: { value: camera.projectionMatrixInverse }, fromView: { value: new Matrix4() },
    eye: { value: new Vector3() }, full: { value: new Vector2(width, height) }, drift: clouds.uniforms?.drift ?? { value: new Vector2() },
    ...clouds.uniforms && Object.fromEntries(['shell', 'billows', 'lamp', 'box', 'thick'].map(name => [name, clouds.uniforms[name]])),
  }
  veil = makeVeil(tables, own)
  veils = makeTarget(Math.ceil(width / 6), Math.ceil(height / 6), 4)
  picture = makePicture(tables, !stock, own)
  Object.assign(picture.uniforms, { night: { value: shot.night ?? 0 }, icy: { value: shot.icy ?? 0 } })
  picture.uniforms.cirrus.value = makeCirrus(renderer)
  ;['veilSky', 'veilAir', 'veilLeft', 'veilMirror'].forEach((name, i) => { picture.uniforms[name].value = veils.textures[i] })
  glare = makeGlare(); glare.size(width, height)
  develop = makeFilm()
  develop.uniforms.larger.value = shown[0] / width; develop.uniforms.inner.value = [width, height]
  develop.uniforms.night.value = shot.night ?? 0
  lap('picture')
  if (ask.has('took')) console.warn(JSON.stringify(film.took))
})()

// What each pass costs: waits for the card after every one of them.
const cost = {}, one = new Uint8Array(4)
let since = 0, frames = 0
function pass(name) {
  if (!ask.has('passes')) return
  const gl = renderer.getContext()
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one)
  const now = performance.now()
  if (name) (cost[name] ??= []).push(now - since)
  since = performance.now()
  if (name === 'film' && ++frames === 100) console.warn('passes ' + JSON.stringify(Object.fromEntries(Object.entries(cost).map(([k, v]) => [k, Math.round(v.sort((a, b) => a - b)[v.length >> 1] * 10) / 10]))))
}
function frame(t) {
  pass()
  look(t)
  const p = picture.uniforms
  const [cloudsLight, cloudsWhere] = [clouds.draw(t, pass)].flat()
  p.cloudsLight.value = cloudsLight; p.cloudsWhere.value = cloudsWhere ?? null
  p.fromView.value.extractRotation(camera.matrixWorld)
  p.eye.value.set(0, camera.position.y, 0)
  p.place.value = [camera.position.x, camera.position.z]
  p.high.value = [9500, 22 * t]
  const within = clouds.within?.(t) ?? 0
  p.within.value = within; p.gone.value = clouds.moved ?? [0, 0, 0]
  veil.draw(renderer, veils); pass('veil')
  picture.draw(renderer, light); pass('picture')
  develop.uniforms.light.value = light.texture
  develop.uniforms.glare.value = glare.draw(renderer, light.texture); pass('glare')
  develop.uniforms.all.value = glare.all; develop.uniforms.within.value = within; develop.uniforms.exposure.value = exposure
  develop.draw(renderer); pass('film')
}
film.draw = t => {
  if (Math.abs(t - last) > 0.2) { clouds.forget?.(); for (let i = Number(ask.get('warm') ?? 24); i > 0; i--) frame(t - i / 30) }
  frame(t)
  last = t
}
window.film = film

if (ask.has('play')) film.ready.then(() => { const start = performance.now(), length = Number(ask.get('play')) || 4; const go = now => { film.draw(((now - start) / 1000) % length); requestAnimationFrame(go) }; requestAnimationFrame(go) })
