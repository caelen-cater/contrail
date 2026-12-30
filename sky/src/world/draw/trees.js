// Trees. Four of them grow at the start, leaf by leaf, and are drawn once from sixty-four sides into a small book of
// pictures (colour, direction, depth of shade). After that a tree is one square that shows the three nearest sides
// (octahedral impostors, after Ryan Brucks), lit anew in every frame. Where they stand follows from the fields.
import { program, texture } from '../../gl.js'
import { inside } from '../../math.js'
import { DICE, EARTH, FIELDS, HOME, LANDUSE, MAP } from './common.js'
import { dice } from '../make/noise.js'

const SIDES = 8, KINDS = 4

const OCTA = `
vec3 sideOf(vec2 e) { e = e * 2. - 1.; vec2 p = vec2(e.x + e.y, e.x - e.y) * .5; vec3 v = vec3(p.x, 1. - abs(p.x) - abs(p.y), p.y); return normalize(v); }
vec2 placeOf(vec3 v) { v.y = max(v.y, 0.); vec2 p = v.xz / (abs(v.x) + abs(v.y) + abs(v.z)); return vec2(p.x + p.y, p.x - p.y) * .5 + .5; }
void axes(vec3 s, out vec3 r, out vec3 u) { r = normalize(cross(vec3(0., 1., 0.) + vec3(0., 0., 1e-3) * step(.999, s.y), s)); if (s.y > .999) r = vec3(1., 0., 0.); u = cross(s, r); }
`
const LEAF = `
float leafAt(vec2 p, float luck) { // a spray of leaves on a card of -1 to 1
  float best = -1.;
  for (int i = 0; i < 9; i++) { float a = float(i) * 2.39996 + luck * 6.28, d = .16 + .62 * sqrt(float(i) / 9.); vec2 c = d * vec2(cos(a), sin(a)), q = p - c; float b = a + luck * 9. + float(i); q = vec2(q.x * cos(b) + q.y * sin(b), -q.x * sin(b) + q.y * cos(b)); best = max(best, 1. - (abs(q.x) / .30 + q.y * q.y / .022)); }
  return best;
}`
const GROW_V = `
layout(location = 0) in vec4 a; layout(location = 1) in vec4 b; layout(location = 2) in vec4 c; // place and shade; direction and leaf (or wood); across the card and luck
uniform vec2 cell; out vec3 n; out vec2 q; out vec4 k; out float depth;
${OCTA}
void main() {
  vec3 s = sideOf((cell + .5) / ${SIDES}.), r, u; axes(s, r, u); vec3 p = a.xyz - vec3(0., .5, 0.);
  n = b.xyz; q = c.xy; k = vec4(a.w, b.w, c.zw); depth = dot(p, s);
  gl_Position = vec4(vec2(dot(p, r), dot(p, u)) / .62, -depth * .8, 1.);
}`
const GROW_F = `
in vec3 n; in vec2 q; in vec4 k; in float depth; layout(location = 0) out vec4 colour; layout(location = 1) out vec4 way; ${LEAF}
void main() { if (k.y > .5 && leafAt(q, k.z) < 0.) discard; vec3 m = normalize(n); colour = vec4(k.x, k.z, k.y, 1.); way = vec4(m * .5 + .5, depth * .5 + .5); }`

