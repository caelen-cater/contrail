// @takram/three-clouds as it comes, in the same shots, under the same air and on the same film, for comparison.
import { HalfFloatType, PerspectiveCamera, WebGLRenderer } from 'three'
import { AtmosphereParameters, PrecomputedTexturesGenerator, PrecomputedTexturesLoader } from '@takram/three-atmosphere'
import { EARTH, fillAir, loadAir } from '../air.js'
import { invert, makeTarget, prepare } from '../card.js'
import { makeCirrus, makeFilm, makeGlare, makePicture, makeVeil } from '../picture.js'
import { SHOTS, towards } from '../shots.js'
import { makeStock } from './clouds.js'

const ask = new URLSearchParams(location.search), canvas = document.querySelector('canvas'), shot = SHOTS[ask.get('shot') ?? 'ground-noon']
const width = innerWidth, height = innerHeight, files = 'node_modules/@takram/three-atmosphere/assets'
canvas.width = width; canvas.height = height
const renderer = new WebGLRenderer({ canvas, antialias: false, depth: false, powerPreference: 'high-performance' }), gl = renderer.getContext()
renderer.autoClear = false; renderer.setSize(width, height, false)
const camera = new PerspectiveCamera(55, width / height, 1, 4e5)
const film = { canvas }
let stock, veil, picture, develop, glare, veils, light, last = -9, frames = 0
film.ready = (async () => {
  prepare(gl)
  const atmosphere = new AtmosphereParameters({ bottomRadius: EARTH, topRadius: EARTH + 60000 })
  const tables = await (ask.has('files') ? new PrecomputedTexturesLoader({ format: 'binary', type: HalfFloatType }).setType(renderer).loadAsync(files) : new PrecomputedTexturesGenerator(renderer, { type: HalfFloatType }).update(atmosphere))
  let air = null
  if (ask.has('files')) air = await loadAir(gl, files); else { const making = fillAir(gl); let step; while (!(step = making.next()).done); air = step.value }
  look(0)
  renderer.resetState()
  stock = makeStock({ renderer, camera, tables, shot, atmosphere, preset: ask.get('preset') ?? 'high' })
  stock.size(width, height)
  const u = { sunTowards: { value: shot.sun }, fromClip: { value: null }, fromView: { value: null }, eye: { value: [0, 0, 0] }, drift: [0, 0], full: [width, height] }
  veil = makeVeil(air, u); picture = makePicture(air, false, u); develop = makeFilm(); glare = makeGlare(gl); glare.size(width, height); film.u = u
  veils = makeTarget(gl, { width: Math.ceil(width / 6), height: Math.ceil(height / 6), count: 4 }); light = makeTarget(gl, { width, height })
  Object.assign(picture.given, { cirrus: makeCirrus(gl), icy: shot.icy ?? 0, veilSky: veils.textures[0], veilAir: veils.textures[1], veilLeft: veils.textures[2], veilMirror: veils.textures[3] })
  renderer.resetState()
})()
function look(t) {
  const { position, azimuth, pitch, fov } = shot.camera(t), [x, y, z] = towards(azimuth, pitch)
  camera.fov = fov; camera.position.set(...position); camera.lookAt(position[0] + x, position[1] + y, position[2] + z); camera.updateProjectionMatrix(); camera.updateMatrixWorld()
}
function frame(t) {
  look(t)
  const clouds = stock.draw(t), u = film.u
  const turn = [...camera.matrixWorld.elements]; turn[12] = turn[13] = turn[14] = 0
  u.fromClip.value = invert(camera.projectionMatrix.elements); u.fromView.value = turn; u.eye.value = [0, camera.position.y, 0]
  Object.assign(picture.given, { cloudsLight: { texture: renderer.properties.get(clouds).__webglTexture }, place: [camera.position.x, camera.position.z], high: [9500, 22 * t / 62000] })
  veil.draw(gl, veils); picture.draw(gl, light)
  Object.assign(develop.given, { light: light.texture, glare: glare.draw(light.texture), all: glare.all, exposure: shot.exposure ?? 5 })
  develop.draw(gl)
  renderer.resetState()
}
film.draw = t => {
  if (Math.abs(t - last) > 0.2) for (let i = Number(ask.get('warm') ?? 24); i > 0; i--) frame(t - i / 30)
  frame(t); last = t
}
window.film = film
