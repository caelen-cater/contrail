// What the program gl-try asks for: single steps of the way from a triangle to a whole sky, each of which gives a picture.
import { makeSky, SHOTS } from './sky.js'
import { Context } from './context.js'
import { Canvas, install as host } from './host.js'
import { EXTRA as PARTS, maps, parts } from './parts.js'
import { opened } from '../../../../sky/src/world/make/keep.js'

export function install(native) { const it = host(native); globalThis.document = { hidden: false, timeline: null, createElement: () => new Canvas() }; globalThis.location = { search: '' }; globalThis.URLSearchParams = class { get() { return null } has() { return false } }; return it }

const SIMPLE = ['#version 300 es\nout vec3 tone; void main() { tone = vec3(gl_VertexID == 0, gl_VertexID == 1, gl_VertexID == 2); gl_Position = vec4(gl_VertexID == 1 ? 0.8 : gl_VertexID == 2 ? 0.0 : -0.8, gl_VertexID == 2 ? 0.8 : -0.8, 0.0, 1.0); }',
  '#version 300 es\nprecision highp float; in vec3 tone; uniform vec2 size; out vec4 ink; void main() { ink = vec4(mix(tone, vec3(gl_FragCoord.xy / size, 0.0), 0.3), 1.0); }']
export const EXTRA = [{ vertex: SIMPLE[0], fragment: SIMPLE[1], name: 'a triangle' }, ...PARTS]

let canvas = null, sky = null, failed = null, ready = false, laps = [], began = 0
function open(card, programs, width, height) { canvas = new Canvas(width, height); canvas.context = new Context(card, JSON.parse(programs), canvas); canvas.context.resized(); return canvas.context }

/** Red at the lower left, green at the lower right, blue above. */
export function triangle(card, programs, width, height) {
  const gl = open(card, programs, width, height), p = gl.createProgram()
  for (const [i, type] of [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER].entries()) { const s = gl.createShader(type); gl.shaderSource(s, SIMPLE[i]); gl.compileShader(s); gl.attachShader(p, s) }
  gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p))
  gl.useProgram(p); gl.uniform2f(gl.getUniformLocation(p, 'size'), width, height)
  gl.viewport(0, 0, width, height); gl.clearColor(0.05, 0.05, 0.08, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.show()
}

/** What is not as in a browser, as lines. */
export const small = (card, programs) => parts(open(card, programs, 64, 32)).map(({ name, got, wanted }) => `${name}: ${got}, and not ${wanted}`).join('\n')

/** Begins a sky. `state()` says how far it is. `without`: parts that are left out, with commas. */
export function begin(card, programs, width, height, quality, land, note, without) {
  if (canvas) canvas.context.show()
  const gl = open(card, programs, width, height); began = performance.now(); laps = []; ready = false; failed = null; sky = null
  globalThis.Worker = class { postMessage() { setTimeout(() => this.onmessage?.({ data: opened(note, land) }), 0) } terminate() {} }
  const parts = Object.fromEntries((without || '').split(',').filter(Boolean).map(name => [name, false]))
  makeSky(canvas, { quality, fade: 0, parts, lap: name => laps.push(`${name} ${Math.round(performance.now() - began)}`) }).then(async made => { sky = made; await sky.whole; laps.push(`whole ${Math.round(performance.now() - began)}`); gl.show(); ready = true }).catch(error => { failed = String(error?.stack ?? error) })
}
export const state = () => JSON.stringify({ ready, failed, laps })
/** One picture of a shot, at a second of it. */
export function draw(shot, t) { if (shot === 'maps') { maps(sky.gl, sky.world); return canvas.context.show() } sky.draw(SHOTS[shot](t, sky)); canvas.context.show() }
