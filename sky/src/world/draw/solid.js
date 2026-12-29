// Everything that is built once and by hand: quay, pier, church, the house. Triangles in metres around a place, each with
// a colour and a stuff that the shader gives its grain to. And small things of which there are many: boats and cars.
import { program } from '../../gl.js'
import { DICE, EARTH, HOME, MAP } from './common.js'

export const STUFF = { plain: 0, stone: 1, paving: 2, render: 3, slate: 4, wood: 5, metal: 6, glass: 7, grass: 8, light: 9, picture: 10, cloth: 11, floor: 12, thin: 13 }

/** Collects triangles. All corners in metres; x to the right, y up, z towards the viewer. */
export class Shape {
  constructor() { this.data = []; this.turn = [1, 0]; this.move = [0, 0, 0] }
  at(x, y, z, yaw = 0) { this.move = [x, y, z]; this.turn = [Math.cos(yaw), Math.sin(yaw)]; return this }
  quad(a, b, c, d, colour, stuff = 0, glow = 0) { this.face([a, b, c, d], colour, stuff, glow); return this }
  face(corners, colour, stuff = 0, glow = 0, given = null) {
    const [a, b, c] = corners, u = b.map((v, i) => v - a[i]), w = c.map((v, i) => v - a[i]); let n = given ?? [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]
    const l = Math.hypot(...n) || 1; n = n.map(v => v / l)
    const [cs, sn] = this.turn, [mx, my, mz] = this.move, long = Math.hypot(u[0], u[1], u[2]) || 1, ex = u.map(v => v / long), ey = [n[1] * ex[2] - n[2] * ex[1], n[2] * ex[0] - n[0] * ex[2], n[0] * ex[1] - n[1] * ex[0]]
    const flat = Math.abs(n[1]) > 0.9
    for (let i = 1; i < corners.length - 1; i++) for (const p of [corners[0], corners[i], corners[i + 1]]) {
      const from = p.map((v, k) => v - a[k]), uv = stuff === STUFF.picture ? [(from[0] * ex[0] + from[1] * ex[1] + from[2] * ex[2]) / long, (from[0] * ey[0] + from[1] * ey[1] + from[2] * ey[2]) / Math.hypot(...corners[3].map((v, k) => v - a[k]))] : flat ? [p[0], p[2]] : [Math.abs(n[0]) > Math.abs(n[2]) ? p[2] : p[0], p[1]]
      this.data.push(p[0] * cs + p[2] * sn + mx, p[1] + my, -p[0] * sn + p[2] * cs + mz, n[0] * cs + n[2] * sn, n[1], -n[0] * sn + n[2] * cs, uv[0], uv[1], ...colour, stuff + Math.min(glow, 0.99))
    }
    return this
  }
  box(x, y, z, w, h, d, colour, stuff = 0, glow = 0) {
    const a = x - w / 2, b = x + w / 2, c = z - d / 2, e = z + d / 2, t = y + h
    this.quad([a, y, e], [b, y, e], [b, t, e], [a, t, e], colour, stuff, glow).quad([b, y, c], [a, y, c], [a, t, c], [b, t, c], colour, stuff, glow)
    this.quad([b, y, e], [b, y, c], [b, t, c], [b, t, e], colour, stuff, glow).quad([a, y, c], [a, y, e], [a, t, e], [a, t, c], colour, stuff, glow)
    return this.quad([a, t, e], [b, t, e], [b, t, c], [a, t, c], colour, stuff, glow).quad([a, y, c], [b, y, c], [b, y, e], [a, y, e], colour, stuff, glow)
  }
  /** A pitched roof along x over a rectangle, with its gables. */
  roof(x, y, z, w, high, d, out, colour, gable, stuff = STUFF.slate, wall = STUFF.stone) {
    const a = x - w / 2 - out, b = x + w / 2 + out, s = high / (d / 2), e = d / 2 + out, low = y - out * s, t = y + high
    this.quad([a, low, z + e], [b, low, z + e], [b, t, z], [a, t, z], colour, stuff).quad([b, low, z - e], [a, low, z - e], [a, t, z], [b, t, z], colour, stuff)
    if (gable) this.face([[x + w / 2, y, z + d / 2], [x + w / 2, y, z - d / 2], [x + w / 2, t, z]], gable, wall).face([[x - w / 2, y, z - d / 2], [x - w / 2, y, z + d / 2], [x - w / 2, t, z]], gable, wall)
    return this
  }
  round(x, y, z, r0, r1, h, sides, colour, stuff = 0, glow = 0) {
    for (let i = 0; i < sides; i++) {
      const p = i / sides * 6.28318, q = (i + 1) / sides * 6.28318, A = [Math.cos(p), Math.sin(p)], B = [Math.cos(q), Math.sin(q)]
      this.quad([x + B[0] * r0, y, z + B[1] * r0], [x + A[0] * r0, y, z + A[1] * r0], [x + A[0] * r1, y + h, z + A[1] * r1], [x + B[0] * r1, y + h, z + B[1] * r1], colour, stuff, glow)
      if (r1 > 0.01) this.face([[x, y + h, z], [x + B[0] * r1, y + h, z + B[1] * r1], [x + A[0] * r1, y + h, z + A[1] * r1]], colour, stuff, glow)
    }
    return this
  }
  /** A mast or a post: from afar it is drawn as wide as a third of a pixel, so that it does not come and go. */
  mast(x, y, z, r, h, colour) {
    const [cs, sn] = this.turn, [mx, my, mz] = this.move, at = [[1, 1], [-1, 1], [-1, -1], [1, -1]]
    for (let i = 0; i < 4; i++) { const a = at[i], b = at[(i + 1) % 4], n = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; for (const [c, t] of [[b, 0], [a, 0], [a, 1], [b, 0], [a, 1], [b, 1]]) this.data.push(x * cs + z * sn + mx, y + t * h + my, -x * sn + z * cs + mz, n[0] * cs + n[1] * sn, 0, -n[0] * sn + n[1] * cs, c[0], c[1], ...colour, STUFF.thin + r) }
    return this
  }
  /** A wall with a flat top along a line [[x, z]]: `left` and `right` metres to its sides, from `low` up to `top`. */
  along(line, left, right, low, top, colour, stuff, cap = STUFF.paving, capColour = colour) {
    const edge = line.map((p, i) => { const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, n = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l]; return [[p[0] - n[0] * left, p[1] - n[1] * left], [p[0] + n[0] * right, p[1] + n[1] * right]] })
    let done = 0
    for (let i = 0; i < edge.length - 1; i++) {
      const [a, b] = edge[i], [c, d] = edge[i + 1], put = (p, q) => this.quad([p[0], low, p[1]], [q[0], low, q[1]], [q[0], top, q[1]], [p[0], top, p[1]], colour, stuff)
      this.quad([b[0], top, b[1]], [d[0], top, d[1]], [c[0], top, c[1]], [a[0], top, a[1]], capColour, cap); put(b, d); put(c, a); done++
    }
    const [a, b] = edge[0], [c, d] = edge[edge.length - 1]
    this.quad([a[0], low, a[1]], [b[0], low, b[1]], [b[0], top, b[1]], [a[0], top, a[1]], colour, stuff).quad([d[0], low, d[1]], [c[0], low, c[1]], [c[0], top, c[1]], [d[0], top, d[1]], colour, stuff)
    return this
  }
  get count() { return this.data.length / 12 }
}

