// Lamps as one sees them from afar: a point of light has no size, so it is drawn as large as the eye would smear it, and
// its light is shared out over that. It cannot flicker, because it is never smaller than a pixel.
import { program } from './gl.js'
import { DICE, EARTH, MAP } from './common.js'

const VERTEX = `
layout(location = 0) in vec4 a; layout(location = 1) in vec4 b; // x, height, z, strength; colour, and 1 if the height is above the ground
uniform mat4 turn; uniform vec3 eye; uniform vec2 pixel; uniform float lampLight, wide, angle; out vec2 q; out vec3 c; out float core;
${EARTH} ${MAP}
void main() {
  float g = b.w > .5 ? heightAt(a.xz) : 0.; vec3 at = fromEye(a.xz, g + a.y, eye); float d = length(at), r = max(.16 / (d * angle), .85), size = wide > 0. ? wide * r : 2.6 * r;
  vec4 p = turn * vec4(at * (1. - min(.9, .5 * d / 60.) / d), 1.); vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2. - 1.;
  q = corner * size; core = r; float big = r * angle; c = b.rgb * a.w * 91. * lampLight / (d * d * 1.5708 * big * big); c = min(c, vec3(60. * b.rgb)); 
  p.xy += corner * size * pixel * p.w; gl_Position = p;
}`
const FRAGMENT = air => `
in vec2 q; in vec3 c; in float core; layout(location = 0) out vec4 o; uniform float wide;
void main() { float d = dot(q, q) / (core * core), l = exp(-2. * d); if (wide > 0.) { float e = 1. - smoothstep(.2, 1., length(q) / (wide * core)); l += .010 * e / (1. + d * .35); } o = vec4(c * l, 0.); }`

const MIRROR_V = `
layout(location = 0) in vec4 a; layout(location = 1) in vec4 b; uniform mat4 turn; uniform vec3 eye; out vec3 rel; flat out vec3 lamp, c; uniform float lampLight;
${EARTH} ${MAP}
void main() {
  float h = (b.w > .5 ? heightAt(a.xz) : 0.) + a.y; vec2 to = eye.xz - a.xz; float d = length(to); to /= d; vec2 side = vec2(-to.y, to.x);
  vec2 corner = vec2(float(gl_VertexID & 1) * 2. - 1., float(gl_VertexID >> 1)); float flat_ = atan(eye.y / d), near = h * .25, far = min(d * .97, h * mix(60., 9., smoothstep(.02, .5, flat_)));
  float t = mix(near, far, corner.y); vec2 p = a.xz + to * t + side * corner.x * (h * .5 + t * .34);
  rel = fromEye(p, .04, eye); lamp = fromEye(a.xz, h, eye); c = b.rgb * a.w * 91. * lampLight; gl_Position = turn * vec4(rel, 1.);
}`
const MIRROR_F = (air, water) => `
in vec3 rel; flat in vec3 lamp, c; layout(location = 0) out vec4 o; ${EARTH} ${MAP} ${DICE} ${air}
uniform sampler2D grain; uniform float seaTime; uniform vec4 waveSize; uniform sampler2DArray waves, wavesTwo; ${water}
void main() {
  vec3 at = eye + rel; vec4 f = factsAt(at.xz); if (f.x > 0.) discard; vec2 slope; vec3 spread; float crest, wind = mix(.45, .8, smoothstep(0., 260., -f.x)); sea(at.xz, 1., wind, slope, spread, crest); spread.xy += .0016 * wind + 1e-4;
  vec3 l = lamp - rel, e = -normalize(rel); float d2 = dot(l, l); l /= sqrt(d2); vec3 h = normalize(l + e); vec2 w = -h.xz / max(h.y, .02) - slope; vec2 dev = max(spread.xy, 2e-4);
  float p = exp(-.5 * (w.x * w.x / dev.x + w.y * w.y / dev.y)) / (6.2832 * sqrt(dev.x * dev.y)), fr = .02 + .98 * pow(1. - max(dot(h, e), 0.), 5.);
  vec3 r = c * fr * p / (4. * pow(h.y, 4.) * max(e.y, .06) * d2); o = vec4(min(r, vec3(20.)) * airTo(at).w, 0.);
}`