const SHEET_V = (body, shadow = false) => `${shadow ? '#define SHADOW' : ''}
${body === LISTED ? 'layout(location = 0) in float nth; layout(location = 1) in vec4 one;' : '#define nth gl_VertexID'}
uniform mat4 turn; uniform vec3 sunTo; uniform vec3 eye; uniform float time; uniform vec2 nearTree; vec2 near_ = vec2(-2., -1.); flat out float shown;
flat out vec4 kind; out vec2 u0, u1, u2; flat out vec3 part, f0, f1, f2; out vec3 rel; flat out vec2 yaw; flat out float base;
${EARTH} ${MAP} ${DICE} ${FIELDS} ${OCTA}
#ifdef SHADOW
/** The shadow: the side that the sun sees, laid on the ground away from it. */
void show(vec2 p, float ground, float tall, float wide, float turned, float look, float luck) {
  float flat_ = length(sunTo.xz), far = min(tall * flat_ / max(sunTo.y, .02), 90.), c = cos(turned), s = sin(turned); vec2 away = -sunTo.xz / flat_, side = vec2(-away.y, away.x), corner = vec2(float(int(nth) & 1) * 2. - 1., float(int(nth) >> 1) * 1.12 - .06);
  vec2 at = p + side * corner.x * wide * .62 + away * corner.y * far; rel = fromEye(at, heightAt(at) + .06, eye); mat3 m = mat3(c, 0., -s, 0., 1., 0., s, 0., c); vec2 e = clamp(floor(placeOf(normalize(sunTo * m)) * ${SIDES}.), vec2(0.), vec2(${SIDES - 1}.));
  u0 = vec2(corner.x * .5 + .5, (corner.y - .5) * flat_ / 1.24 + .5); u1 = u2 = u0; f0 = f1 = f2 = vec3(e, look); part = vec3(1., 0., 0.); kind = vec4(look, luck, tall, length(rel)); yaw = p; base = 0.; shown = 1.; gl_Position = turn * vec4(rel, 1.);
}
#else
void show(vec2 p, float ground, float tall, float wide, float turned, float look, float luck) {
  vec3 at = fromEye(p, ground + tall * .5, eye); float d = length(at); vec3 to = -at / d; float c = cos(turned), s = sin(turned); mat3 m = mat3(c, 0., -s, 0., 1., 0., s, 0., c);
  vec3 local = to * m, scale = vec3(wide, tall, wide); // the sides are chosen as seen from the tree
  vec2 e = placeOf(normalize(local)) * ${SIDES}. - .5; e = clamp(e, vec2(0.), vec2(${SIDES - 1}.) - 1e-3); vec2 i = floor(e), f = e - i; bool low = f.x + f.y < 1.;
  vec2 a = low ? i : i + 1., b = i + vec2(1., 0.), g = i + vec2(0., 1.); part = low ? vec3(1. - f.x - f.y, f.x, f.y) : vec3(f.x + f.y - 1., 1. - f.y, 1. - f.x);
  f0 = vec3(a, look); f1 = vec3(b, look); f2 = vec3(g, look);
  vec3 r = normalize(cross(vec3(0., 1., 1e-4), to)), u = cross(to, r); vec2 corner = vec2(float(int(nth) & 1), float(int(nth) >> 1)) * 2. - 1.;
  vec3 v = r * corner.x * wide * .62 + u * corner.y * mix(tall, wide, abs(to.y)) * .62; v.xz += .014 * tall * smoothstep(-.2, 1., corner.y) * vec2(sin(time * 1.3 + p.x * .05), cos(time * 1.7 + p.y * .06)) * .35;
  rel = at + v; vec3 here = (v * m) / scale, from = local * d / scale, ray = here - from; vec2 uv[3]; vec2 cells[3] = vec2[3](a, b, g);
  for (int k = 0; k < 3; k++) { vec3 n = sideOf((cells[k] + .5) / ${SIDES}.), x, y; axes(n, x, y); vec3 q = from + ray * dot(-from, n) / dot(ray, n); uv[k] = vec2(dot(q, x), dot(q, y)) / .62 * .5 + .5; }
  u0 = uv[0]; u1 = uv[1]; u2 = uv[2]; kind = vec4(look, luck, tall, d); shown = smoothstep(near_.x, mix(near_.x, near_.y, .5), d); yaw = vec2(c, s); base = eye.y + fromEye(p, ground, eye).y; gl_Position = turn * vec4(rel, 1.);
}
#endif
void none() { gl_Position = vec4(2., 2., 2., 1.); u0 = u1 = u2 = vec2(0.); part = f0 = f1 = f2 = rel = vec3(0.); kind = vec4(0.); yaw = vec2(0.); base = shown = 0.; }
${body}`
const NEAR_V = `
layout(location = 0) in vec4 a; layout(location = 1) in vec4 b; layout(location = 2) in vec4 c; layout(location = 3) in vec4 one; uniform mat4 turn; uniform vec3 eye; uniform float time, bush; uniform vec2 nearTree;
out vec3 rel, n; out vec2 q; out vec4 k; flat out vec4 kind; flat out float base; ${EARTH} ${MAP}
void main() {
  float turned = one.w * 40., r = fract(one.w * 7.31); vec2 size = one.z * (bush > .5 ? vec2(13., 9.) : vec2(mix(9., 11.5, r), 11.)); float cs = cos(turned), s = sin(turned); vec3 p = a.xyz * size.xyx;
  p = vec3(cs * p.x + s * p.z, p.y, -s * p.x + cs * p.z); n = vec3(cs * b.x + s * b.z, b.y, -s * b.x + cs * b.z); float h = heightAt(one.xy);
  p.xz += a.y * a.y * size.y * vec2(sin(time * 1.3 + one.x * .05), cos(time * 1.7 + one.y * .06)) * .005; p += b.w * .012 * size.y * a.w * vec3(sin(time * 3.1 + a.x * 40. + a.y * 23.), sin(time * 3.7 + a.z * 37.), cos(time * 2.9 + a.y * 41.)) * .35;
  rel = fromEye(one.xy + p.xz, h + p.y, eye); q = c.xy; k = vec4(a.w, b.w, c.z, a.y); float d = length(fromEye(one.xy, h + size.y * .5, eye)); vec2 e = nearTree * (bush > .5 ? .45 : 1.); kind = vec4(one.w, size.y, 1. - smoothstep(mix(e.x, e.y, .5), e.y, d), 0.); base = eye.y + fromEye(one.xy, h, eye).y; gl_Position = turn * vec4(rel, 1.);
}`
const LISTED = `void main() { float r = fract(one.w * 7.31); bool bush = one.w >= 2.; near_ = nearTree * (bush ? .45 : 1.); show(one.xy, heightAt(one.xy), one.z * (bush ? 9. : 11.), one.z * (bush ? 13. : mix(9., 11.5, r)), one.w * 40., bush ? 3. : r < .55 ? 0. : r < .8 ? 1. : 2., one.w); }`
// Every square of a grid around the eye asks the fields what grows there
const FOUND = `uniform vec4 patch_, ring; ${LANDUSE}
void main() {
  int i = gl_InstanceID & 255; ivec2 c = ivec2(patch_.xy) + ivec2(i & 15, i >> 4); uint h = dice2(c + ivec2(int(ring.x) * 977, 0)); vec2 p = (vec2(c) + .5 + .85 * (vec2(unit(h), unit(again(h))) - .5)) * ring.x;
  float away = distance(vec3(p.x, 0., p.y), vec3(eye.x, 0., eye.z)); if (away > ring.z) { none(); return; }
  vec2 q = bend(p); Field f = fieldAt(q); Use u = useOf(f); float luck = unit(again(h + 1u)), grow = 1. - smoothstep(ring.z * .72, ring.z, away); grow *= smoothstep(ring.w * .72, ring.w, away + 1e-3);
  float size = mix(.75, 1.25, luck), look = 0., wide = 1.; vec2 g2 = min(f.gap.xz, f.gap.yw); float g = min(g2.x, g2.y);
  #ifdef SHADOW
  if (u.trees) { none(); return; }
  #endif
  if (u.trees && ring.y < 2.) { float r = unit(again(f.id + 21u)); look = r < .5 ? (luck < .3 ? 1. : 0.) : r < .8 ? (luck < .5 ? 0. : 1.) : 2.; if (g < 1.) { none(); return; } }
  else {
    // Along the edges: hedges of small bushes, rows of trees, and here and there a tree in a hedge
    if (u.moor > .5) { none(); return; }
    int e = g2.x < g2.y ? (f.gap.x < f.gap.y ? 0 : 1) : (f.gap.z < f.gap.w ? 2 : 3); float k = f.kind[e]; bool hedge = ring.y > 1.5; float reach = ring.x * (hedge ? .55 : .5) + (k < 0. ? 4.2 : 0.);
    if (g > reach || (hedge ? k >= .6 : !(k >= .74 ? luck < .85 : luck < (k < 0. ? .10 : .07)))) { none(); return; }
    float push = (k < 0. ? 4.2 : hedge ? 0. : .6) - g; vec2 n = e == 0 ? vec2(1., 0.) : e == 1 ? vec2(-1., 0.) : e == 2 ? vec2(0., 1.) : vec2(0., -1.);
    vec2 bx = bend(p + vec2(1., 0.)) - q, by = bend(p + vec2(0., 1.)) - q; float det = bx.x * by.y - by.x * bx.y; vec2 t = n * push; p += vec2(by.y * t.x - by.x * t.y, -bx.y * t.x + bx.x * t.y) / det;
    if (hedge) { look = 3.; size *= .22; wide = 1.7; } else size *= .82;
  }
  vec4 fact = factsAt(p); if (fact.x < 6. || fact.y < 1.6 + size * 2. || fact.z > .22 || grow < .02) { none(); return; }
  size *= grow; show(p, heightAt(p) - (1. - grow) * 1.5, size * 11.5 * (look == 1. ? 1.2 : 1.), size * 10.5 * wide * (ring.y > .5 && ring.y < 1.5 ? (u.trees ? 2.1 : 1.3) : 1.), luck * 40., look, luck);
}`

