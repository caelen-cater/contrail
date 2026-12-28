// A stand-in for the engine: enough of an atmosphere, a sea, a sun, a moon and stars to judge the aircraft and its
// trail by. The engine that takes them brings its own, with the same four functions.
//   sunAt(at)          light of the sun (or of the moon at night) that arrives there, on a surface that faces it
//   skyAt(at, normal)  how bright a white, matt surface with this normal is in the light of everything but the sun
//   airTo(at)          light that the air adds on the way from there to the camera, and what is left of what is behind it
//   shadeAt(at)        1, the stand-in has no clouds that throw shadows up here
//   skyTo(at, way)     how bright the surroundings are in a direction, for what is polished (an engine may leave it out)
// Light is in the unit of `sun.light`; a white, matt surface that faces the sun is sun.light / pi bright.
import { HEAD, WHOLE, program, target } from '../gl.js'

const PHYSICS = `
const float EARTH = 6371000., TOP = 90000.;
const vec3 RAYLEIGH = vec3(5.802e-6, 13.558e-6, 33.1e-6), OZONE = vec3(.65e-6, 1.881e-6, .085e-6);
const float HAZE = 3.6e-6, HAZE_LOST = 4.e-6;
float high(vec3 p) { return p.y + dot(p.xz, p.xz) / (2. * EARTH); }
vec3 plumb(vec3 p) { return normalize(vec3(p.x / EARTH, 1., p.z / EARTH)); }
vec3 thick(float h) { return vec3(exp(-h / 8000.), exp(-h / 1200.), max(0., 1. - abs(h - 25000.) / 15000.)); }
vec3 lost(float h) { vec3 d = thick(h); return RAYLEIGH * d.x + HAZE_LOST * d.y + OZONE * d.z; }
// how far along a way the sea is (x, below 0 if it is not met) and the end of the air (y)
vec2 ends(vec3 p, vec3 way) {
  float a = dot(way.xz, way.xz) / (2. * EARTH), b = way.y + dot(p.xz, way.xz) / EARTH, h = max(high(p), 1.);
  float under = b * b - 4. * a * h, over = 2. * (TOP - h) / (b + sqrt(max(0., b * b + 4. * a * (TOP - h))) + 1e-9);
  float sea = b < 0. && under > 0. ? 2. * h / (-b + sqrt(under)) : -1.;
  return vec2(sea, over);
}
vec2 toLeft(float h, float up) {
  float n = up + sqrt(2. * max(h, 0.) / EARTH);
  return vec2(.5 + .5 * sign(n) * sqrt(min(1., abs(n) / 1.06)), sqrt(clamp(h / TOP, 0., 1.)));
}
`
const LEFT = `${HEAD}
in vec2 at; out vec4 left;
${PHYSICS}
void main() {
  float h = at.y * at.y * TOP, n = (at.x - .5) * 2.; n = sign(n) * n * n * 1.06;
  float up = clamp(n - sqrt(2. * h / EARTH), -1., 1.);
  vec3 p = vec3(0., h, 0.), way = vec3(sqrt(1. - up * up), up, 0.);
  float far = ends(p, way).y, step_ = 0., was = 0.; vec3 deep = vec3(0.);
  for (int i = 0; i < 60; i++) {
    float f = (float(i) + 1.) / 60., t = far * f * f;
    deep += lost(max(0., high(p + way * (was + t) * .5))) * (t - was); was = t;
  }
  left = vec4(exp(-deep) * smoothstep(-.0055, .0045, n), 1.);
}`

