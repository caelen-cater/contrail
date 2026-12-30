// Every house of the land: one small mesh, stretched to the size of each, with windows and doors that its walls work out.
import { program } from '../../gl.js'
import { inside } from '../../math.js'
import { DICE, EARTH, MAP } from './common.js'

const VERTEX = `
layout(location = 0) in vec4 across; layout(location = 1) in vec4 up; layout(location = 2) in vec3 face; // across: share of width, metres, share of depth, metres. up: share of eaves, share of ridge, metres, part
layout(location = 3) in vec4 one; layout(location = 4) in vec4 two; // x, z, turn, look; width, depth, eaves, luck
uniform mat4 turn; uniform vec3 eye; uniform vec2 houseRing;
out vec3 local, n, rel; flat out vec4 size; flat out vec4 kind; flat out vec2 place; flat out float base;
${EARTH} ${MAP}
void main() {
  vec2 p = one.xy; float g = heightAt(p), pitch = mix(.72, .92, fract(two.w * 7.)); if (one.w > 6.5) pitch = .36;
  vec3 s = vec3(across.x * two.x + across.y, up.x * two.z + up.y * two.y * .5 * pitch + up.z, across.z * two.y + across.w);
  if (up.w > 2.5 && two.z < 2.7) s = vec3(0., -2., 0.); // no chimneys on the low parts
  float away = length(vec3(p.x - eye.x, g - eye.y, p.y - eye.z)), here = 1. - smoothstep(houseRing.x, houseRing.y, away);
  float c = cos(one.z), q = sin(one.z); mat3 m = mat3(c, 0., -q, 0., 1., 0., q, 0., c);
  vec3 t = up.w > 1.5 && up.w < 2.5 ? normalize(vec3(0., 1., sign(face.z) * pitch)) : face;
  local = s; n = m * t; size = vec4(two.xyz, two.y * .5 * pitch); kind = vec4(one.w, two.w, up.w, abs(face.x)); place = p; base = g;
  vec3 r = m * s; rel = fromEye(p + r.xz, g + r.y * here - (1. - here) * 3., eye); gl_Position = turn * vec4(rel, 1.);
}`
const FRAGMENT = air => `
in vec3 local, n, rel; flat in vec4 size; flat in vec4 kind; flat in vec2 place; flat in float base; layout(location = 0) out vec4 o;
${EARTH} ${MAP} ${DICE} ${air}
uniform sampler2D grain; uniform float lampLight, homeLight;
float between(float g, float a, float b, float w) { return clamp((min(g + w * .5, b) - max(g - w * .5, a)) / w, 0., 1.); }
void main() {
  vec3 at = eye + rel, v = normalize(rel), m = normalize(n); if (dot(m, v) > 0.) m = -m;
  int part = int(kind.z + .5), look = int(kind.x + .5); float luck = kind.y; bool side = kind.w > .5;
  vec2 f = vec2(side ? local.z : local.x, local.y), w = max(abs(dFdx(f)) + abs(dFdy(f)), 1e-3);
  vec4 g = texture(grain, (at.xz + at.y) / 9.), g2 = texture(grain, f / 2.3 + luck * 7.); vec3 c, more = vec3(0.); float wax = 0.;
  float low = smoothstep(-.3, 2.4, local.y);
  if (part < 2) {
    c = look == 0 ? vec3(.44, .43, .405) : look == 1 ? vec3(.40, .355, .27) : look == 2 ? vec3(.215, .19, .155) : look == 3 ? vec3(.54, .34, .30) : look == 4 ? vec3(.27, .39, .47) : look == 5 ? vec3(.57, .45, .22) : look == 6 ? vec3(.27, .125, .08) : look == 7 ? vec3(.12, .10, .085) : vec3(.30, .33, .33);
    c *= mix(vec3(1.), vec3(.92, .96, 1.02), fract(luck * 13.)) * (.9 + .14 * fract(luck * 31.)) * (.9 + .2 * g.r) * mix(.8, 1., low);
    if (look == 2) c *= .75 + .5 * g2.g;
    if (look > 6) c *= 1. - .25 * between(fract(f.x / .4) * .4, 0., .06, w.x);
    if (look < 7 || luck < .4) {
      float wide = side ? size.y : size.x, count = max(1., floor(wide / (side ? 3.4 : 2.7))), cell = wide / count, u = f.x + wide * .5, i = clamp(floor(u / cell), 0., count - 1.), x = u - (i + .5) * cell;
      float storey = floor(clamp(local.y, 0., size.z + size.w * .3) / 2.75), y = local.y - storey * 2.75; bool front = !side && local.z > 0.;
      float room = (storey + 1.) * 2.75 < size.z + (side ? size.w * .55 : .5) ? 1. : 0.; if (side) { x = u - wide * .5; if (abs(x) > cell) room = 0.; if (luck > .6 && storey < .5) room = 0.; }
      uint h = dice2(ivec2(int(place.x * 3.) + int(i) * 71 + (side ? 977 : 0) + (front ? 313 : 0), int(place.y * 3.) + int(storey) * 131));
      bool door = !side && front && storey < .5 && i == floor(count * fract(luck * 17.));
      float glass = room * between(x, -.52, .52, w.x) * between(y, .95, 2.25, w.y), frame = room * between(x, -.64, .64, w.x) * between(y, .84, 2.36, w.y);
      float bars = 1. - between(x, -.035, .035, w.x) - between(y, 1.55, 1.62, w.y) * .8;
      if (door) { glass = 0.; frame = between(x, -.6, .6, w.x) * between(y, -1., 2.25, w.y); c = mix(c, vec3(.55), frame); vec3 paint = unit(h) < .3 ? vec3(.10, .03, .025) : unit(h) < .6 ? vec3(.025, .055, .10) : vec3(.03, .07, .05); c = mix(c, paint, between(x, -.47, .47, w.x) * between(y, -1., 2.1, w.y)); }
      else c = mix(c, vec3(.62), frame * (look == 2 ? .8 : .55));
      vec3 r = reflect(v, m); float shine = .04 + .96 * pow(max(1. - abs(dot(v, m)), 0.), 5.);
      vec3 inside = skyAt(at, m) / PI * .05 * (unit(again(h)) < .5 ? vec3(1.6, 1.5, 1.3) : vec3(.7));
      float on = step(unit(h), .44); vec3 lamp = mix(vec3(1., .52, .20), vec3(1., .74, .45), unit(again(h + 3u))) * (.35 + 1.5 * unit(again(h + 4u)) * unit(again(h + 5u)));
      lamp *= .75 + .5 * smoothstep(.9, 2.2, y) * step(.5, unit(again(h + 6u)));
      // Far away the windows of a wall are one warm tone
      float melt = smoothstep(.8, 2.2, max(w.x, w.y)); lamp = mix(lamp * on, vec3(1., .62, .30) * .30, melt);
      more = glass * clamp(bars, 0., 1.) * (skyIn(vec3(r.x, abs(r.y), r.z)) * shine + inside + lamp * lampLight * 2.3); wax = glass;
    }
  } else if (part == 2) {
    float t = fract(luck * 23.); c = look > 6 ? (t < .5 ? vec3(.16, .17, .175) : vec3(.17, .10, .07)) : t < .72 ? vec3(.082, .086, .096) : t < .9 ? vec3(.115, .085, .07) : vec3(.21, .10, .065);
    float down = length(vec2(local.z, (size.z + size.w - local.y))), row = fract(down / .28), ww = max(abs(dFdx(down)) + abs(dFdy(down)), 1e-3);
    c *= (.78 + .44 * g2.r) * (.85 + .3 * g.g) * (1. - (look > 6 ? 0. : .35) * between(row * .28, 0., .035, ww));
    if (look > 6) c *= 1. - .22 * between(fract(local.x / .9) * .9, 0., .08, w.x);
    c *= 1. - .3 * between(local.y, size.z + size.w - .12, size.z + size.w + 1., max(w.y, .01)) ;
    c = weathered(c, .95, .25 * g2.r);
  } else c = local.y > size.z + size.w + .75 ? vec3(.24, .12, .08) : mix(vec3(.22, .12, .085), vec3(.30, .27, .23), step(.5, fract(luck * 5.))) * (.8 + .4 * g2.g);
  float l0; int l = mapFor(place, 0, l0); float dark = smoothstep(.6, -.6, textureLod(shades, onMap(l, at.xz + m.xz * mapAt[l].z), 0.).r - max(local.y, 0.)) * shadeAt(at);
  vec3 sun = sunAt(at) + moonAt(at) * step(sunTo.y, -.02), to = sunTo.y < -.02 ? moonTo : sunTo; float open = part == 2 ? 1. : mix(.55, .95, low);
  vec3 bounce = (sun * max(to.y, 0.) + skyAt(at, vec3(0., 1., 0.))) / PI * vec3(.09, .10, .06) * (part == 2 ? 0. : .5);
  vec4 fact = factsAt(at.xz + m.xz * 2.5); vec3 lamps = lampLight * fact.w * vec3(1., .60, .28) * exp(-max(local.y, 0.) / 5.) * (part == 2 ? .22 : 1.3);
  vec3 light = (sun * max(dot(m, to), 0.) * dark + skyAt(at, m) * open) / PI + bounce + lamps;
  o = laid(c * (1. - wax) * light + more, at);
}`

