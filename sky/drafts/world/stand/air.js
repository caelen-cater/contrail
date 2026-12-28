// A stand-in for the engine: air, sun, moon and sky, good enough to judge the world in. It offers the four functions of
// the common ground and one more, skyIn(direction), the light of the sky from a direction, for what the water mirrors.
// The method is Sébastien Hillaire's ("A Scalable and Production Ready Sky and Atmosphere Rendering Technique", 2020):
// small tables for what the air lets through, for the sky, and for the air between the eye and the land.
import { WHOLE, into, program, texture, whole } from '../draw/gl.js'

const COMMON = `
const float R = 6371e3, TOP = 6471e3, PI = 3.14159265;
uniform float haze;
void dense(float h, out vec3 ray, out float mie, out vec3 lost) {
  float r = exp(-h / 8000.), m = exp(-h / 1100.) * haze, o = max(0., 1. - abs(h - 25e3) / 15e3);
  ray = vec3(5.802, 13.558, 33.1) * 1e-6 * r; mie = 4.0e-6 * m;
  lost = ray + mie * 1.11 + vec3(.65, 1.881, .085) * .85e-6 * o;
}
float toTop(float r, float mu) { return -r * mu + sqrt(max(r * r * (mu * mu - 1.) + TOP * TOP, 0.)); }
bool hits(float r, float mu) { return mu < 0. && r * r * (mu * mu - 1.) + R * R > 0.; }
float toLand(float r, float mu) { return -r * mu - sqrt(max(r * r * (mu * mu - 1.) + R * R, 0.)); }
vec2 placeT(float h, float mu) { float low = -sqrt(max(1. - pow(R / (R + h), 2.), 0.)); return vec2(.5 + .5 * sign(mu - low) * pow(abs(mu - low) / (1. - sign(mu - low) * low), .35), sqrt(clamp(h / 1e5, 0., 1.))); }
`
const THROUGH = `in vec2 spot; out vec4 o; ${COMMON}
void main() {
  float h = spot.y * spot.y * 1e5, low = -sqrt(max(1. - pow(R / (R + h), 2.), 0.)), s = spot.x * 2. - 1.;
  float mu = low + sign(s) * pow(abs(s), 1. / .35) * (1. - sign(s) * low), r = R + h;
  if (s < 0.) { o = vec4(0.); return; }
  float far = toTop(r, mu), d = far / 60.; vec3 sum = vec3(0.);
  for (int i = 0; i < 60; i++) { float t = (float(i) + .5) * d, a = sqrt(r * r + t * t + 2. * r * mu * t); vec3 ray, lost; float mie; dense(max(a - R, 0.), ray, mie, lost); sum += lost * d; }
  o = vec4(exp(-sum), 1.);
}`
const LIGHT = `
uniform sampler2D airT;
vec3 through(vec3 at, vec3 to) { vec3 c = at + vec3(0., R, 0.); float r = length(c), h = max(r - R, 0.), mu = dot(c, to) / r; return texture(airT, placeT(h, mu)).rgb; }
uniform vec3 sunTo, sunLight, moonTo, moonLight; uniform float night;
`
// Light scattered twice and more is nearly the same from everywhere: one number for a height and a sun (Hillaire's third table)
const MANY = `in vec2 spot; out vec4 o; ${COMMON} ${LIGHT}
void main() {
  float mu = spot.x * 2. - 1., h = spot.y * spot.y * 1e5; vec3 to = vec3(sqrt(max(1. - mu * mu, 0.)), mu, 0.), from = vec3(0., h, 0.), sum = vec3(0.), again = vec3(0.);
  for (int i = 0; i < 48; i++) {
    float y = 1. - (float(i) + .5) / 24., a = float(i) * 2.39996; vec3 v = vec3(sqrt(1. - y * y) * cos(a), y, sqrt(1. - y * y) * sin(a));
    float r = R + h; bool land = hits(r, v.y); float far = land ? toLand(r, v.y) : toTop(r, v.y), d = far / 18.; vec3 left = vec3(1.);
    for (int k = 0; k < 18; k++) {
      vec3 at = from + v * (float(k) + .5) * d; float q = length(at + vec3(0., R, 0.)) - R; vec3 ray, lost; float mie; dense(max(q, 0.), ray, mie, lost);
      vec3 step = exp(-lost * d), both = ray + mie, share = (1. - step) / max(lost, 1e-9);
      sum += left * both * through(at, to) * share / (4. * PI); again += left * both * share; left *= step;
    }
    if (land) sum += left * through(from + v * far, to) * max(to.y, 0.) * .2 / PI;
  }
  o = vec4(sum / 48. / (1. - min(again / 48., .95)), 1.);
}`
const WALK = `
uniform sampler2D airMany;
vec4 walk(vec3 from, vec3 v, float far, int steps, bool whole) {
  vec3 sum = vec3(0.), left = vec3(1.);
  float s = dot(v, sunTo), m = dot(v, moonTo), g = .78;
  float pr = 3. / (16. * PI) * (1. + s * s), pm = (1. - g * g) / (4. * PI) / pow(1. + g * g - 2. * g * s, 1.5), qr = 3. / (16. * PI) * (1. + m * m), qm = (1. - g * g) / (4. * PI) / pow(1. + g * g - 2. * g * m, 1.5);
  pm = pm * .82 + .18 * (1. - .04) / (4. * PI) / pow(1.04 - .4 * s, 1.5);
  float t = 0.;
  for (int i = 0; i < steps; i++) {
    float e = (float(i) + 1.) / float(steps); e = whole ? e * e * far : e * far;
    float d = e - t; vec3 at = from + v * (t + d * .45); t = e;
    vec3 c = at + vec3(0., R, 0.); float r = length(c), h = max(r - R, 0.); vec3 ray, lost; float mie; dense(h, ray, mie, lost);
    vec3 step = exp(-lost * d), share = left * (1. - step) / max(lost, 1e-9);
    sum += share * sunLight * (through(at, sunTo) * (ray * pr + mie * pm) + (ray + mie) * texture(airMany, vec2(dot(c, sunTo) / r * .5 + .5, sqrt(h / 1e5))).rgb);
    sum += share * moonLight * (through(at, moonTo) * (ray * qr + mie * qm) + (ray + mie) * texture(airMany, vec2(dot(c, moonTo) / r * .5 + .5, sqrt(h / 1e5))).rgb);
    left *= step;
  }
  return vec4(sum, dot(left, vec3(.3, .5, .2)));
}`
const TURN = `
vec2 placeSky(vec3 v) { float e = asin(clamp(v.y, -1., 1.)) / (.5 * PI); return vec2(atan(v.x, -v.z) / (2. * PI) + .5, .5 + .5 * sign(e) * sqrt(abs(e))); }
vec3 fromSky(vec2 p) { float s = p.y * 2. - 1., e = sign(s) * s * s * .5 * PI, a = (p.x - .5) * 2. * PI; return vec3(cos(e) * sin(a), sin(e), -cos(e) * cos(a)); }
`
const SKY = `in vec2 spot; out vec4 o; ${COMMON} ${LIGHT} ${WALK} ${TURN} uniform vec3 eye;
void main() { vec3 v = fromSky(spot), at = vec3(0., max(length(eye + vec3(0., R, 0.)) - R, 5.), 0.); float r = R + at.y; o = vec4(walk(at, v, hits(r, v.y) ? toLand(r, v.y) : toTop(r, v.y), 40, true).rgb, 1.); }`
const WAY = `in vec2 spot; out vec4 o; ${COMMON} ${LIGHT} ${WALK} uniform vec3 eye; uniform vec4 lens; uniform vec3 ahead, aside, above; uniform float slice;
void main() { vec2 p = spot * 2. - 1.; vec3 v = normalize(ahead + aside * p.x * lens.x + above * p.y * lens.y); o = walk(vec3(0., max(length(eye + vec3(0., R, 0.)) - R, 1.), 0.), v, max(slice * slice * lens.z, 1.), 14, false); }`
// The sky's light on a surface, as nine numbers that say how it depends on where the surface faces (spherical harmonics)
const ROUND = `out vec4 o; uniform sampler2D airSky; ${COMMON} ${TURN}
void main() {
  int k = int(gl_FragCoord.x); vec3 sum = vec3(0.);
  for (int j = 0; j < 24; j++) for (int i = 0; i < 32; i++) {
    float y = (float(j) + .5) / 12. - 1., a = (float(i) + .5) / 16. * PI, q = sqrt(1. - y * y); vec3 v = vec3(q * sin(a), y, -q * cos(a)), l = texture(airSky, placeSky(v)).rgb;
    float b = k == 0 ? .282095 : k == 1 ? .488603 * v.y : k == 2 ? .488603 * v.z : k == 3 ? .488603 * v.x : k == 4 ? 1.092548 * v.x * v.y : k == 5 ? 1.092548 * v.y * v.z : k == 6 ? .315392 * (3. * v.z * v.z - 1.) : k == 7 ? 1.092548 * v.x * v.z : .546274 * (v.x * v.x - v.y * v.y);
    sum += l * b;
  }
  o = vec4(sum * 4. * PI / 768. * (k == 0 ? PI : k < 4 ? 2.094395 : .785398), 1.);
}`