const SKY = `
uniform sampler2D standLeft, standAround, standSoft;
uniform vec3 standSun, standLight, standEye;
vec3 leftOf(vec3 p) { return textureLod(standLeft, toLeft(high(p), dot(plumb(p), standSun)), 0.).rgb; }
vec2 toAround(vec3 way) {
  float dip = -sqrt(2. * max(standEye.y, 1.) / EARTH), l = way.y - dip;
  return vec2(atan(way.z, way.x) / 6.2831853, .5 + .5 * sign(l) * sqrt(abs(l) / 1.1));
}
`
const LIGHTS = `
float hg(float c, float g) { return (1. - g * g) / (12.566 * pow(max(1e-4, 1. + g * g - 2. * g * c), 1.5)); }
// the air between two places on a way: what it adds, and what it leaves
void airOn(vec3 from, vec3 way, float far, out vec3 added, out vec3 leaves) {
  float c = dot(way, standSun), was = 0.;
  float mie = hg(c, .78) * .85 + hg(c, .3) * .15, ray = .0596831 * (1. + c * c);
  added = vec3(0.); leaves = vec3(1.);
  const int N = 40;
  for (int i = 0; i < N; i++) {
    float f = (float(i) + 1.) / float(N), t = far * f * f;
    vec3 p = from + way * (was + t) * .5; float dt = t - was; was = t;
    vec3 d = thick(max(0., high(p))), sun = leftOf(p), s = RAYLEIGH * d.x, one = exp(-lost(max(0., high(p))) * dt);
    float day = smoothstep(-.12, .3, dot(plumb(p), standSun));
    vec3 more = s * sun * ray + HAZE * d.y * (sun * mie + day * .035), often = s * (sqrt(sun) * .3 + .7 * day) * .06;
    // light that was thrown about more than once has lost less of its blue on the way
    added += (leaves * more + pow(leaves, vec3(.45)) * often) * standLight * dt * (.5 + .5 * one); leaves *= one;
  }
}
`
const SEA = `
// the sea far below: deep blue, the sky mirrored in it and the broad glitter of the sun on its waves
vec3 seaAt(vec3 p, vec3 way) {
  vec3 up = plumb(p), sun = leftOf(p + up * 5.) * standLight;
  float v = max(.02, -dot(way, up)), F = .02 + .98 * pow(1. - v, 5.) * .55;
  vec3 half_ = normalize(standSun - way); float n = max(.05, dot(half_, up)), t2 = 1. / (n * n) - 1., rough = .05;
  float glitter = exp(-t2 / rough) / (3.1416 * rough) / (4. * v * pow(n, 4.)) * (.02 + .98 * pow(1. - max(0., dot(half_, -way)), 5.));
  float day = smoothstep(-.1, .35, dot(up, standSun));
  vec3 above = standLight * vec3(.035, .075, .16) * day;
  return sun * glitter * .4 + F * above + standLight * vec3(.0012, .0042, .0085) * max(0., dot(up, standSun) * .8 + .1 * day);
}
`
const AROUND = `${HEAD}
in vec2 at; out vec4 seen;
${PHYSICS}${SKY}${LIGHTS}${SEA}
void main() {
  float a = at.x * 6.2831853, l = (at.y - .5) * 2.; l = sign(l) * l * l * 1.1 - sqrt(2. * max(standEye.y, 1.) / EARTH);
  l = clamp(l, -1., 1.);
  vec3 way = vec3(cos(a) * sqrt(1. - l * l), l, sin(a) * sqrt(1. - l * l)), added, leaves;
  vec3 eye = vec3(0., standEye.y, 0.); vec2 end = ends(eye, way);
  airOn(eye, way, end.x > 0. ? end.x : end.y, added, leaves);
  seen = vec4(added, dot(leaves, vec3(.33333)));
}`
// what a white, matt surface sees of all that, by its normal
const SOFT = `${HEAD}
in vec2 at; out vec4 seen;
${PHYSICS}${SKY}${LIGHTS}${SEA}
void main() {
  float a = at.x * 6.2831853, y = at.y * 2. - 1.; vec3 n = vec3(cos(a) * sqrt(1. - y * y), y, sin(a) * sqrt(1. - y * y));
  vec3 sum = vec3(0.), eye = vec3(0., standEye.y, 0.); float all = 0.;
  for (int i = 0; i < 220; i++) {
    float z = 1. - (float(i) + .5) / 110., f = float(i) * 2.3999632; vec3 way = vec3(cos(f) * sqrt(1. - z * z), z, sin(f) * sqrt(1. - z * z));
    float w = max(0., dot(n, way)); if (w <= 0.) continue;
    vec4 air = textureLod(standAround, toAround(way), 0.); vec2 end = ends(eye, way);
    sum += w * (min(air.rgb, standLight * .1) + (end.x > 0. ? air.w * min(seaAt(eye + way * end.x, way), standLight * .06) : vec3(0.))); all += w;
  }
  seen = vec4(sum / all, 1.);
}`

