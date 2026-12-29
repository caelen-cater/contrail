// What is behind all weather: the sun, the moon with its face and its phase, the planets, the stars of the Yale catalogue
// in their places and colours, and the Milky Way. Where they stand comes from the almanac, or from whoever makes the moment.
import { flat, into, program, texture, whole, WHOLE } from '../gl.js'
import { almanac } from './almanac.js'
import { BRIGHT } from './bright.js'
import { MOON } from './moon.js'

/** The stars of a winter evening in the north, for a moment that says nothing about them. */
let evening = null
export const starsOf = moment => moment.stars ?? (evening ??= almanac(Date.UTC(2026, 0, 20, 21), 48, 0).stars)

const bytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0))
/** The colour of a star from its index B-V, as light of the same brightness. */
export function tint(index) {
  const T = 4600 * (1 / (0.92 * index + 1.7) + 1 / (0.92 * index + 0.62)), t = Math.min(T, 25000) / 100
  const c = t <= 66 ? [1, 0.39 * Math.log(t) - 0.632, t <= 19 ? 0 : 0.543 * Math.log(t - 10) - 1.196] : [1.293 * (t - 60) ** -0.1332, 1.13 * (t - 60) ** -0.0755, 1]
  const l = c.map(v => Math.min(1, Math.max(0, v)) ** 2.2), bright = 0.21 * l[0] + 0.72 * l[1] + 0.07 * l[2]
  return l.map(v => v / bright)
}

// The Milky Way along the galaxy's own equator: its light with the great clouds of stars, and the dust that lies before them.
const MILKY = `
in vec2 uv; layout(location = 0) out vec4 ink;
float hash(ivec2 p) { uvec2 q = uvec2(p) * uvec2(1597334673u, 3812015801u); uint n = (q.x ^ q.y) * 1597334673u; n ^= n >> 15; n *= 2246822519u; n ^= n >> 13; return float(n >> 8) / 16777216.0; }
float value(vec2 p, int round_) { vec2 i = floor(p), f = p - i; f = f * f * (3.0 - 2.0 * f); ivec2 a = ivec2(i); 
  #define AT(I, J) hash(ivec2(((a.x + I) % round_ + round_) % round_, a.y + J + round_ * 7))
  return mix(mix(AT(0, 0), AT(1, 0), f.x), mix(AT(0, 1), AT(1, 1), f.x), f.y); }
float hills(vec2 p, int n, int many) { float s = 0.0, w = 0.5, all = 0.0; for (int i = 0; i < many; i++) { s += w * value(p * vec2(1.0, 1.0) * float(n) / 360.0, n); all += w; w *= 0.55; n *= 2; p.y += 31.0; } return s / all; }
float spot(vec2 at, float l, float b, float wide, float tall) { vec2 d = vec2(mod(at.x - l + 540.0, 360.0) - 180.0, at.y - b) / vec2(wide, tall); return exp(-dot(d, d)); }
void main() {
  vec2 at = vec2((uv.x - 0.5) * 360.0, (uv.y - 0.5) * 110.0); float n = hills(at * vec2(1.0, 1.6), 24, 7), m = hills(at + 77.0, 12, 5), fine = hills(at * vec2(1.0, 1.3) + 9.0, 72, 5);
  // How bright it is along the way, every 20 degrees from the middle of the galaxy towards Cygnus and round.
  float along[18] = float[18](1.0, 0.86, 0.60, 0.52, 0.62, 0.44, 0.33, 0.27, 0.21, 0.18, 0.19, 0.22, 0.27, 0.34, 0.62, 0.60, 0.72, 0.92);
  float s = mod(at.x + 360.0, 360.0) / 20.0; int i = int(s); float share = fract(s); share = share * share * (3.0 - 2.0 * share); float base = mix(along[i % 18], along[(i + 1) % 18], share);
  float wide = 5.2 + 3.5 * spot(at, 0.0, at.y, 16.0, 1.0) + 2.5 * spot(at, 180.0, at.y, 60.0, 1.0), off = at.y + 1.2 + 3.0 * (m - 0.5);
  float light = base * (0.55 * exp(-off * off / (wide * wide)) + 0.45 * exp(-abs(off) / (wide * 1.35))) * (0.25 + 1.5 * n * n + 0.7 * fine * n);
  light += 0.55 * spot(at, 3.0, -3.5, 7.0, 4.0) + 0.30 * spot(at, 27.0, -2.5, 5.0, 3.0) + 0.20 * spot(at, 77.0, 0.5, 8.0, 4.0) + 0.42 * spot(at, 287.0, -0.6, 5.0, 2.4) + 0.12 * spot(at, 335.0, -1.0, 9.0, 4.0);
  // The great rift from the middle to Cygnus, and single dark clouds.
  float lane = 2.4 + 2.2 * sin(at.x * 0.045 + 0.4) + 3.4 * (m - 0.5), rift = exp(-pow(abs(at.y - lane) / (2.7 + 2.2 * n), 2.0)) * smoothstep(-28.0, -4.0, at.x) * (1.0 - smoothstep(66.0, 92.0, at.x));
  float dust = rift * (0.7 + 1.5 * (n - 0.4) + 0.8 * (fine - 0.5)) + 0.8 * spot(at, 303.0, -0.8, 3.6, 2.6) + 0.55 * spot(at, 0.5, 4.5, 6.0, 1.6) + 0.5 * spot(at, 353.0, 15.0, 6.0, 4.0) + 0.6 * spot(at, 29.0, 5.0, 9.0, 3.4) + 0.35 * spot(at, 92.0, 2.0, 7.0, 4.0) + 0.3 * spot(at, 169.0, -14.0, 9.0, 5.0);
  dust += (1.1 * smoothstep(0.50, 0.78, hills(at + 191.0, 18, 7)) + 0.6 * smoothstep(0.50, 0.75, hills(at * vec2(1.0, 1.7) + 57.0, 60, 5))) * exp(-pow(abs(at.y - 1.0), 2.0) / 46.0);
  light *= exp(-1.9 * clamp(dust, 0.0, 1.6));
  light += 0.34 * spot(at, 280.5, -32.9, 3.4, 2.6) * (0.6 + 0.8 * n) + 0.16 * spot(at, 302.8, -44.3, 1.8, 1.7) + 0.05 * spot(at, 121.2, -21.6, 1.2, 0.5);
  ink = vec4(sqrt(clamp(light * 0.72, 0.0, 1.0)), clamp(0.35 + 0.65 * spot(at, 0.0, -2.0, 45.0, 14.0), 0.0, 1.0), 0.0, 1.0);
}`