/** What the parts of the world use. */
export const AIR = `${COMMON} ${LIGHT} ${TURN}
uniform sampler2D airSky, airRound, airCloud; uniform sampler3D airWay; uniform vec4 lens; uniform vec3 ahead, aside, above, eye; uniform float exposure, airTime, cloudy;
vec3 sunAt(vec3 at) { return sunLight * through(at, sunTo) * smoothstep(-.012, .004, dot(normalize(at + vec3(0., R, 0.)), sunTo) + sqrt(max(at.y, 0.) * 2. / R)) * exposure; }
vec3 moonAt(vec3 at) { return moonLight * through(at, moonTo) * exposure; }
vec3 glow() { return vec3(.45, .62, 1.) * 4.5e-6; }
vec3 skyAt(vec3 at, vec3 n) {
  vec3 l = .282095 * texelFetch(airRound, ivec2(0, 0), 0).rgb + .488603 * (n.y * texelFetch(airRound, ivec2(1, 0), 0).rgb + n.z * texelFetch(airRound, ivec2(2, 0), 0).rgb + n.x * texelFetch(airRound, ivec2(3, 0), 0).rgb);
  l += 1.092548 * (n.x * n.y * texelFetch(airRound, ivec2(4, 0), 0).rgb + n.y * n.z * texelFetch(airRound, ivec2(5, 0), 0).rgb + n.x * n.z * texelFetch(airRound, ivec2(7, 0), 0).rgb);
  l += .315392 * (3. * n.z * n.z - 1.) * texelFetch(airRound, ivec2(6, 0), 0).rgb + .546274 * (n.x * n.x - n.y * n.y) * texelFetch(airRound, ivec2(8, 0), 0).rgb;
  return (max(l, 0.) + glow() * PI) * exposure;
}
/** A direction as somebody at the eye would name it: there, up is not quite the origin's up. */
vec3 level(vec3 v) { vec3 u = normalize(eye + vec3(0., R, 0.)); return normalize(vec3(v.xz - u.xz * v.y, dot(v, u)).xzy); }
float eyeHigh() { return max(length(eye + vec3(0., R, 0.)) - R, 1.); }
vec3 skyIn(vec3 v) { return (texture(airSky, placeSky(level(v))).rgb + glow()) * exposure; }
vec4 airTo(vec3 at) {
  vec3 v = at - eye; float z = max(dot(v, ahead), 1e-3), d = length(v), s = sqrt(clamp(d / lens.z, 0., 1.)) * 32.;
  vec4 a = texture(airWay, vec3(vec2(dot(v, aside) / lens.x, dot(v, above) / lens.y) / z * .5 + .5, (max(s, 1.) - .5) / 32.));
  if (s < 1.) a = mix(vec4(0., 0., 0., 1.), a, s * s);
  a.rgb += glow() * (1. - a.w); a.rgb *= exposure; return a;
}
float shadeAt(vec3 at) {
  if (sunTo.y < .02 || cloudy <= 0.) return 1.;
  vec2 q = at.xz + sunTo.xz / sunTo.y * (1700. - at.y) * .6 + vec2(9., 4.) * airTime; float n = texture(airCloud, q / 31000.).r * .62 + texture(airCloud, q / 9100. + .37).r * .38;
  return 1. - cloudy * smoothstep(.55, .68, n) * smoothstep(.02, .1, sunTo.y);
}
`