/** The mesh: walls, two gables, a roof that stands out a little, and two chimneys. */
function mesh() {
  const across = [], up = [], face = [], quad = (corners, n, part) => { for (const i of [0, 1, 2, 0, 2, 3]) { const c = corners[i]; across.push(c[0], c[1], c[2], c[3]); up.push(c[4], c[5], c[6], part); face.push(...n) } }
  const H = 0.5, wall = (x, z, x2, z2, n, part) => quad([[x, 0, z, 0, 0, 0, -3], [x2, 0, z2, 0, 0, 0, -3], [x2, 0, z2, 0, 1, 0, 0], [x, 0, z, 0, 1, 0, 0]], n, part)
  wall(-H, H, H, H, [0, 0, 1], 0); wall(H, -H, -H, -H, [0, 0, -1], 0); wall(H, H, H, -H, [1, 0, 0], 1); wall(-H, -H, -H, H, [-1, 0, 0], 1)
  for (const s of [1, -1]) quad([[s * H, 0, H * s, 0, 1, 0, 0], [s * H, 0, -H * s, 0, 1, 0, 0], [s * H, 0, 0, 0, 1, 1, 0], [s * H, 0, 0, 0, 1, 1, 0]], [s, 0, 0], 1)
  for (const s of [1, -1]) quad([[-H * s, -0.16 * s, H * s, 0.4 * s, 1, 0, -0.27], [H * s, 0.16 * s, H * s, 0.4 * s, 1, 0, -0.27], [H * s, 0.16 * s, 0, 0, 1, 1, 0.06], [-H * s, -0.16 * s, 0, 0, 1, 1, 0.06]], [0, 1, s], 2)
  const near = across.length / 4
  for (const s of [1, -1]) {
    const a = 0.42, b = 0.85, x = [s * H, -s * a - a, s * H, -s * a + a], put = (p, q, p2, q2, n) => quad([[p[0], p[1], 0, q, 1, 1, -0.7], [p2[0], p2[1], 0, q2, 1, 1, -0.7], [p2[0], p2[1], 0, q2, 1, 1, 1.05], [p[0], p[1], 0, q, 1, 1, 1.05]], n, 3)
    const l = [x[0], x[1]], r = [x[2], x[3]]
    put(l, b / 2, r, b / 2, [0, 0, 1]); put(r, -b / 2, l, -b / 2, [0, 0, -1]); put(r, b / 2, r, -b / 2, [1, 0, 0]); put(l, -b / 2, l, b / 2, [-1, 0, 0])
    quad([[l[0], l[1], 0, b / 2, 1, 1, 1.05], [r[0], r[1], 0, b / 2, 1, 1, 1.05], [r[0], r[1], 0, -b / 2, 1, 1, 1.05], [l[0], l[1], 0, -b / 2, 1, 1, 1.05]], [0, 1, 0], 3)
  }
  return { across, up, face, near, all: across.length / 4 }
}