/** The GLSL that every part gets, and what it needs. */
export const AIR = `
${PHYSICS}${SKY}
uniform vec4 standDull; uniform float standDim;         // an overcast sky: its light, how far one sees; and how much of all this there is
vec3 sunAt(vec3 at) { return leftOf(at) * standLight * (1. - standDim); }
float shadeAt(vec3 at) { return 1.; }
vec3 skyAt(vec3 at, vec3 normal) {
  if (standDim > .5) return standDull.rgb * mix(.16, .85, normal.y * .5 + .5);
  return textureLod(standSoft, vec2(atan(normal.z, normal.x) / 6.2831853, normal.y * .5 + .5), 0.).rgb;
}
vec4 airTo(vec3 at) {
  vec3 to = at - standEye; float far = length(to); vec3 way = to / max(far, 1e-3);
  if (standDim > .5) { float left = exp(-far / standDull.w); return vec4(standDull.rgb * .62 * (1. - left), left); }
  float a = standEye.y, b = high(at), between = abs(b - a) < 50. ? exp(-(a + b) * .5 / 8000.) : 8000. * (exp(-a / 8000.) - exp(-b / 8000.)) / (b - a);
  float hazy = abs(b - a) < 50. ? exp(-(a + b) * .5 / 1200.) : 1200. * (exp(-a / 1200.) - exp(-b / 1200.)) / (b - a);
  vec3 left = exp(-far * (RAYLEIGH * between + HAZE_LOST * hazy));
  vec4 all = textureLod(standAround, toAround(way), 0.);
  float grey = dot(left, vec3(.33333));
  return vec4(all.rgb * clamp((1. - left) / max(1. - all.w, .02), 0., 1.), grey);
}
vec3 skyTo(vec3 at, vec3 way) {
  vec4 air = textureLod(standAround, toAround(way), 0.); vec2 end = ends(at, way);
  if (end.x < 0.) return air.rgb;
  vec3 sea = at + way * end.x, up = plumb(sea);
  return air.rgb + air.w * standLight * leftOf(sea + up * 5.) * vec3(.0016, .005, .0098);
}
`
// a field of small clouds far below, painted flat: only there to show how fast one flies
const FIELD = `
uniform sampler3D standGrain; uniform vec2 standField;
float heaps(vec2 p, float wide) {
  p += standField;
  float l = log2(wide / 9000. * 128.);
  float n = textureLod(standGrain, vec3(p / 9000., .31), max(0., l)).x * .5 + textureLod(standGrain, vec3(p.yx / 2300. + .4, .77), max(0., l + 1.97)).x * .32 + textureLod(standGrain, vec3(p / 640., .12), max(0., l + 3.8)).x * .16;
  return n + (textureLod(standGrain, vec3(p / 52000., .63), max(0., l - 2.5)).z - .5) * 1.15;
}
vec4 field(vec3 way) {
  vec3 low = standEye - vec3(0., 1400., 0.); if (low.y < 100.) return vec4(0.);
  float far = ends(low, way).x; if (far < 0.) return vec4(0.);
  vec3 p = standEye + way * far; float wide = far * standPixel / max(.12, sqrt(-way.y)), n = heaps(p.xz, wide), a = smoothstep(.60, .76, n);
  if (a <= 0.) return vec4(0.);
  vec2 s = standSun.xz / max(standSun.y, .25) * 170.; float shade = clamp(.62 + (n - heaps(p.xz + s, wide)) * 2.6, .25, 1.);
  vec3 c = sunAt(p) / 3.1416 * .8 * shade + skyAt(p, vec3(0., 1., 0.)) * .8; vec4 air = airTo(p);
  return vec4(c * air.w + air.rgb, 1.) * a;
}
`
const BEHIND = `${HEAD}
in vec2 at; out vec4 seen;
uniform vec3 standWay[4]; uniform float standNight, standPixel; uniform vec4 standDisc;
${AIR}${LIGHTS}${SEA}${FIELD}
uvec3 pcg(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v; }
vec3 stars(vec3 way) {
  vec3 sum = vec3(0.);
  for (int k = 0; k < 2; k++) {
    float grid = k == 0 ? 90. : 210.; vec3 a = abs(way); int side = a.x > a.y && a.x > a.z ? 0 : a.y > a.z ? 1 : 2;
    vec3 w = side == 0 ? way.yzx : side == 1 ? way.zxy : way; vec2 uv = w.xy / abs(w.z) * grid, cell = floor(uv);
    vec3 r = vec3(pcg(uvec3(ivec3(ivec2(cell) + 5000, side * 2 + int(w.z > 0.) + k * 8)))) / 4294967295.;
    vec2 off = (uv - cell - .2 - .6 * r.xy) / grid; float d = length(off) / (1. + dot(w.xy, w.xy) / (w.z * w.z));
    float bright = pow(r.z, k == 0 ? 26. : 14.) * (k == 0 ? 1. : .16), size = max(standPixel * .75, .0004);
    sum += bright * exp(-d * d / (size * size)) * mix(vec3(1., .82, .66), vec3(.75, .85, 1.), fract(r.x * 37.)) * min(1., pow(.0011 / size, 2.));
  }
  return sum;
}
float wavy(float x, float s) { float y = 0., a = 1.; for (int i = 0; i < 6; i++) { y += a * sin(x + s * 1.7 + 2. * sin(x * .37 + s)); x = x * 2.13 + 1.3; a *= .47; } return y; }
// a grey day over low hills, one behind the other
vec3 dull(vec3 way) {
  float a = atan(way.x, -way.z), y = way.y / length(way.xz);
  vec3 c = standDull.rgb * mix(.62, 1., smoothstep(0., .7, way.y)) * (1. + .05 * wavy(a * 2.6 + way.y * 3., 3.) * smoothstep(0., .3, way.y));
  for (int i = 0; i < 6; i++) {
    float far = 6500. * pow(.5, float(i)), rise = i == 0 ? 400. : i == 1 ? 235. : i == 2 ? 104. : i == 3 ? 40. : i == 4 ? 9. : -5., top = (rise + (30. * pow(.62, float(i))) * wavy(a * (1.3 + far / 1500.), float(i) * 4.1) + .8 * wavy(a * far * .09, float(i)) + .5 * wavy(a * far * .7, float(i) + 9.)) / far;
    vec3 land = standDull.rgb * vec3(.022, .030, .030); float left = exp(-far / standDull.w), cover = smoothstep(-standPixel, standPixel, top - y);
    c = mix(c, land * left + standDull.rgb * .62 * (1. - left), cover);
    if (i > 1 && i < 5) {                                 // a few windows, so that there is something for the weather to pass in front of
      vec2 g = vec2(a, y - top * .5) * far / vec2(26., 7.), cell = floor(g), r = fract(sin(vec2(dot(cell, vec2(127.1, 311.7)), dot(cell, vec2(269.5, 183.3)))) * 43758.5);
      if (r.x > .955 && abs(cell.y) < 2.) { float d = length((fract(g) - .3 - .4 * r.yx) * vec2(26., 7.)) / far / max(standPixel, .0006); c += cover * left * vec3(1.6, .78, .3) * standDisc.w * (exp(-d * d * .5) + .02 / (1. + d * d * .15)); }
    }
  }
  float near = 2. / max(-y, 1e-4), left = exp(-near / standDull.w);
  return mix(c, standDull.rgb * vec3(.02, .026, .024) * left + standDull.rgb * .62 * (1. - left), smoothstep(-.004, -.05, y));
}
void main() {
  vec3 way = normalize(mix(mix(standWay[0], standWay[1], at.x), mix(standWay[2], standWay[3], at.x), at.y));
  if (standDim > .5) { seen = vec4(dull(way), 1.); return; }
  vec4 air = textureLod(standAround, toAround(way), 0.); vec2 end = ends(standEye, way);
  vec3 c = air.rgb;
  if (end.x > 0.) { c += air.w * seaAt(standEye + way * end.x, way); vec4 f = field(way); c = c * (1. - f.a) + f.rgb; }
  else {
    c += stars(way) * standNight * air.w * standDisc.y;
    float off = acos(clamp(dot(way, standSun), -1., 1.));
    c += leftOf(standEye) * standLight * (standDisc.x * smoothstep(.0047, .0045, off) + standDisc.z * (exp(-off * 45.) * .5 + exp(-off * 11.) * .035));
  }
  seen = vec4(c, 1.);
}`

