// The page that is filmed: index.html?shot=beside. Every shot is a camera, a sun and a few flights, all of them
// functions of the time. Without the film tool the shot runs by itself.
import { HEAD, WHOLE, program, less, times, unit, cross, looking, perspective } from '../gl.js'
import { makeGrain } from '../noise.js'
import { makeAir } from './air.js'
import { makeTrails, QUALITY } from '../trail.js'
import { makeAircraft } from '../aircraft.js'
import { makeMotes } from '../motes.js'
import { SHOTS } from './shots.js'

const ask = new URLSearchParams(location.search), shot = SHOTS[ask.get('shot') ?? 'beside'], canvas = document.querySelector('canvas')
const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' })
gl.getExtension('EXT_color_buffer_float'); gl.getExtension('OES_texture_float_linear')
const NEAR = 1, FAR = 200000, SAMPLES = Number(ask.get('samples') ?? 4)

const TONE = `${HEAD}
in vec2 at; out vec4 seen; uniform sampler2D light; uniform float exposure;
vec3 film(vec3 x) {
  // a gentle shoulder that keeps the white of vapour from burning out, and lets very bright things go white
  float l = dot(x, vec3(.2126, .7152, .0722)), k = l / (l + 6.); x = mix(x, vec3(l), k * k);
  x = max(x, 0.); return (x * (1.36 * x + .018)) / (x * (1.32 * x + .42) + .1);
}
float lot(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(.06711056, .00583715)))); }
void main() {
  vec3 c = film(texelFetch(light, ivec2(gl_FragCoord.xy), 0).rgb * exposure);
  c = mix(12.92 * c, 1.055 * pow(max(c, vec3(.0031308)), vec3(1. / 2.4)) - .055, step(.0031308, c));
  seen = exposure < 0. ? vec4(texelFetch(light, ivec2(gl_FragCoord.xy), 0).rgb, 1.) : vec4(c + (lot(gl_FragCoord.xy) - .5) / 255., 1.);
}`

/** What is drawn in one frame: colour with depth, first with several samples to a pixel, then resolved. */
function makeScene() {
  const it = { width: 0, height: 0, near: NEAR, far: FAR }
  it.size = (width, height) => {
    if (width === it.width && height === it.height) return
    it.width = width; it.height = height
    it.many = gl.createFramebuffer(); it.frame = gl.createFramebuffer()
    const buffer = (format, point) => { const b = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, b); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, SAMPLES, format, width, height); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, point, gl.RENDERBUFFER, b) }
    gl.bindFramebuffer(gl.FRAMEBUFFER, it.many); buffer(gl.RGBA16F, gl.COLOR_ATTACHMENT0); buffer(gl.DEPTH_COMPONENT32F, gl.DEPTH_ATTACHMENT)
    const picture = (format, point) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height); for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST); for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE); gl.framebufferTexture2D(gl.FRAMEBUFFER, point, gl.TEXTURE_2D, t, 0); return t }
    gl.bindFramebuffer(gl.FRAMEBUFFER, it.frame); it.colour = picture(gl.RGBA16F, gl.COLOR_ATTACHMENT0)
    // the depth has a frame of its own, so that it can be looked up while the colour is drawn on
    it.depths = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, it.depths); it.depth = picture(gl.DEPTH_COMPONENT32F, gl.DEPTH_ATTACHMENT)
  }
  it.begin = () => { gl.bindFramebuffer(gl.FRAMEBUFFER, it.many); gl.viewport(0, 0, it.width, it.height); gl.depthMask(true); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT) }
  it.end = () => {
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, it.many)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, it.frame); gl.blitFramebuffer(0, 0, it.width, it.height, 0, 0, it.width, it.height, gl.COLOR_BUFFER_BIT, gl.NEAREST)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, it.depths); gl.blitFramebuffer(0, 0, it.width, it.height, 0, 0, it.width, it.height, gl.DEPTH_BUFFER_BIT, gl.NEAREST)
  }
  return it
}