export const HEAVEN = `
uniform sampler2D moonMap, milky; uniform mat3 starsTurn; uniform vec3 moonNorth; // starsTurn: from the sky of the year 2000 to the scene
const mat3 GALAXY = mat3(-0.0548756, 0.4941094, -0.8676661, -0.8734371, -0.4448296, -0.1980764, -0.4838350, 0.7469822, 0.4559838); // from there to the galaxy's own longitude and latitude
vec3 milkyTo(vec3 ray) {
  vec3 g = GALAXY * (ray * starsTurn); vec2 at = vec2(atan(g.y, g.x) / 6.2831853 + 0.5, asin(clamp(g.z, -1.0, 1.0)) * 57.29578 / 110.0 + 0.5);
  if (at.y < 0.0 || at.y > 1.0) return vec3(0.0);
  vec4 m = textureLod(milky, at, 0.0); return m.r * m.r * mix(vec3(0.62, 0.78, 1.0), vec3(1.0, 0.86, 0.68), m.g) * smoothstep(0.0, 0.08, at.y) * smoothstep(1.0, 0.92, at.y);
}
/** The sun, the moon and the Milky Way in a direction from the eye. \`pixel\` is how wide one is, in radians. The stars are points: Heaven draws them. */
vec3 heavenTo(vec3 ray, float pixel) {
  vec3 far = through(eyeUp.w * 1e-3, dot(ray, eyeUp.xyz)), sum = vec3(0.0);
  float sun = length(ray - sunTo); sum += (1.0 - smoothstep(0.00465 - pixel, 0.00465 + pixel, sun)) * far * sunLight * exposure * 40.0;
  if (night > 0.0) sum += milkyTo(ray) * far * 3.6e-4 * exposure * night;
  // The moon is drawn twice as wide as it is, because that is how large it seems.
  const float SIZE = 0.0095; float moon = length(ray - moonTo);
  if (moonLight.g > 0.0 && moon < SIZE * 1.2) {
    vec3 up = normalize(moonNorth - moonTo * dot(moonNorth, moonTo)), side = cross(moonTo, up); vec2 at = vec2(dot(ray, side), dot(ray, up)) / SIZE; float r = length(at), z = sqrt(max(0.0, 1.0 - r * r));
    float rim = 1.0 - smoothstep(1.0 - 0.9 * pixel / SIZE, 1.0 + 0.6 * pixel / SIZE, r), face = pow(textureLod(moonMap, at * vec2(0.5, -0.5) + 0.5, 0.0).r, 1.5) * 1.9;
    // Dust shines back the way the light came, so a full moon is as bright at its rim as in the middle.
    float sunUp = dot(side * at.x + up * at.y - moonTo * z, sunTo), lit = 2.0 * max(sunUp, 0.0) / (max(sunUp, 0.0) + z + 0.03) * smoothstep(-0.01, 0.10, sunUp), bright = exposure * 0.75;
    sum += far * face * rim * (vec3(1.0, 0.95, 0.86) * lit * bright / (1.0 + bright / 2.6) + vec3(0.62, 0.78, 1.0) * 0.012 * min(bright, 1.0) * night);
  }
  return sum;
}
`