const SURFACE = air => `
${EARTH} ${MAP} ${DICE} ${air}
${HOME}
uniform sampler2D grain, screen; uniform float lampLight;
float between(float g, float a, float b, float w) { return clamp((min(g + w * .5, b) - max(g - w * .5, a)) / w, 0., 1.); }
/** Light on a thing: at is where it is, m where it faces, high how far above the ground. */
vec3 lightOn(vec3 at, vec3 m, float high, float open) {
  float w; int l = mapFor(at.xz, 0, w); float dark = smoothstep(.5, -.5, textureLod(shades, onMap(l, at.xz + m.xz * 1.2), 0.).r - high) * shadeAt(at);
  vec3 sun = sunAt(at) + moonAt(at) * step(sunTo.y, -.02), to = sunTo.y < -.02 ? moonTo : sunTo; vec3 lamps = lampLight * factsAt(at.xz + m.xz * 2.).w * vec3(1., .60, .28) * exp(-max(high, 0.) / 5.) * .5;
  return (sun * max(dot(m, to), 0.) * dark + skyAt(at, m) * open + (sun * max(to.y, 0.) + skyAt(at, vec3(0., 1., 0.))) * vec3(.05, .055, .035) * (1. - m.y)) / PI + lamps;
}`

const SOLID_V = `
layout(location = 0) in vec3 p; layout(location = 1) in vec3 n; layout(location = 2) in vec2 uv; layout(location = 3) in vec4 look;
uniform mat4 turn; uniform vec3 eye, anchor; out vec3 rel, m; out vec2 q; out vec3 tone; flat out float stuff; out float high; out vec3 own; flat out float wet;
${EARTH}
void main() { wet = step(anchor.y, .01); vec3 at = anchor + p; rel = fromEye(at.xz, at.y, eye); m = n; q = uv; tone = look.rgb; stuff = look.a; high = p.y; own = p; gl_Position = turn * vec4(rel, 1.); }`