const DRAW = `in vec2 spot; out vec4 o; ${AIR}
uniform sampler2D picture; uniform float stars;
void main() {
  vec3 c = texelFetch(picture, ivec2(gl_FragCoord.xy), 0).rgb;
  c *= 1.5; float l = dot(c, vec3(.25, .65, .1)); // a long shoulder: the sun on the sea is a hundred times as bright as the land
  c = mix(c, l * vec3(.62, .92, 1.45), night * .42 * (1. - smoothstep(.02, .5, l))); // eyes see little colour in the dark
  l = dot(c, vec3(.25, .65, .1)); c = min(mix(c * (1. + l / 400.) / (1. + l), c * (1. + c / 400.) / (1. + c), .62), 1.); // half by brightness, half by colour, so that a red sky stays red c = mix(vec3(dot(c, vec3(.25, .65, .1))), c, 1.2);
  c = max(mix(c, c * c * (3. - 2. * c), .75), 0.);
  c = mix(c * 12.92, 1.055 * pow(max(c, 1e-5), vec3(1. / 2.4)) - .055, step(.0031308, c));
  vec2 g = floor(gl_FragCoord.xy); c += (fract(52.9829189 * fract(dot(g, vec2(.06711056, .00583715)))) - .5) / 255.;
  o = vec4(c, 1.);
}`
const BEHIND = `in vec2 spot; out vec4 o; ${AIR}
float hash(vec3 p) { p = fract(p * .1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
void main() {
  vec2 p = spot * 2. - 1.; vec3 v = normalize(ahead + aside * p.x * lens.x + above * p.y * lens.y); vec3 c = skyIn(v);
  vec3 e = level(v); float high = eyeHigh(), r = R + high; bool land = hits(r, e.y);
  if (!land) {
    vec3 t = texture(airT, placeT(high, e.y)).rgb; float s = length(v - sunTo), m = length(v - moonTo);
    c += sunLight * t * exposure * 14e3 * (1. - smoothstep(.0044, .0049, s)); c += moonLight * t * exposure * 3e3 * (1. - smoothstep(.0043, .0048, m));
    vec3 q = v * 260., f = floor(q), w = fract(q) - .5; float h = hash(f), y = night * exposure * 5e-4 * pow(max(h - .982, 0.) / .018, 4.) * smoothstep(.22, .0, length(w - .3 * (vec3(hash(f + 1.7), hash(f + 9.1), hash(f + 4.3)) - .5)));
    c += y * t * mix(vec3(1., .8, .6), vec3(.7, .85, 1.), hash(f + 3.)) * smoothstep(0., .25, e.y);
  }
  o = vec4(min(c, 6e4), 1.);
}`