export class Lights {
  constructor(gl, air, water) {
    this.gl = gl; this.program = program(gl, VERTEX, FRAGMENT(air), 'lights'); this.mirror = program(gl, MIRROR_V, MIRROR_F(air, water), 'mirror')
    const make = () => { const array = gl.createVertexArray(), buffer = gl.createBuffer(); gl.bindVertexArray(array); gl.bindBuffer(gl.ARRAY_BUFFER, buffer); for (const i of [0, 1]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, i * 16); gl.vertexAttribDivisor(i, 1) } gl.bindVertexArray(null); return { array, buffer, count: 0 } }
    this.near = make(); this.far = make(); this.move = make(); this.wet = make()
  }
  fill(to, data, how = this.gl.STATIC_DRAW) { const { gl } = this; gl.bindBuffer(gl.ARRAY_BUFFER, to.buffer); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), how); to.count = data.length / 8 }
  set(land, water, pier) {
    const near = [], far = [], wet = [], { lamps, lights, houses, harbour, town } = land
    const put = (x, z, y, strong, colour) => { near.push(x, y, z, strong, ...colour, 1); if (Math.hypot(x - town.x, z - town.z) < 1500 && water(x, z) < 52) wet.push(x, y, z, strong, ...colour, 1) }
    for (let i = 0; i < lamps.length; i += 4) { const cold = (i * 7919 % 97) / 97; put(lamps[i], lamps[i + 1], lamps[i + 2], lamps[i + 3] ? 0.5 : 1, cold < 0.75 ? [1, 0.62, 0.30] : [1, 0.86, 0.66]) }
    for (let i = 0; i < harbour.pier.length; i += 4) { const [x, z] = harbour.pier[i]; near.push(x, 6.5, z, 0.7, 1, 0.66, 0.34, 0); wet.push(x, 6.5, z, 0.7, 1, 0.66, 0.34, 0) }
    // The windows of a house, seen from so far that they are one point
    for (let i = 0; i < houses.length; i += 8) { const luck = houses[i + 7]; if (luck > 0.6) continue; put(houses[i] + Math.sin(houses[i + 2]) * houses[i + 4] * 0.55, houses[i + 1] + Math.cos(houses[i + 2]) * houses[i + 4] * 0.55, 2, 0.10 + 0.14 * luck, [1, 0.58, 0.27]) }
    for (let i = 0; i < lights.length; i += 4) { const t = lights[i + 3], cold = t > 0.78; far.push(lights[i], 7, lights[i + 1], lights[i + 2] * 2.4, ...(cold ? [1, 0.88, 0.72] : t > 0.75 ? [1, 0.3, 0.16] : [1, 0.62, 0.30]), 1) }
    this.fill(this.near, near); this.fill(this.far, far); this.fill(this.wet, wet)
  }
  begin() { const { gl } = this; gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false) }
  end() { const { gl } = this; gl.depthMask(true); gl.disable(gl.BLEND); gl.bindVertexArray(null) }
  draw(values, moving, size, angle) {
    const { gl } = this
    this.begin()
    gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(-3, -12); this.mirror.use().set(values); gl.bindVertexArray(this.wet.array); if (this.wet.count) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.wet.count); gl.disable(gl.POLYGON_OFFSET_FILL)
    this.program.use().set({ ...values, pixel: size, angle })
    this.fill(this.move, moving, gl.STREAM_DRAW)
    for (const [set, wide] of [[this.far, 0], [this.near, 9], [this.move, 9]]) if (set.count) { gl.uniform1f(this.program.at('wide'), wide); gl.bindVertexArray(set.array); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, set.count) }
    this.end()
  }
}