const SOLID_F = air => `
in vec3 rel, m; in vec2 q; in vec3 tone; flat in float stuff; in float high; in vec3 own; flat in float wet; uniform float inside, homeRoom; layout(location = 0) out vec4 o; ${SURFACE(air)}
void main() {
  if (inside > .5 && dot(eye - homeAt.xyz, homeLook) > 0.) { // the room is seen through its window and through nothing else
    vec3 h = eye + rel * dot(homeAt.xyz - eye, homeLook) / dot(rel, homeLook) - homeAt.xyz; if (abs(h.x * homeLook.z - h.z * homeLook.x) > homeAt.w || abs(h.y) > 1.36) discard;
  }
  vec3 at = eye + rel, v = normalize(rel), n = normalize(m), c = tone, more = vec3(0.); if (dot(n, v) > 0.) n = -n; int s = int(stuff); float glow_ = fract(stuff), wax = 0.;
  vec2 w = max(abs(dFdx(q)) + abs(dFdy(q)), 1e-3); float ww = max(w.x, w.y); vec4 g = texture(grain, q / 3.1), g2 = texture(grain, q / 17.); float open = 1.;
  if (s == 1) { // stones in rows
    float row = floor(q.y / .32), x = q.x / .62 + .5 * mod(row, 2.) + unit(dice2(ivec2(int(row), 3))); vec2 f = vec2(fract(x) * .62, fract(q.y / .32) * .32); float joint = max(between(f.x, 0., .03, w.x), between(f.y, 0., .03, w.y));
    c *= mix(1., .72 + .56 * unit(dice2(ivec2(int(floor(x)), int(row)))), smoothstep(.5, .1, ww)) * (.75 + .5 * g.g) * (1. - .45 * joint) * (.8 + .4 * g2.r); 
    c = mix(c, c * vec3(.30, .32, .24), smoothstep(1.5, .3, own.y) * wet);
  } else if (s == 2) { c *= (.8 + .4 * g.r) * (.85 + .3 * g2.g) * (1. - .2 * max(between(fract(q.x / 1.2) * 1.2, 0., .03, w.x), between(fract(q.y / 1.2) * 1.2, 0., .03, w.y))); }
  else if (s == 3) c *= (.93 + .1 * g.g) * (.94 + .1 * g2.r) * mix(.82, 1., smoothstep(-.2, 1.2, high));
  else if (s == 4) { float row = floor(q.y / .2), f = fract(q.y / .2) * .2, x = q.x / .3 + .5 * mod(row, 2.); c *= mix(1., .7 + .6 * unit(dice2(ivec2(int(floor(x)), int(row)))), smoothstep(.4, .1, ww)) * (1. - .5 * between(f, 0., .018, w.y)) * (1. - .35 * between(fract(x) * .3, 0., .012, w.x)) * (.85 + .3 * g.r); wax = .04; }
  else if (s == 5) { float f = fract(q.x / .14) * .14; c *= mix(1., .82 + .36 * unit(dice2(ivec2(int(floor(q.x / .14)), 7))), smoothstep(.2, .05, ww)) * (1. - .55 * between(f, 0., .012, w.x)) * (.85 + .3 * texture(grain, vec2(q.x * 2.1, q.y * .16)).g); }
  else if (s == 12) { float f = fract(q.y / .16) * .16; c *= (.85 + .3 * unit(dice2(ivec2(int(floor(q.y / .16)), int(floor(q.x / 1.9 + .37 * floor(q.y / .16))))))) * (1. - .4 * between(f, 0., .006, w.y)) * (.9 + .2 * texture(grain, q.yx * vec2(1.7, .2)).g); }
  else if (s == 8) c *= (.7 + .6 * g.g) * (.8 + .4 * g2.r);
  if (inside < .5) c = weathered(c, .8 * smoothstep(.45, .9, n.y), .15);
  vec3 to = sunTo.y < -.02 ? moonTo : sunTo; vec3 light;
  if (glow_ > .005 && s != 9 && s != 10) light = vec3(homeRoom); // the room of the house: its light is in the colours already
  else light = lightOn(at, n, max(high, 0.), open) + homeGlow(at, n);
  if (s == 7) { vec3 r = reflect(v, n); r.y = abs(r.y); more = skyIn(r) * (.05 + .95 * pow(max(1. - abs(dot(v, n)), 0.), 5.)); c *= .4; }
  if (s == 9) { more = tone * glow_ * lampLight * 5.; c *= .12; } else if (s == 10) { more = textureLod(screen, vec2(q.x, 1. - q.y), max(log2(ww * 256.), 0.)).rgb * homeRoom * 1.6; c = vec3(.01); }
  o = laid(c * light + more, at);
  if (glow_ > .5 && s == 7) { float f = .04 + .96 * pow(max(1. - abs(dot(v, n)), 0.), 5.); vec3 r = reflect(v, n); r.y = abs(r.y); o = vec4(skyIn(r) * f, f); } // a pane that one looks through
}`