export function makeAir(gl, grain) {
  const left = target(gl, [gl.RGBA16F]).size(256, 64), around = target(gl, [gl.RGBA16F], { wrap: gl.REPEAT }).size(192, 160), soft = target(gl, [gl.RGBA16F], { wrap: gl.REPEAT }).size(48, 24)
  const toLeft = program(gl, WHOLE, LEFT), toAround = program(gl, WHOLE, AROUND), toSoft = program(gl, WHOLE, SOFT), behind = program(gl, WHOLE, BEHIND)
  left.bind(); toLeft.use().whole()
  let last = ''
  return {
    glsl: AIR,
    /** What the four functions need to know of this frame. */
    values(frame) {
      const lit = frame.sun.light[0] + frame.sun.light[1] > frame.moon.light[0] + frame.moon.light[1] ? frame.sun : frame.moon
      return { standLeft: left.textures[0], standAround: around.textures[0], standSoft: soft.textures[0], standSun: lit.towards, standLight: lit.light, standEye: frame.camera.position, standDull: frame.dull?.slice(0, 4) ?? [0, 0, 0, 1], standDim: frame.dull ? 1 : 0 }
    },
    /** The sky all round for this frame. */
    prepare(frame) {
      const values = this.values(frame), now = JSON.stringify([values.standSun, values.standLight, Math.round(frame.camera.position[1] / 20)])
      if (now === last) return
      last = now
      around.bind(); toAround.use().set({ ...values, standAround: null }).whole()
      soft.bind(); toSoft.use().set(values).whole()
    },
    /** Fills what is bound with sky and sea. */
    draw(frame) {
      const { forward, up, fov } = frame.camera, tall = Math.tan(fov / 2), wide = tall * frame.size[0] / frame.size[1]
      const r = [forward[1] * up[2] - forward[2] * up[1], forward[2] * up[0] - forward[0] * up[2], forward[0] * up[1] - forward[1] * up[0]]
      const long = Math.hypot(...r), side = r.map(v => v / long), top = [side[1] * forward[2] - side[2] * forward[1], side[2] * forward[0] - side[0] * forward[2], side[0] * forward[1] - side[1] * forward[0]]
      const corner = (x, y) => forward.map((v, i) => v + side[i] * wide * x + top[i] * tall * y)
      const moon = this.values(frame).standLight === frame.moon.light
      behind.use().set({ ...this.values(frame), standWay: [...corner(-1, -1), ...corner(1, -1), ...corner(-1, 1), ...corner(1, 1)], standGrain: grain[0], standField: frame.field ?? [0, 0], standNight: frame.night, standPixel: 2 * tall / frame.size[1], standDisc: moon ? [1.6, .05, .12, 0] : [600, 0, 1, frame.dull?.[4] ?? 0] }).whole()
    },
  }
}