const LIGHT = air => `
${EARTH} ${MAP} ${DICE} ${air} ${HOME} uniform float lampLight;
vec3 leafLight(vec3 at, vec3 rel, vec3 n, float open, float hue, float leafy, vec4 kind, float look, float high, float dark) {
  vec3 to = sunTo.y < -.02 ? moonTo : sunTo, sun = sunAt(at) + moonAt(at) * step(sunTo.y, -.02), v = normalize(rel);
  float facing = max(dot(n, to) * .72 + .28 * to.y + .12, 0.) * smoothstep(.05, .7, open), through_ = pow(max(dot(v, to), 0.), 4.) * open * .8;
  vec3 leaf = look > 1.5 && look < 2.5 ? vec3(.020, .040, .016) : mix(vec3(.030, .058, .018), vec3(.054, .080, .024), hue * .6 + .4 * fract(kind.x * 17.)); leaf = mix(vec3(.075, .060, .045), leaf, leafy); leaf = weathered(leaf * (1. - .5 * lying.x), .94 * smoothstep(-.05, .5, n.y) * smoothstep(.0, .55, open), .15 * fract(kind.x * 5.)); // snow lies on top of the crowns, and under it they are bare and dark
  vec3 light = (sun * dark * (facing + through_ * vec3(1.2, 1.3, .5)) + skyAt(at, normalize(n + vec3(0., .5, 0.))) * (.18 + .82 * open)) / PI;
  light += lampLight * factsAt(at.xz).w * vec3(1., .60, .28) * exp(-high / 4.) * .5 + homeGlow(at, n) * (.3 + .7 * open); return leaf * light;
}
float treeDark(vec3 at, float high, float tall) { float w0; int m = mapFor(at.xz, 0, w0); return smoothstep(3., -1., textureLod(shades, onMap(m, at.xz), 0.).r - high - tall * .3) * shadeAt(at); }
`
const NEAR_F = air => `
in vec3 rel, n; in vec2 q; in vec4 k; flat in vec4 kind; flat in float base; layout(location = 0) out vec4 o; uniform float bush; ${LIGHT(air)} ${LEAF}
void main() {
  float l = k.y > .5 ? leafAt(q, k.z) : 1., soft = max(fwidth(l), .05), alpha = clamp(l / soft + .5, 0., 1.) * kind.z; if (alpha < chance()) discard;
  vec3 at = eye + rel, m = normalize(n); float high = max(at.y - base, 0.), r = fract(kind.x * 7.31), look = bush > .5 ? 3. : r < .55 ? 0. : r < .8 ? 1. : 2.;
  o = laid(leafLight(at, rel, m, k.x, k.z, k.y, kind, look, high, treeDark(at, high, kind.y)) * (.8 + .4 * fract(k.z * 31.)), at);
}`
const SHEET_F = air => `
flat in vec4 kind; flat in float shown; in vec2 u0, u1, u2; flat in vec3 part, f0, f1, f2; in vec3 rel; flat in vec2 yaw; flat in float base; layout(location = 0) out vec4 o;
uniform sampler2DArray book, ways; ${LIGHT(air)}
vec2 inBook(vec2 uv, vec3 f) { return (f.xy + clamp(uv, vec2(.004), vec2(.996))) / ${SIDES}.; }
void main() {
  vec2 a = inBook(u0, f0), b = inBook(u1, f1), g = inBook(u2, f2); vec2 dx = dFdx(u0) / ${SIDES}., dy = dFdy(u0) / ${SIDES}.; float l = kind.x;
  vec4 c = textureGrad(book, vec3(a, l), dx, dy) * part.x + textureGrad(book, vec3(b, l), dx, dy) * part.y + textureGrad(book, vec3(g, l), dx, dy) * part.z;
  // An edge keeps its width of one pixel however large the tree is, and a tiny tree keeps its weight
  float soft = max(abs(dFdx(c.a)) + abs(dFdy(c.a)), .02), alpha = mix(c.a, clamp((c.a - .42) / soft + .5, 0., 1.), smoothstep(.10, .02, length(dx) * 8.)); if (alpha * shown < chance()) discard;
  vec4 w = textureGrad(ways, vec3(a, l), dx, dy) * part.x + textureGrad(ways, vec3(b, l), dx, dy) * part.y + textureGrad(ways, vec3(g, l), dx, dy) * part.z; c.rgb /= max(c.a, .01); w /= max(c.a, .01);
  vec3 n = normalize(w.xyz * 2. - .9999); n = vec3(yaw.x * n.x + yaw.y * n.z, n.y, -yaw.y * n.x + yaw.x * n.z);
  vec3 at = eye + rel; float high = max(at.y - base, 0.);
  o = laid(leafLight(at, rel, n, c.r, c.g, smoothstep(.2, .8, c.b), vec4(kind.y, kind.z, 0., 0.), kind.x, high, treeDark(at, high, kind.z)), at);
}`