export class Solid {
  constructor(gl, air) { this.gl = gl; this.air = air; this.program = program(gl, SOLID_V, SOLID_F(air), 'solid'); this.parts = [] }
  add(shape, anchor, reach, { clear = false, inside = false } = {}) {
    const { gl } = this, array = gl.createVertexArray(); gl.bindVertexArray(array); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); const data = shape instanceof Float32Array ? shape : new Float32Array(shape.data); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW)
    for (const [i, size, at] of [[0, 3, 0], [1, 3, 12], [2, 2, 24], [3, 4, 32]]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, size, gl.FLOAT, false, 48, at) }
    gl.bindVertexArray(null); this.parts.push({ array, count: data.length / 12, anchor, reach, clear, inside })
  }
  draw(values, clear = false) {
    const { gl } = this
    this.program.use().set(values)
    for (const { array, count, anchor, reach, clear: c, inside } of this.parts) { if (c !== clear) continue; if (Math.hypot(anchor[0] - values.eye[0], anchor[1] - values.eye[1], anchor[2] - values.eye[2]) > reach) continue; gl.uniform3fv(this.program.at('anchor'), anchor); gl.uniform1f(this.program.at('inside'), inside ? 1 : 0); gl.bindVertexArray(array); gl.drawArrays(gl.TRIANGLES, 0, count) }
    gl.bindVertexArray(null)
  }
}

