import { HalfFloatType, LinearFilter, Matrix4, PerspectiveCamera, Vector2, Vector3, WebGLRenderer, WebGLRenderTarget } from 'three'
import { loadAir, makeAir } from './air.js'
import { makeCirrus, makeFilm, makeGlare, makePicture } from './picture.js'
import { SHOTS, towards } from './shots.js'
import { makeEngine } from './engine.js'
import { makeStock } from './stock.js'

const ask = new URLSearchParams(location.search)
const canvas = document.querySelector('canvas')
const shot = SHOTS[ask.get('shot') ?? 'ground-noon']
const width = Number(ask.get('w') ?? innerWidth), height = Number(ask.get('h') ?? innerHeight)
canvas.width = width; canvas.height = height

const renderer = new WebGLRenderer({ canvas, antialias: false, depth: false, alpha: false, powerPreference: 'high-performance' })
renderer.autoClear = false
renderer.setSize(width, height, false)
const camera = new PerspectiveCamera(55, width / height, 1, 4e5)

function look(t) {
  let { position, azimuth, pitch, fov } = shot.camera(t)
  if (ask.has('fov')) { fov = Number(ask.get('fov')); azimuth += Number(ask.get('turn') ?? 0); pitch = Number(ask.get('pitch') ?? pitch) }
  camera.fov = fov
  camera.position.set(...position)
  camera.up.set(0, 1, 0)
  const [x, y, z] = towards(azimuth, pitch)
  camera.lookAt(position[0] + x, position[1] + y, position[2] + z)
  // A piece of the whole picture, for a close look on a machine without a graphics card.
  if (ask.has('crop')) { const [x, y] = ask.get('crop').split(',').map(Number); camera.aspect = 16 / 9; camera.setViewOffset(1920, 1080, x, y, width, height) }
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld()
}

const film = { canvas, took: {} }
let clouds, picture, develop, glare, last = -9, light
film.ready = (async () => {
  let at = performance.now()
  const lap = name => { film.took[name] = Math.round(performance.now() - at); at = performance.now() }
  const tables = await (ask.has('files') ? loadAir : makeAir)(renderer)
  lap('air')
  look(0)
  clouds = ask.get('engine') === 'stock' ? makeStock({ renderer, camera, tables, shot, preset: ask.get('preset') ?? 'high' })
    : makeEngine({ renderer, camera, tables, shot, quality: ask.get('quality') ?? 'best', seed: ask.has('seed') ? Number(ask.get('seed')) : undefined })
  clouds.size(width, height)
  light = new WebGLRenderTarget(width, height, { type: HalfFloatType, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter })
  picture = makePicture(tables, !!clouds.uniforms, clouds.uniforms && Object.fromEntries(['shell', 'billows', 'lamp', 'box', 'thick', 'sunTowards'].map(name => [name, clouds.uniforms[name]])))
  picture.uniforms.cirrus.value = makeCirrus(renderer)
  glare = makeGlare(); glare.size(width, height)
  develop = makeFilm()
  lap('scene')
  if (ask.has('took')) console.warn(JSON.stringify(film.took))
})()

function frame(t) {
  look(t)
  const p = picture.uniforms
  const [cloudsLight, cloudsWhere] = [clouds.draw(t)].flat()
  p.cloudsLight.value = cloudsLight
  p.cloudsWhere.value = cloudsWhere ?? null
  p.fromClip = { value: camera.projectionMatrixInverse }
  Object.assign(picture.material.uniforms, { fromClip: p.fromClip, fromView: { value: new Matrix4().extractRotation(camera.matrixWorld) }, eye: { value: new Vector3(0, camera.position.y, 0) }, full: { value: new Vector2(width, height) }, drift: clouds.uniforms?.drift ?? { value: new Vector2() }, sunTowards: { value: new Vector3(...(shot.night ? shot.moon : shot.sun)) } })
  p.place.value = [camera.position.x, camera.position.z]
  p.night.value = shot.night ?? 0
  p.icy.value = shot.icy ?? 0
  p.high.value = [9500, 22 * t]
  picture.draw(renderer, light)
  develop.uniforms.light.value = light.texture
  develop.uniforms.glare.value = glare.draw(renderer, light.texture)
  develop.uniforms.exposure.value = Number(ask.get('light') ?? shot.exposure ?? 4.5)
  develop.uniforms.night.value = shot.night ?? 0
  develop.draw(renderer)
}
film.draw = t => {
  if (Math.abs(t - last) > 0.2) for (let i = Number(ask.get('warm') ?? 16); i > 0; i--) frame(t - i / 30)
  frame(t)
  last = t
}
window.film = film

if (ask.has('play')) film.ready.then(() => { const start = performance.now(), length = Number(ask.get('play')) || 4; const go = now => { film.draw(((now - start) / 1000) % length); requestAnimationFrame(go) }; requestAnimationFrame(go) })