const SHADOW_F = air => `
flat in vec4 kind; flat in float shown; in vec2 u0, u1, u2; flat in vec3 part, f0, f1, f2; in vec3 rel; flat in vec2 yaw; flat in float base; layout(location = 0) out vec4 o;
${EARTH} ${MAP} ${DICE} ${air} uniform sampler2DArray book; uniform vec2 treeRing;
void main() {
  float a = textureGrad(book, vec3((f0.xy + clamp(u0, vec2(.004), vec2(.996))) / ${SIDES}., f0.z), dFdx(u0) / ${SIDES}., dFdy(u0) / ${SIDES}.).a, w; int m = mapFor(yaw, 0, w);
  a *= smoothstep(1., -1., textureLod(shades, onMap(m, rel.xz + eye.xz), 0.).r) * worldThere * smoothstep(.02, .07, sunTo.y) * (1. - smoothstep(treeRing.x * .6, treeRing.x, kind.w)) * shadeAt(eye + rel); o = vec4(mix(vec3(1.), vec3(.30, .37, .48), a * .92), 1.);
}`

/** Grows a tree of height 1: branches as thin wedges and leaves as small cards. */
function grow(kind) {
  const roll = dice(kind * 71 + 5), a = [], b = [], c = [], put = (p, shade, n, leaf, q, luck) => { a.push(p[0], p[1], p[2], shade); b.push(n[0], n[1], n[2], leaf); c.push(q[0], q[1], luck, 0) }
  const crown = [ // middle height, half height, half width, and how it narrows
    { y: 0.59, h: 0.40, w: 0.46, blobs: 46, foot: 0.2 }, { y: 0.57, h: 0.43, w: 0.30, blobs: 40, foot: 0.16 }, { y: 0.55, h: 0.45, w: 0.25, blobs: 60, foot: 0.12 }, { y: 0.42, h: 0.5, w: 0.5, blobs: 34, foot: 0 }][kind]
  const blobs = []
  for (let i = 0; i < crown.blobs; i++) {
    const v = 1 - 2 * (i + 0.5) / crown.blobs, t = i * 2.39996 + roll(), r = Math.sqrt(1 - v * v), deep = 0.62 + 0.3 * roll()
    let x = Math.cos(t) * r * crown.w * deep, z = Math.sin(t) * r * crown.w * deep, y = crown.y + v * crown.h * deep
    if (kind === 2) { const up = roll(), wide = (1 - up) ** 0.85; y = 0.14 + up * 0.8; x = Math.cos(t) * crown.w * wide * 0.8; z = Math.sin(t) * crown.w * wide * 0.8 }
    blobs.push([x, y, z, (kind === 2 ? 0.07 + 0.05 * (1 - y) : kind === 1 ? 0.10 : 0.135) * (0.75 + 0.5 * roll())])
  }
  if (kind !== 3) { // the trunk, and a branch to every second cluster
    const wedge = (from, to, r0, r1) => {
      const d = [to[0] - from[0], to[1] - from[1], to[2] - from[2]], l = Math.hypot(...d) || 1, n0 = Math.abs(d[1] / l) > 0.95 ? [1, 0, 0] : [d[2] / l, 0, -d[0] / l], m = Math.hypot(...n0), u = n0.map(v => v / m), w = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]].map(v => v / l)
      for (let i = 0; i < 6; i++) {
        const p = i / 6 * 6.2832, q = (i + 1) / 6 * 6.2832, at = (e, r, t) => e.map((v, k) => v + (u[k] * Math.cos(t) + w[k] * Math.sin(t)) * r), n = t => u.map((v, k) => v * Math.cos(t) + w[k] * Math.sin(t))
        for (const [e, r, t] of [[from, r0, p], [from, r0, q], [to, r1, q], [from, r0, p], [to, r1, q], [to, r1, p]]) put(at(e, r, t), 0.45, n(t), 0, [0, 0], 0)
      }
    }
    wedge([0, -0.02, 0], [0.01, crown.y, 0], kind === 1 ? 0.02 : 0.027, 0.012)
    blobs.forEach((p, i) => { if (i % 2 && kind !== 2) wedge([0, crown.foot + 0.25 * roll(), 0], p, 0.009, 0.002) })
  }
  const each = [46, 44, 30, 60][kind], leaf = [0.030, 0.026, 0.024, 0.045][kind]
  for (const [x, y, z, r] of blobs) for (let i = 0; i < each; i++) {
    const v = 1 - 2 * (i + roll()) / each, t = i * 2.39996 + roll() * 0.8, q = Math.sqrt(1 - v * v), n = [Math.cos(t) * q, v, Math.sin(t) * q], deep = 0.72 + 0.36 * roll()
    const p = [x + n[0] * r * deep, y + n[1] * r * deep * 0.85, z + n[2] * r * deep]
    if (p[1] < 0.01) continue
    // The shade inside: how far out of the whole crown, and out of its own cluster, a leaf sits
    const out = Math.hypot(p[0] / crown.w, (p[1] - crown.y) / crown.h, p[2] / crown.w), shade = Math.min(1, Math.max(0.05, (out - 0.25) * 0.95 + 0.22 * n[1] + 0.12 * (p[1] - crown.y) / crown.h)) * (0.55 + 0.45 * Math.min(1, deep))
    const whole = [p[0] / crown.w, (p[1] - crown.y) / crown.h + 0.25, p[2] / crown.w], l = Math.hypot(...whole) || 1, m = n.map((e, k) => e * 0.6 + whole[k] / l * 0.55 + (roll() - 0.5) * 0.35), ml = Math.hypot(...m), f = m.map(e => e / ml)
    const loose = [roll() - 0.5, roll() - 0.5, roll() - 0.5], g0 = f.map((e, k) => e * 0.42 + loose[k] * 1.7), gl0 = Math.hypot(...g0) || 1, g = g0.map(e => e / gl0), s = [roll() - 0.5, roll() - 0.5, roll() - 0.5], sx = [g[1] * s[2] - g[2] * s[1], g[2] * s[0] - g[0] * s[2], g[0] * s[1] - g[1] * s[0]], sl = Math.hypot(...sx) || 1, ax = sx.map(e => e / sl), ay = [g[1] * ax[2] - g[2] * ax[1], g[2] * ax[0] - g[0] * ax[2], g[0] * ax[1] - g[1] * ax[0]], size = leaf * (0.75 + 0.5 * roll()), luck = roll()
    for (const [i2, j2] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]) put(p.map((e, k) => e + ax[k] * i2 * size + ay[k] * j2 * size), shade, f, 1, [i2, j2], luck)
  }
  return { a: new Float32Array(a), b: new Float32Array(b), c: new Float32Array(c), count: a.length / 4 }
}