const THING_V = `
layout(location = 0) in vec3 p; layout(location = 1) in vec3 n; layout(location = 2) in vec2 uv; layout(location = 3) in vec4 look; layout(location = 4) in vec4 one; layout(location = 5) in vec4 two; // x, height, z, turn; size, tint, rolling, on the ground
uniform mat4 turn; uniform vec3 eye; uniform float time, angle; out vec3 rel, m; out vec3 tone; out float high; flat out float glow_;
${EARTH} ${MAP} ${DICE}
void main() {
  float c = cos(one.w), s = sin(one.w), a = two.z * sin(time * 1.1 + one.x), b = two.z * .6 * sin(time * .83 + one.z); vec3 v = p * two.x; bool thin = look.a > 12.9; if (thin) v.xz += uv * max(fract(look.a) * two.x, min(.2 * angle * length(one.xz - eye.xz), .5));
  v = vec3(v.x * cos(a) - v.y * sin(a), v.x * sin(a) + v.y * cos(a), v.z); v = vec3(v.x, v.y * cos(b) - v.z * sin(b), v.y * sin(b) + v.z * cos(b));
  float ground = two.w > .5 ? heightAt(one.xz) : one.y; mat3 r = mat3(c, 0., -s, 0., 1., 0., s, 0., c); v = r * v; m = r * n; high = p.y;
  uint h = uint(two.y * 16777216.); float k = unit(again(h)), g = unit(again(h + 1u));
  vec3 paint = k < .20 ? vec3(.03, .05, .12) : k < .34 ? vec3(.28, .04, .03) : k < .44 ? vec3(.03, .10, .07) : k < .56 ? vec3(.04, .16, .18) : k < .62 ? vec3(.40, .25, .07) : vec3(.04 + .5 * g * g); paint *= .8 + .4 * g;
  tone = look.r < 0. ? paint : look.rgb; glow_ = thin ? 0. : fract(look.a); rel = fromEye(one.xz + v.xz, ground + v.y, eye); gl_Position = turn * vec4(rel, 1.);
}`
const THING_F = air => `
in vec3 rel, m; in vec3 tone; in float high; flat in float glow_; layout(location = 0) out vec4 o; ${SURFACE(air)}
void main() {
  vec3 at = eye + rel, v = normalize(rel), n = normalize(m); if (dot(n, v) > 0.) n = -n; vec3 r = reflect(v, n); r.y = abs(r.y);
  vec3 c = tone * lightOn(at, n, max(high, .3), 1.) + skyIn(r) * (.03 + .5 * pow(max(1. - abs(dot(v, n)), 0.), 5.)) + tone * glow_ * lampLight * 8.; o = laid(c, at);
}`

export class Things {
  constructor(gl, air) { this.gl = gl; this.program = program(gl, THING_V, THING_F(air), 'things'); this.kinds = new Map() }
  kind(name, shape) {
    const { gl } = this, array = gl.createVertexArray(), ones = gl.createBuffer(); gl.bindVertexArray(array); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(shape.data), gl.STATIC_DRAW)
    for (const [i, size, at] of [[0, 3, 0], [1, 3, 12], [2, 2, 24], [3, 4, 32]]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, size, gl.FLOAT, false, 48, at) }
    gl.bindBuffer(gl.ARRAY_BUFFER, ones); for (const i of [4, 5]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, (i - 4) * 16); gl.vertexAttribDivisor(i, 1) }
    gl.bindVertexArray(null); this.kinds.set(name, { array, ones, count: shape.count })
  }
  draw(values, lists) {
    const { gl } = this; this.program.use().set(values)
    for (const [name, list] of Object.entries(lists)) { if (!list.length) continue; const k = this.kinds.get(name); gl.bindVertexArray(k.array); gl.bindBuffer(gl.ARRAY_BUFFER, k.ones); gl.bufferData(gl.ARRAY_BUFFER, list, gl.STREAM_DRAW); gl.drawArraysInstanced(gl.TRIANGLES, 0, k.count, list.length / 8) }
    gl.bindVertexArray(null)
  }
}