/** The tables, and how a part gets at them: `air.source` goes into its shader, `air.values()` into its uniforms. */
export class Air {
  constructor(gl, { haze = 0.9, cloudy = 0 } = {}) {
    Object.assign(this, { gl, haze, cloudy, source: AIR, frames: {} })
    const table = (width, height, more = {}) => texture(gl, { width, height, format: 'rgba16f', ...more })
    this.t = table(256, 64); this.many = table(32, 32); this.sky = table(256, 256); this.round = table(9, 1, { near: true }); this.way = table(32, 32, { deep: 32, volume: true })
    this.cloud = this.noise()
    this.parts = Object.fromEntries(Object.entries({ through: THROUGH, many: MANY, sky: SKY, way: WAY, round: ROUND, behind: BEHIND, draw: DRAW }).map(([k, f]) => [k, program(gl, WHOLE, f, 'air ' + k)]))
    this.fresh = true
  }
  noise() {
    const n = 256, data = new Uint8Array(n * n), h = (i, j, s) => { let v = Math.imul(i + s * 17, 374761393) ^ Math.imul(j, 668265263); v = Math.imul(v ^ (v >>> 13), 1274126177); return ((v ^ (v >>> 16)) >>> 0) / 4294967296 }
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      let sum = 0, size = 0.5
      for (let o = 8; o <= 128; o *= 2) { const u = x / n * o, v = y / n * o, i = Math.floor(u), j = Math.floor(v), s = u - i, t = v - j, a = s * s * (3 - 2 * s), b = t * t * (3 - 2 * t), m = o - 1; sum += size * ((h(i, j, o) * (1 - a) + h((i + 1) & m, j, o) * a) * (1 - b) + (h(i, (j + 1) & m, o) * (1 - a) + h((i + 1) & m, (j + 1) & m, o) * a) * b); size /= 2 }
      data[y * n + x] = sum / 0.97 * 255
    }
    const t = texture(this.gl, { width: n, format: 'r8', data, levels: true, repeat: true })
    t.mips()
    return t
  }
  values(frame) {
    const { camera: c, sun, moon } = frame, tall = Math.tan(c.fov / 2), f = c.forward, u = c.up
    const side = [f[1] * u[2] - f[2] * u[1], f[2] * u[0] - f[0] * u[2], f[0] * u[1] - f[1] * u[0]], l = Math.hypot(...side), aside = side.map(v => v / l)
    const above = [aside[1] * f[2] - aside[2] * f[1], aside[2] * f[0] - aside[0] * f[2], aside[0] * f[1] - aside[1] * f[0]]
    return {
      airT: this.t, airMany: this.many, airSky: this.sky, airRound: this.round, airWay: this.way, airCloud: this.cloud, haze: this.haze, cloudy: this.cloudy, airTime: frame.time,
      sunTo: sun.towards, sunLight: sun.light, moonTo: moon.towards, moonLight: moon.light, night: frame.night, eye: c.position, exposure: c.exposure,
      lens: [tall * frame.size[0] / frame.size[1], tall, 420e3, 0], ahead: f, aside, above,
    }
  }
  /** Fills the tables for this frame. */
  ready(frame) {
    const { gl, frames, parts } = this, v = this.values(frame)
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND)
    if (this.fresh) {
      into(gl, frames, this.t); parts.through.use().set(v); whole(gl)
      into(gl, frames, this.many); parts.many.use().set(v); whole(gl)
      this.fresh = false
    }
    into(gl, frames, this.sky); parts.sky.use().set(v); whole(gl)
    into(gl, frames, this.round); parts.round.use().set(v); whole(gl)
    parts.way.use().set(v)
    for (let i = 0; i < 32; i++) { into(gl, frames, this.way, i); gl.uniform1f(parts.way.at('slice'), (i + 1) / 32); whole(gl) }
  }
  behind(frame) { this.parts.behind.use().set(this.values(frame)); whole(this.gl) }
  finish(frame, picture) { this.parts.draw.use().set({ ...this.values(frame), picture }); whole(this.gl) }
}
