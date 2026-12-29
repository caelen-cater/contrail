// Lamps as one sees them from afar: a point of light has no size, so it is drawn as large as the eye would smear it, and
// its light is shared out over that. It cannot flicker, because it is never smaller than a pixel.
import { program } from '../../gl.js'
import { DICE, EARTH, MAP } from './common.js'

const VERTEX = air => `
layout(location = 0) in vec4 a; layout(location = 1) in vec4 b; // x, height, z, strength; colour, and 1 if the height is above the ground
uniform mat4 turn; uniform vec2 pixel; uniform float lampLight, wide, angle; out vec2 q; out vec3 c; out float core;
${air} ${EARTH} ${MAP}
void main() {
  float g = b.w > .5 ? heightAt(a.xz) : 0.; vec3 at = fromEye(a.xz, g + a.y, eye); float d = length(at), r = max(.16 / (d * angle), .85), size = wide > 0. ? wide * r : 2.6 * r;
  vec4 p = turn * vec4(at * (1. - min(.9, .5 * d / 60.) / d), 1.); vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2. - 1.;
  q = corner * size; core = r; float big = r * angle; c = b.rgb * a.w * 100. * lampLight / (d * d * 1.5708 * big * big); c *= 1. / (1. + max(c.r, max(c.g, c.b)) / 14.); if (b.w > 1.5) c *= smoothstep(260., 800., d); // the windows of a house, once they are too small to be seen as windows 
  vec3 left; airTo(eye + at, left); c *= left * cloudsLeave(eye + at) * worldThere;
  p.xy += corner * size * pixel * p.w; gl_Position = p;
}`
const FRAGMENT = `
in vec2 q; in vec3 c; in float core; layout(location = 0) out vec4 o; uniform float wide;
void main() { float d = dot(q, q) / (core * core), l = exp(-2. * d); if (wide > 0.) { float r = length(q) / (wide * core); l += .014 * exp(-5. * r) * (1. - smoothstep(.7, 1., r)); } o = vec4(c * l, 0.); }`