let parts
async function start() {
  const began = performance.now()
  const grain = makeGrain(gl, Number(ask.get('grain') ?? 128)), air = makeAir(gl, grain)
  parts = { grain, air, scene: makeScene(), craft: makeAircraft(gl, { air }), trails: makeTrails(gl, { air, grain, quality: { ...QUALITY[ask.get('quality') ?? 'best'], ...Object.fromEntries(['steps', 'relief', 'fine', 'skim', 'share'].filter(k => ask.has(k)).map(k => [k, Number(ask.get(k))])), count: ask.has('count') } }), motes: makeMotes(gl, { air, grain }), tone: program(gl, WHOLE, TONE) }
  gl.getError()
  if (ask.has('start')) { draw(0); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); console.warn(`the start took ${Math.round(performance.now() - began)} ms, first picture and stand-in sky and all`) }
}

let last = null
const LATER = Number(ask.get('later') ?? 0)            // to see that all of it still holds after weeks: &later=1735430400
function frameAt(time) {
  const width = canvas.width, height = canvas.height, now = shot(time), before = shot(time - 1 / 60)
  const { eye, look, fov = 40, up = [0, 1, 0] } = now, forward = unit(less(look, eye)), angle = fov * Math.PI / 180
  const side = unit(cross(forward, up)), top = cross(side, forward)
  const view = looking(eye, forward, up), projection = perspective(angle, width / height, NEAR, FAR)
  const frame = {
    gl, time: time + LATER, step: 1 / 30, seed: 7, view, projection, last: last ?? { view, projection }, size: [width, height], night: now.night ?? 0,
    camera: { position: eye, forward, up: top, fov: angle, near: NEAR, far: FAR, exposure: 0.19 * (now.exposure ?? 1), moves: times(less(eye, before.eye), 60) },
    sun: { towards: unit(now.sun), light: now.night >= 1 ? [0, 0, 0] : [20, 19.4, 18.6] }, moon: { towards: unit(now.moon ?? [0, 1, 0]), light: now.night ? [0.021, 0.024, 0.030] : [0, 0, 0] }, dull: now.dull, field: now.field,
  }
  last = { view, projection }
  return { frame, now }
}

function draw(time) {
  const width = Math.round(canvas.clientWidth * (Number(ask.get('share')) || 1)), height = Math.round(canvas.clientHeight * (Number(ask.get('share')) || 1))
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height }
  const { frame, now } = frameAt(time), { air, scene, trails, tone, craft, motes } = parts, flights = now.flights ?? []
  scene.size(width, height)
  gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.disable(gl.DEPTH_TEST)
  air.prepare(frame)
  scene.begin()
  gl.depthMask(false); if (ask.has('count')) { gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT) } else air.draw(frame); gl.depthMask(true)
  const many = () => { gl.bindFramebuffer(gl.FRAMEBUFFER, scene.many); gl.viewport(0, 0, width, height) }
  if (!ask.has('count')) { craft.draw(frame, flights, many); craft.shine(frame, flights) }
  scene.end()
  if (!ask.has('bare')) trails.draw(frame, flights.map(flight => frame.night && !flight.unseen ? { ...flight, flash: craft.glow(frame, flight) } : flight), scene)
  if (now.cloud) motes.through(frame, now.cloud, scene)
  for (const it of now.falls ?? []) motes.fall(frame, it, scene)
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, width, height); gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST)
  tone.use().set({ light: scene.colour, exposure: ask.has('count') ? -1 : frame.camera.exposure }).whole()
  const wrong = gl.getError(); if (wrong) console.error(`WebGL says ${wrong} at ${time}`)
}

window.film = { ready: start(), draw, canvas }
if (!navigator.webdriver) film.ready.then(() => { const at = performance.now(), run = now => { draw((now - at) / 1000); requestAnimationFrame(run) }; requestAnimationFrame(run) })