// One star is a rectangle a few pixels wide. A faint one is a point, a bright one grows a little, as it does for the eye.
const STAR = air => `${air}
layout(location = 0) in vec4 where; layout(location = 1) in vec4 what; // where it stands and how bright it is, its colour and how much it twinkles
uniform mat3 starsTurn; uniform vec2 full; uniform float clock, larger, small; uniform sampler2D worldFar, veilsAbove; uniform float veilsThere;
out vec2 off; flat out vec4 light;
void main() {
  vec3 to = starsTurn * where.xyz; vec2 at = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0; float h = eyeUp.w * 1e-3, mu = dot(to, eyeUp.xyz);
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0); off = vec2(0.0); light = vec4(0.0);
  vec4 clip = toClip * vec4(to, 0.0); if (clip.w <= 0.0 || mu < edgeOf(h) || textureLod(worldFar, clip.xy / clip.w * 0.5 + 0.5, 0.0).b < 3900.0) return;
  float flux = pow(10.0, -0.4 * where.w), low = 1.0 - smoothstep(0.0, 0.75, mu), space = smoothstep(5e4, 2e5, eyeUp.w), size = larger * (0.72 + 0.62 * smoothstep(3.0, -1.5, where.w)) * mix(1.0, 1.3, space);
  // Unsteady air makes them glimmer, most of all the low ones.
  float glimmer = 1.0 + what.a * (0.05 + 0.30 * low * low) * sin(clock * (5.0 + 7.0 * fract(where.x * 917.0)) + where.y * 311.0) * sin(clock * (2.1 + 3.0 * fract(where.z * 733.0)) + where.x * 577.0) * (1.0 - smoothstep(2e3, 9e3, eyeUp.w));
  float shown = pow(flux, mix(0.72, 0.6, space)) * mix(2.4, 5.5, space) * small * mix(exposure, max(exposure, 140.0), smoothstep(5e4, 2e5, eyeUp.w)) / 150.0 / (size * size) * larger * larger;
  light = vec4(mix(vec3(1.0), what.rgb, 0.85) * through(h, mu) * shown * glimmer * night * (1.0 - textureLod(cloudsLight, clip.xy / clip.w * 0.5 + 0.5, 0.0).a) * (1.0 - veilsThere * textureLod(veilsAbove, clip.xy / clip.w * 0.5 + 0.5, 0.0).a), 1.0); off = at * 3.0;
  gl_Position = vec4(clip.xy / clip.w + at * 3.0 * size * 2.0 / full, 0.0, 1.0);
}`
const POINT = `in vec2 off; flat in vec4 light; layout(location = 0) out vec4 ink; void main() { ink = vec4(light.rgb * exp(-dot(off, off)), 0.0); }`

export function makeHeaven(gl, air) {
  const moonMap = texture(gl, { width: 96, format: 'r8', data: bytes(MOON) }), milky = texture(gl, { width: 1024, height: 320, format: 'rg8', wrap: 'around' }), weave = program(gl, WHOLE, MILKY, 'milky way'), stars = program(gl, STAR(air.source), POINT, 'stars')
  const raw = bytes(BRIGHT), view = new DataView(raw.buffer), many = raw.length / 6, PLANETS = 5, data = new Float32Array((many + PLANETS) * 8), shape = gl.createVertexArray(), points = gl.createBuffer()
  for (let i = 0; i < many; i++) {
    const a = view.getUint16(i * 6, true) / 65536 * 2 * Math.PI, d = (view.getUint16(i * 6 + 2, true) / 65535 - 0.5) * Math.PI
    data.set([Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d), raw[i * 6 + 4] * 0.04 - 1.6, ...tint(raw[i * 6 + 5] * 0.01 - 0.4), 1], (i + PLANETS) * 8)
  }
  gl.bindVertexArray(shape); gl.bindBuffer(gl.ARRAY_BUFFER, points); gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW)
  for (const i of [0, 1]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, 16 * i); gl.vertexAttribDivisor(i, 1) }
  gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null)
  return {
    values: { moonMap, milky },
    make() { flat(gl); into(gl, milky); weave.use(); whole(gl); weave.forget() },
    /** Adds the stars and the planets to what is bound: when clouds and land lie over the sky already, before the aircraft. */
    draw(values, { time, night, planets = [] }) {
      if (!(night > 0)) return
      // Planets go the same way as the stars, so they are turned back into the sky of the year 2000 first.
      const m = values.starsTurn, first = new Float32Array(PLANETS * 8)
      planets.slice(0, PLANETS).forEach(({ towards: t, bright, colour }, i) => first.set([t[0] * m[0] + t[1] * m[1] + t[2] * m[2], t[0] * m[3] + t[1] * m[4] + t[2] * m[5], t[0] * m[6] + t[1] * m[7] + t[2] * m[8], bright, ...tint(colour), 0], i * 8))
      const from = PLANETS - Math.min(PLANETS, planets.length)
      gl.bindBuffer(gl.ARRAY_BUFFER, points); if (planets.length) gl.bufferSubData(gl.ARRAY_BUFFER, from * 32, first.subarray(0, (PLANETS - from) * 8)); gl.bindBuffer(gl.ARRAY_BUFFER, null)
      flat(gl, 'added'); stars.use().set({ ...values, clock: time % 3600, larger: Math.max(1, values.full[1] / 1080), small: Math.min(1, values.full[1] / 800) }); gl.bindVertexArray(shape)
      for (const i of [0, 1]) { gl.bindBuffer(gl.ARRAY_BUFFER, points); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, 16 * i + from * 32) }
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, many + PLANETS - from); gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null); flat(gl)
    },
  }
}