// The air above a town, lit from below: a wide, flat, very faint cloud of light
const GLOW_V = air => `
layout(location = 0) in vec4 a; layout(location = 1) in vec4 b; uniform mat4 turn; uniform float lampLight; out vec2 q; out vec3 c; ${air} ${EARTH}
void main() {
  vec3 at = fromEye(a.xz, a.y, eye), to = normalize(at), r = normalize(vec3(-to.z, 0., to.x)), u = vec3(0., 1., 0.); q = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2. - 1.;
  c = b.rgb * a.w * lampLight * smoothstep(900., 9000., length(at)) * (1. - smoothstep(2e4, 6e4, eyeUp.w)) * cloudsLeave(eye + at) * worldThere; gl_Position = turn * vec4(at + r * q.x * b.w + u * q.y * b.w * .30, 1.); gl_Position.z = min(gl_Position.z, gl_Position.w * .999999);
}`
const GLOW_F = `in vec2 q; in vec3 c; layout(location = 0) out vec4 o; void main() { float d = dot(q, q); o = vec4(c * pow(max(1. - d, 0.), 2.) * exp(-2.5 * d), 0.); }`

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
uniform sampler2D grain; uniform float seaTime; uniform vec4 waveSize; uniform sampler2DArray waves; ${water}
void main() {
  vec3 at = eye + rel; vec4 f = factsAt(at.xz); if (f.x > 0.) discard; vec2 slope, spread; float caps, wind = mix(.4, .8, smoothstep(0., 260., -f.x)); sea(at.xz, vec4(0., .2, .5, 1.) * wind, slope, spread, caps); spread += .0012 * wind + 1e-4;
  vec3 l = lamp - rel, e = -normalize(rel); float d2 = dot(l, l); l /= sqrt(d2); vec3 h = normalize(l + e); vec2 w = -h.xz / max(h.y, .02) - slope; vec2 dev = max(spread.xy, 2e-4);
  float p = exp(-.5 * (w.x * w.x / dev.x + w.y * w.y / dev.y)) / (6.2832 * sqrt(dev.x * dev.y)), fr = .02 + .98 * pow(max(1. - max(dot(h, e), 0.), 0.), 5.);
  vec3 r = c * fr * p / (4. * pow(max(h.y, .02), 4.) * max(e.y, .06) * d2); o = vec4(min(r, vec3(20.)) * airTo(at).w * cloudsLeave(at) * worldThere, 0.);
}`

export class Lights {
  constructor(gl, air, water, corners) {
    this.gl = gl; this.program = program(gl, VERTEX(corners), FRAGMENT, 'lights'); this.glow = program(gl, GLOW_V(corners), GLOW_F, 'glow'); this.mirror = program(gl, MIRROR_V, MIRROR_F(air, water), 'mirror')
    const make = () => { const array = gl.createVertexArray(), buffer = gl.createBuffer(); gl.bindVertexArray(array); gl.bindBuffer(gl.ARRAY_BUFFER, buffer); for (const i of [0, 1]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, i * 16); gl.vertexAttribDivisor(i, 1) } gl.bindVertexArray(null); return { array, buffer, count: 0 } }
    this.near = make(); this.far = make(); this.move = make(); this.wet = make(); this.domes = make()
  }
  fill(to, data, how = this.gl.STATIC_DRAW) { const { gl } = this; gl.bindBuffer(gl.ARRAY_BUFFER, to.buffer); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), how); to.count = data.length / 8 }
  set(land, water, pier) {
    const near = [], far = [], wet = [], { lamps, lights, houses, harbour, town } = land
    const put = (x, z, y, strong, colour, what = 1) => { near.push(x, y, z, strong, ...colour, what); if (Math.hypot(x - town.x, z - town.z) < 1500 && water(x, z) < 52) wet.push(x, y, z, strong, ...colour, 1) }
    for (let i = 0; i < lamps.length; i += 4) { const cold = (i * 7919 % 97) / 97; put(lamps[i], lamps[i + 1], lamps[i + 2], (lamps[i + 3] ? 0.5 : 1) * (0.7 + 0.6 * (i * 104729 % 89) / 89), cold < 0.62 ? [1, 0.52, 0.19] : cold < 0.86 ? [1, 0.68, 0.36] : [1, 0.88, 0.70]) }
    for (let i = 0; i < harbour.pier.length; i += 4) { const [x, z] = harbour.pier[i]; near.push(x, 6.5, z, 0.7, 1, 0.66, 0.34, 0); wet.push(x, 6.5, z, 0.7, 1, 0.66, 0.34, 0) }
    // The windows of a house, seen from so far that they are one point
    for (let i = 0; i < houses.length; i += 8) { const luck = houses[i + 7]; if (luck > 0.72) continue; put(houses[i] + Math.sin(houses[i + 2]) * houses[i + 4] * 0.55, houses[i + 1] + Math.cos(houses[i + 2]) * houses[i + 4] * 0.55, 2, 0.16 + 0.42 * (luck * 7 % 1), luck * 13 % 1 < 0.8 ? [1, 0.60, 0.28] : [1, 0.82, 0.60], 2) }
    for (let i = 0; i < lights.length; i += 4) { const t = lights[i + 3], cold = t > 0.78; far.push(lights[i], 7, lights[i + 1], lights[i + 2] * 3.6, ...(cold ? [1, 0.88, 0.72] : t > 0.75 ? [1, 0.3, 0.16] : [1, 0.55, 0.22]), 1) }
    const domes = [town.x, 150, town.z, 0.012, 1, 0.62, 0.32, 1500]
    for (const [x, z, reach] of land.places) if (reach > 250) domes.push(x, 100, z, 0.010, 1, 0.62, 0.32, reach * 2.4)
    for (const [x, z, big] of land.cities) domes.push(x, 260, z, 0.012 + 0.022 * big, 1, 0.64, 0.36, 2200 + 3400 * big)
    this.fill(this.domes, domes); this.fill(this.near, near); this.fill(this.far, far); this.fill(this.wet, wet)
  }
  begin() { const { gl } = this; gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false) }
  end() { const { gl } = this; gl.depthMask(true); gl.disable(gl.BLEND); gl.bindVertexArray(null) }
  draw(values, moving, size, angle) {
    const { gl } = this
    this.begin()
    gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(-3, -12); this.mirror.use().set(values); gl.bindVertexArray(this.wet.array); if (this.wet.count) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.wet.count); gl.disable(gl.POLYGON_OFFSET_FILL)
    this.glow.use().set(values); gl.bindVertexArray(this.domes.array); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.domes.count)
    this.program.use().set({ ...values, pixel: size, angle })
    this.fill(this.move, moving, gl.STREAM_DRAW)
    for (const [set, wide] of [[this.far, 0], [this.near, 9], [this.move, 9]]) if (set.count) { gl.uniform1f(this.program.at('wide'), wide); gl.bindVertexArray(set.array); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, set.count) }
    this.end()
  }
}