export class Trees {
  constructor(gl, air, { page = 1024 } = {}) {
    this.gl = gl
    this.growProgram = program(gl, GROW_V, GROW_F, 'grow')
    this.near = program(gl, NEAR_V, NEAR_F(air), 'near trees'); this.listed = program(gl, SHEET_V(LISTED), SHEET_F(air), 'trees'); this.listedShadow = program(gl, SHEET_V(LISTED, true), SHADOW_F(air), 'tree shadows'); this.foundShadow = program(gl, SHEET_V(FOUND, true), SHADOW_F(air), 'found shadows'); this.found = program(gl, SHEET_V(FOUND), SHEET_F(air), 'trees found')
    this.book = texture(gl, { width: page, deep: KINDS, format: 'rgba8', levels: Math.log2(page / SIDES) - 1, sharp: 2 }); this.ways = texture(gl, { width: page, deep: KINDS, format: 'rgba8', levels: Math.log2(page / SIDES) - 1, sharp: 2 })
    // A value for each corner first, and the list behind it. With the list alone, and with gl.vertexAttrib4f, Firefox on Windows gave the shader nothing but zeros.
    this.array = gl.createVertexArray(); this.none = gl.createVertexArray(); this.buffer = gl.createBuffer(); this.left = [0, 1, 2, 3]; this.grown = []
    gl.bindVertexArray(this.array); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 1, 2, 3]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 1, gl.FLOAT, false, 0, 0)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(1, 1); gl.bindVertexArray(null)
  }
  set(list) { this.list = list; this.some = new Float32Array(list.length); this.dark = new Float32Array(list.length) }
  /** Draws the pages that are still empty. One tree takes a few milliseconds. */
  ready(count = 4) {
    const { gl } = this
    while (this.left.length && count-- > 0) {
      const kind = this.left.shift(), t = grow(kind), page = this.book.width, frame = gl.createFramebuffer(), deep = gl.createRenderbuffer(), array = gl.createVertexArray(), made = []
      const kept = gl.createVertexArray()
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.book.texture, 0, kind); gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, this.ways.texture, 0, kind)
      gl.bindRenderbuffer(gl.RENDERBUFFER, deep); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, page, page); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, deep)
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.depthMask(true); gl.depthFunc(gl.LEQUAL)
      gl.bindVertexArray(array)
      for (const [i, data] of [t.a, t.b, t.c].entries()) { const b = gl.createBuffer(); made.push(b); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 0, 0) }
      this.growProgram.use(); const one = page / SIDES
      for (let j = 0; j < SIDES; j++) for (let i = 0; i < SIDES; i++) { gl.viewport(i * one, j * one, one, one); gl.uniform2f(this.growProgram.at('cell'), i, j); gl.drawArrays(gl.TRIANGLES, 0, t.count) }
      gl.bindVertexArray(kept)
      for (const [i, b] of made.entries()) { gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 0, 0) }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer); gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(3, 1); this.grown[kind] = { array: kept, count: t.count }
      gl.bindVertexArray(null); gl.deleteVertexArray(array); gl.deleteRenderbuffer(deep); gl.deleteFramebuffer(frame)
      if (!this.left.length) { this.book.mips(); this.ways.mips() }
    }
  }
  /** Patches of a grid around the eye that are in the picture. */
  patches(values, planes, cell, far, near, up = 0) {
    const [ex, ey, ez] = values.eye, size = cell * 16, out = []
    if (values.lift > far) return out
    for (let j = Math.floor((ez - far) / size); j <= Math.floor((ez + far) / size); j++) for (let i = Math.floor((ex - far) / size); i <= Math.floor((ex + far) / size); i++) {
      const x = (i + 0.5) * size - ex, z = (j + 0.5) * size - ez, d = Math.hypot(x, z)
      if (d > far + size * 0.75 || d < near * 0.72 - size || planes.some(n => x * n[0] + z * n[2] + (n[1] > 0 ? 400 + values.fall - ey : -20 + values.fall - ey) * n[1] < -(size * 0.8 + up))) continue
      out.push(i * 16, j * 16)
    }
    return out
  }
  /** One draw for each patch of 256: a browser cannot start counting instances elsewhere, so each is told where it is. */
  scatter(program, patches, ring) {
    const { gl } = this
    gl.uniform4fv(program.at('ring'), ring); gl.bindVertexArray(this.none); const at = program.at('patch_')
    for (let i = 0; i < patches.length; i += 2) { gl.uniform4f(at, patches[i], patches[i + 1], 0, 0); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 256) }
    return patches.length * 128
  }
  /** What single trees throw on the ground. Drawn right after it: it only makes darker what is there. */
  shadows(values, view, ring) {
    const { gl, dark } = this; if (values.sunTo[1] < 0.02) return
    const { count, patches } = view.shadows ??= this.searchShadows(values, view.planes, ring)
    const all = { ...values, book: this.book, nearTree: [-2, -1] }
    gl.enable(gl.BLEND); gl.blendFunc(gl.ZERO, gl.SRC_COLOR); gl.depthMask(false); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(-2, -10)
    gl.bindVertexArray(this.array); gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
    if (count) { this.listedShadow.use().set(all); gl.bufferData(gl.ARRAY_BUFFER, dark.subarray(0, count), gl.STREAM_DRAW); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count / 4) }
    this.foundShadow.use().set(all); this.scatter(this.foundShadow, patches, [7.5, 0, ring[0], 0])
    gl.bindVertexArray(null); gl.disable(gl.POLYGON_OFFSET_FILL); gl.depthMask(true); gl.disable(gl.BLEND)
  }
  searchShadows(values, planes, ring) {
    const { list, dark } = this, [ex, ey, ez] = values.eye, y = 20 + values.fall - ey; let count = 0
    for (let i = 0; i < list.length; i += 4) { const x = list[i] - ex, z = list[i + 1] - ez; if (x * x + y * y + z * z > ring[0] ** 2 || !inside(planes, x, y, z, 90)) continue; for (let k = 0; k < 4; k++) dark[count++] = list[i + k] }
    return { count, patches: this.patches(values, planes, 7.5, ring[0], 0, 60) }
  }
  /** Which trees of the list are in the picture, and which squares of the grids. */
  search(values, planes, ring) {
    const { list, some } = this, [ex, ey, ez] = values.eye; let a = 0
    const close = [[], [], [], []], nearTree = values.nearTree
    for (let i = 0; i < list.length; i += 4) {
      const x = list[i] - ex, z = list[i + 1] - ez, y = 20 + values.fall - ey, d = Math.sqrt(x * x + y * y + z * z)
      if (d > ring[0] * 3 || !inside(planes, x, y, z, 40)) continue
      const w = list[i + 3], reach = w >= 2 ? 0.45 : 1
      if (d < nearTree[1] * reach + 4) { const r = w * 7.31 % 1; close[w >= 2 ? 3 : r < 0.55 ? 0 : r < 0.8 ? 1 : 2].push(list[i], list[i + 1], list[i + 2], w) }
      if (d < nearTree[0] * reach - 8) continue
      some[a++] = list[i]; some[a++] = list[i + 1]; some[a++] = list[i + 2] * Math.min(1, (ring[0] * 3 - d) / ring[0] * 1.5); some[a++] = list[i + 3]
    }
    // Rings: single trees, larger ones further out, and hedges close by
    const rings = [[7.5, 0, ring[0], 0], [30, 1, ring[1], ring[0] * 0.9], [3.4, 2, ring[0] * 0.42, 0]].map(one => ({ one, patches: this.patches(values, planes, one[0], one[2], one[3]) }))
    return { count: a, close: close.map(ones => new Float32Array(ones)), rings }
  }
  draw(values, view, ring) {
    const { gl, some } = this, { count: a, close, rings } = view.trees ??= this.search(values, view.planes, ring), all = { ...values, book: this.book, ways: this.ways }; let count = 0
    gl.bindVertexArray(this.array); gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
    if (a) { this.listed.use().set(all); gl.bufferData(gl.ARRAY_BUFFER, some.subarray(0, a), gl.STREAM_DRAW); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, a / 4); count += a / 4 }
    this.near.use().set(all)
    for (const [kind, ones] of close.entries()) if (ones.length && this.grown[kind]) {
      gl.bindVertexArray(this.grown[kind].array); gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer); gl.bufferData(gl.ARRAY_BUFFER, ones, gl.STREAM_DRAW); gl.uniform1f(this.near.at('bush'), kind === 3 ? 1 : 0)
      gl.drawArraysInstanced(gl.TRIANGLES, 0, this.grown[kind].count, ones.length / 4); count += ones.length / 4
    }
    this.found.use().set(all)
    for (const { one, patches } of rings) count += this.scatter(this.found, patches, one)
    gl.bindVertexArray(null)
    return count
  }
}