export class Houses {
  constructor(gl, air) {
    this.gl = gl; this.program = program(gl, VERTEX, FRAGMENT(air), 'houses')
    const m = this.mesh = mesh(); this.array = gl.createVertexArray(); gl.bindVertexArray(this.array)
    for (const [i, data, size] of [[0, m.across, 4], [1, m.up, 4], [2, m.face, 3]]) { gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW); gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, size, gl.FLOAT, false, 0, 0) }
    this.ones = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.ones)
    for (const i of [3, 4]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, (i - 3) * 16); gl.vertexAttribDivisor(i, 1) }
    gl.bindVertexArray(null)
  }
  set(houses) {
    this.list = houses; this.near = new Float32Array(houses.length); this.far = new Float32Array(houses.length)
  }
  /** Those in the picture, the ones close by apart from the others. Gives back how many numbers there are of each. */
  search(values, planes, ring) {
    const { list, near, far } = this, [ex, ey, ez] = values.eye, y = 20 + values.fall - ey, most = ring[1] ** 2, full = (ring[0] * 0.35) ** 2; let a = 0, b = 0
    for (let i = 0; i < list.length; i += 8) {
      const x = list[i] - ex, z = list[i + 1] - ez, away = x * x + y * y + z * z
      if (away > most || !inside(planes, x, y, z, 45)) continue
      const close = away < full, to = close ? near : far, at = close ? a : b
      if (close) a += 8; else b += 8
      to[at] = list[i]; to[at + 1] = list[i + 1]; to[at + 2] = list[i + 2]; to[at + 3] = list[i + 6]; to[at + 4] = list[i + 3]; to[at + 5] = list[i + 4]; to[at + 6] = list[i + 5]; to[at + 7] = list[i + 7]
    }
    return [a, b]
  }
  draw(values, view, ring) {
    const { gl, near, far, mesh: m } = this, [a, b] = view.houses ??= this.search(values, view.planes, ring)
    if (a + b) {
      this.program.use().set(values); gl.bindVertexArray(this.array); gl.bindBuffer(gl.ARRAY_BUFFER, this.ones)
      for (const [data, count, points] of [[near, a, m.all], [far, b, m.near]]) if (count) { gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, count), gl.STREAM_DRAW); gl.drawArraysInstanced(gl.TRIANGLES, 0, points, count / 8) }
      gl.bindVertexArray(null)
    }
    return (a + b) / 8
  }
}
