// The trail behind an aircraft as vapour that is there in three dimensions. Nothing is kept from frame to frame: how
// dense the vapour is at a place follows from how long ago the aircraft was there and from a grain that stands still in
// the air. A ray goes through it for every pixel and gathers light.
//
// Places in a trail are told by three numbers: how far behind the aircraft (which is how old it is there), how far to
// the right, how far up. The history of a stretch of trail, by its age:
//   0 to 0.2 s     clear air, the exhaust is still too hot to freeze
//   to 5 s         two jets, one from each engine
//   to 40 s        drawn into the two vortices of the wing, round each other and downwards, with a thin curtain above
//   to 3 min       the vortices swing (Crow's instability), touch every few hundred metres and break into loops and puffs
//   to its end     a band that the wind shears into fibres, thinner and thinner, until it is gone
import { program, target, texture, WHOLE } from '../gl.js'
import { clamp, cross, dot, less, mix, multiply, smooth, turned, unit, wander, wrap } from '../math.js'
import { DRAWN, INTO, LAP } from './grain.js'

const EARTH = 6371000
const FIBRE = 0.12                                     // the threads of an old band are eight times as long as grain is
const AGES = 512, OLDEST = 5400                         // the table of ages: so many columns, up to so many seconds
const COLUMN = Math.log2(1 + OLDEST / 0.1)
const TILE = 2048                                       // the widest cube of grain that is used, in metres
export const ROUND = LAP * TILE                         // after so many metres of flight the grain comes again (40 km)
const WAVES = 4096, WAVE = ROUND / 62                   // how far apart the vortices touch, in metres: about 650

const SHEAR = [0.0027, 0.0068]                         // how much faster the wind blows a metre higher up: across the trail, along it
/** What an aircraft leaves behind: from how far out the exhaust comes, and where the wing's vortices are. */
export const WAKE = { engine: 9.6, nozzle: 1.5, vortex: 23, sink: 1.75 }

/** A stretch of trail by its age in seconds. Metres, and density as the share of light lost in a metre. */
export function stage(age, { life = 1500, shear = SHEAR, strength = 1, bold = 1, wake = WAKE } = {}) {
  const jet = 1.0 + 2.1 * (1 - Math.exp(-age / 3.2))                       // two thin lines at first, which take some seconds to grow into each other
  const radius = (jet + 0.42 * Math.pow(age, 0.78)) * (1 + 0.6 * smooth(100, 260, age)) * bold
  const spin = 2 * Math.PI * age / (15 + age * 0.12), out = (wake.vortex - wake.engine) * Math.exp(-age / 11)
  const sunk = wake.sink * 130 * (1 - Math.exp(-age / 130))
  const apart = wake.vortex - out * Math.cos(spin), below = -2.7 - sunk - out * Math.sin(spin)
  const old = smooth(110, 330, age), leave = 1 - smooth(0.5, 1, age / life)
  // how much light a whole tube takes away in its middle
  const through = (1.1 * smooth(0.1, 0.8, age) + 6.9 * smooth(0.6, 14, age)) * (1 - 0.55 * smooth(20, 200, age))
  const thick = through / (1.7 * radius) * (1 - smooth(150, 420, age)) * strength
  const veil = wake.vortex * mix(0.42, 0.75, smooth(20, 160, age)) + radius * 0.4
  const curtain = 0.27 * smooth(9, 70, age) / (2 * veil) * (1 - smooth(130, 400, age)) * strength
  const tall = 0.52 * sunk + radius * 0.9 + 0.05 * Math.sqrt(age) * 6
  const wide = Math.sqrt(34 * 34 + 2 * 11 * age)
  const band = 1.7 * old * leave * (1 - 0.55 * smooth(300, 1500, age)) / (1.5 * tall) * strength
  const swing = 0.013 * Math.exp(Math.min(age, 260) / 25)
  return {
    radius, apart, below, thick,
    swing, puff: smooth(60, 150, age), turn: 5.2 * Math.log(1 + age / 6), soft: mix(mix(0.62, 0.34, smooth(1, 14, age)), 0.95, smooth(12, 190, age)),
    veil, curtain, tear: mix(0.8, 1.25, smooth(20, 200, age)), old,
    wide, tall, middle: -0.5 * sunk, band,
    leanX: shear[0] * age, leanM: shear[1] * age,
  }
}

function tableOfAges(kind) {
  const table = new Float32Array(AGES * 5 * 4), put = (row, i, ...v) => table.set(v, (row * AGES + i) * 4)
  for (let i = 0; i < AGES; i++) {
    const s = stage(0.1 * (2 ** (i / (AGES - 1) * COLUMN) - 1), kind)
    put(0, i, s.radius, s.apart, s.below, s.thick)
    put(1, i, s.swing, s.puff, s.turn, s.soft)
    put(2, i, s.veil, s.curtain, s.tear, s.old)
    put(3, i, s.wide, s.tall, s.middle, s.band)
    // the box that all of it fits in
    const sunk_ = s => -s.below
    const swing = 1.35 * Math.min(1, s.swing * 1.8), far = s.thick > 1e-5 ? s.apart * (1 + swing) + s.radius * 2.2 : 0, dips = 14 * swing + s.radius * (1.6 + 2.6 * s.puff)
    const sheared = s.curtain > 0 || s.band > 0 ? s.wide * 1.25 + Math.abs(s.leanX) * s.tall * 1.25 : 0, side = Math.max(far, s.veil * 1.6, sheared)
    const low = Math.min(s.below - dips, s.band > 0 ? s.middle - s.tall * 1.25 : 0), high = Math.max(s.below + dips, s.radius * 1.7 + 0.35 * sunk_(s), s.band > 0 ? s.middle + s.tall * 1.25 : 0)
    put(4, i, -side, side, low, high)
  }
  return table
}
/** What differs from place to place along a trail: where the vortices touch, and slow swells. It closes in a ring. */
function tableOfWaves(seed) {
  const table = new Float32Array(WAVES * 3 * 4), laps = Math.round(ROUND / WAVE)
  for (let i = 0; i < WAVES; i++) {
    const x = i / WAVES, phase = 2 * Math.PI * (x * laps + 0.70 * wander(x * laps * 0.9, seed + 1, Math.round(laps * 0.9)) + 0.10 * wander(x * laps * 2, seed + 2, laps * 2))
    const slow = (per, s) => wander(x * Math.round(ROUND / per), seed + s, Math.round(ROUND / per))
    table.set([Math.cos(phase), Math.exp(1.5 * slow(1500, 3) + 0.7 * slow(420, 21)), 0.65 * slow(2600, 4) + 0.35 * slow(900, 5), slow(1500, 6)], i * 4)
    table.set([slow(170, 7) + 0.5 * slow(80, 8), slow(150, 9), slow(190, 10) + 0.5 * slow(90, 11), slow(160, 12)], (WAVES + i) * 4)
    // swells of the two jets, for young ones and for wider ones
    table.set([0.7 * slow(26, 13) + 0.5 * slow(61, 14), 0.7 * slow(28, 15) + 0.5 * slow(57, 16), 0.7 * slow(75, 17) + 0.5 * slow(140, 18), 0.7 * slow(71, 19) + 0.5 * slow(133, 20)], (WAVES * 2 + i) * 4)
  }
  return table
}

const PLACES = `
uniform vec3 head, ahead, right, over;                  // the aircraft from the eye, and its three directions
uniform float speed, turning, mark;                     // m/s; 1/m; metres flown, less whole laps
uniform sampler2D ages, waves;
const float EARTH_ = ${EARTH}.;
// how far behind the aircraft, to the right of its line, above it
vec3 toTrail(vec3 p) {
  vec3 q = p - head; float d = -dot(q, ahead);
  return vec3(d, dot(q, right) - .5 * turning * d * d, dot(q, over) + d * d / (2. * EARTH_));
}
vec3 fromTrail(vec3 q) { return head - ahead * q.x + right * (q.y + .5 * turning * q.x * q.x) + over * (q.z - q.x * q.x / (2. * EARTH_)); }
float column(float d) { return log2(1. + max(d, 0.) / speed * 10.) / ${COLUMN.toFixed(6)} * ${((AGES - 1) / AGES).toFixed(6)} + ${(0.5 / AGES).toFixed(6)}; }
vec4 byAge(float c, float row) { return textureLod(ages, vec2(c, (row + .5) / 5.), 0.); }
vec4 byPlace(float m, float row) { return textureLod(waves, vec2(m / ${ROUND.toFixed(3)}, (row + .5) / 3.), 0.); }
`

const HULL = `${PLACES}
uniform mat4 lens; uniform vec2 reach; uniform float pixel;
out vec3 from;
const int PIECES = 192;
const ivec2 CORNER[24] = ivec2[24](
  ivec2(0,0),ivec2(1,0),ivec2(1,1), ivec2(0,0),ivec2(1,1),ivec2(0,1),  ivec2(0,1),ivec2(1,1),ivec2(1,2), ivec2(0,1),ivec2(1,2),ivec2(0,2),
  ivec2(0,2),ivec2(1,2),ivec2(1,3), ivec2(0,2),ivec2(1,3),ivec2(0,3),  ivec2(0,3),ivec2(1,3),ivec2(1,0), ivec2(0,3),ivec2(1,0),ivec2(0,0));
float behind(float i) { return reach.x + (reach.y - reach.x) * (exp(5. * i / float(PIECES)) - 1.) / (exp(5.) - 1.); }
void main() {
  int piece = gl_VertexID / 24; ivec2 c = CORNER[gl_VertexID % 24];
  if (piece >= PIECES) {                                // the two ends
    int e = gl_VertexID - PIECES * 24; int k = e % 6; c = ivec2(e / 6 * PIECES, k == 0 || k == 3 ? 0 : k == 1 ? 1 : k == 5 ? 3 : 2); piece = 0;
  }
  float i = float(piece + c.x), d = behind(i);
  vec4 a = byAge(column(behind(max(i - 1., 0.))), 4.), b = byAge(column(behind(min(i + 1., float(PIECES)))), 4.);
  vec2 x = vec2(min(a.x, b.x), max(a.y, b.y)), y = vec2(min(a.z, b.z), max(a.w, b.w));
  float room = 1. + 2.5 * pixel * length(fromTrail(vec3(d, 0., 0.)));
  vec3 q = vec3(d, c.y == 0 || c.y == 3 ? x.x - room : x.y + room, c.y < 2 ? y.x - room : y.y + room);
  from = fromTrail(q);
  gl_Position = lens * vec4(from, 1.);
}`
const NEARFAR = `in vec3 from; out vec4 way;
void main() { float t = log2(1. + length(from)); way = vec4(-t, t, 0., 1.); }`

const MARCH = air => `in vec2 uv;
layout(location = 0) out vec4 light;                    // what comes from the trail, and how much it hides
layout(location = 1) out vec4 where;                    // how far away it is, in kilometres, times that
uniform sampler2D hull;
uniform sampler3D grain, grain1, grain2, grain3;
uniform vec3 corner[4]; uniform vec2 full, nudge; uniform float often; uniform vec4 effort; uniform vec2 reach; // effort: strides, looks for the shade of lumps, how fine, how close

uniform float pixel, inside, rush, ride; const float LONGER = ${LONGER.toFixed(4)}; uniform vec2 a4Lean; uniform vec3 bandLap;
uniform vec3 towards; uniform vec3 flashAt[3], flash[3];  // the aircraft's own lights: where they are from the eye, and how strong
${air}
${PLACES}
const mat3 INTO = mat3(${INTO.join(', ')});

float fine_;                                            // the smallest thing that can be seen at the place in hand, in metres
// Grain out of a cube that is \`size\` metres wide. What rushes past is taken from the cubes in which it is drawn out.
vec3 lap;                                               // where in the cubes the grain begins, in metres
float drawn;                                            // how far, in metres, the grain rushes past while a picture is taken or a stride is made
vec4 grainAt(vec3 q, float size, vec3 off) {
  vec3 at = (INTO * q + lap) / size + off;
  float level = log2(max(fine_ / size * 128., 1.)), x = drawn / size;
  if (x < .04) return textureLod(grain, at, level);
  float half_ = max(level - 1., 0.);
  // one look into the cube that fits, two only where one gives way to the next. Every cube is asked in as few places of
  // this text as can be: this is copied into itself a dozen times, and Windows took six seconds to make a program of it.
  float k = x < ${DRAWN[1]} ? smoothstep(.4, .85, x / ${DRAWN[1]}) : x < ${DRAWN[2]} ? 1. + smoothstep(.25, .75, (x - ${DRAWN[1]}) / ${(DRAWN[2] - DRAWN[1]).toFixed(3)}) : 2. + smoothstep(.1, .5, (x - ${DRAWN[2]}) / ${(DRAWN[3] - DRAWN[2]).toFixed(3)});
  vec4 one = k < 1. ? textureLod(grain, at, level) : k < 2. ? textureLod(grain1, at, half_) : textureLod(grain2, at, half_);
  if (k <= 0. || k == 1. || k == 2.) return one;
  return mix(one, k < 1. ? textureLod(grain1, at, half_) : k < 2. ? textureLod(grain2, at, half_) : textureLod(grain3, at, half_), k - min(floor(k), 2.));
}
// Grain that fits something \`size\` metres big: as that grows, one cube gives way to the next, twice as wide.
vec4 grainFor(vec3 q, float size, vec3 off) {
  float k = log2(size), f = fract(k), s = exp2(floor(k));
  f = smoothstep(.25, .75, f);
  off += .37 * floor(k);                                // every size begins elsewhere, always at the same place
  vec4 g = vec4(0.); int last = f < .01 ? 1 : 2;
  for (int i = f > .99 ? 1 : 0; i < last; i++) g += grainAt(q, i == 0 ? s : s * 2., i == 0 ? off : off + .37) * (last == 1 || f > .99 ? 1. : i == 0 ? 1. - f : f);
  return f < .01 || f > .99 ? g : (g - .5) / sqrt(f * f + (1. - f) * (1. - f)) + .5;
}
float level_(float x) { x = clamp(x, -3., 3.); return x * (27. + x * x) / (27. + 9. * x * x); }   // tanh, for a fraction of its price
float normalBelow(float x) { return .5 + .5 * level_(1.2 * x); }

// the stretch of trail in hand
vec4 a0, a1, a2, a3, a4, w0, w1, w2; float along, swing, pinch, linked, eaten, solid;
void stretch(float d) {
  float c = column(d), m = mark - d;
  a0 = byAge(c, 0.); a1 = byAge(c, 1.); a2 = byAge(c, 2.); a3 = d > 100. * speed ? byAge(c, 3.) : vec4(1., 1., 0., 0.); a4 = vec4(a4Lean * d / speed, 0., 0.);
  w0 = byPlace(m, 0.); w1 = byPlace(m, 1.); w2 = byPlace(m, 2.); along = m;
  float s = a1.x * w0.y; swing = 1.25 * level_(s * .8);
  linked = smoothstep(.6, 1.2, swing); pinch = linked * sqrt(clamp(w0.x * 1.15 + .1 + .25 * w1.y, 0., 1.)) * clamp(-.34 + .50 * w0.y + .75 * w1.z, 0., 1.35);   // round bags, some deep and some hardly there
}
// the middle and the radius of the tube on one side
vec3 tube(float side) {
  vec2 stray = side < 0. ? w1.xy : w1.zw;
  float v = a0.y * (1. - swing * w0.x), r = a0.x * (1. + a1.y * linked * (.45 * max(w0.x, 0.) - .3 * max(-w0.x, 0.)));
  float grown = smoothstep(100., 4000., mark - along), wide = smoothstep(6., 14., a0.x), swell = side < 0. ? mix(w2.x, w2.z, wide) : mix(w2.y, w2.w, wide);
  swell *= mix(1., .3, smoothstep(6., 20., rush));
  r *= 1. + .3 * swell * smoothstep(60., 700., mark - along);
  return vec3(side * (.5 * (v + sqrt(v * v + r * r * .3))) + stray.x * r * .4 * grown, a0.z - 13. * swing * w0.x + stray.y * r * .4 * grown, r);
}
// how deep inside the vapour of a tube: above 0 there is some
float tubeField(vec3 q, float side, vec3 t, out float r) {
  vec2 l = q.yz - t.xy, k = l;
  if (l.y < 0.) k.y /= 1. + 1.1 * pinch;
  r = length(k) / t.z;
  // it turns as a whole, faster in the middle, but no further apart than an armful: then the eddies have used up the swirl
  float a = side * (a1.z - 1.1 * (1. - exp(-.3 * a1.z)) * (1. - .7 * a1.y) * min(r, 1.4)), c = cos(a), s = sin(a);
  vec3 at_ = vec3(along, c * l.x + s * l.y, c * l.y - s * l.x), off = side < 0. ? vec3(.13, .57, .31) : vec3(0.); vec4 g = vec4(0.);
  // lumps that rush past are longer than others, so that some of them are left when they have been drawn out
  for (int i = ride < 1. ? 0 : 1; i < (ride > 0. ? 2 : 1); i++) {
    if (i == 1) drawn *= LONGER;
    g += (i == 0 ? 1. - ride : ride) * grainFor(i == 0 ? at_ : at_ * vec3(LONGER, 1., 1.), 4.2 * t.z, i == 0 ? off : off + .2);
    if (i == 1) drawn /= LONGER;
  }
  float d = mark - along;
  // the first ice forms where the exhaust meets the cold, which is at its skin
  float set = smoothstep(0., 1., (d - 38.) / 60.);
  return 1.02 - r - .8 * max(r - 1.06, 0.) + a2.z * mix(.3, 1., set) * ((g.x - .5) * .7 + (g.y - .5) * .2 + (g.z - .5) * .35) - (1. - set) * (1.05 - .75 * r) - .45 * eaten;
}
float veilField(vec3 q, vec3 tl, vec3 tr) {
  float low = min(tl.y, tr.y), h = (q.z - low) / (a0.x * .4 - low);
  float half_ = a2.x * mix(1., .5, clamp(h, 0., 1.)) , x = (q.y - a4.x * (q.z - low) - w0.w * a0.x * h) / half_;
  // what was left behind on the way down hangs in long drapes
  float lean = along + 1.3 * (q.z - low); vec4 g = grainAt(vec3(lean, q.y, q.z * .7), 256., vec3(.21, .77, .4)), f = grainAt(vec3(lean + 9. * g.x, q.y, q.z * .6), 64., vec3(.61, .17, .3));
  return min(1. - abs(x), min(h + .3, 1.05 - h) * 1.1) * .9 - 4. * max(h - 1.02, 0.) - .1 + (g.z - .5) * .9 + (g.x - .5) * .25 + (f.x - .5) * .16 + (f.w - .5) * .12;
}
// The wind blows harder higher up, so an old band leans further and further over and every lump in it is drawn out to a
// fibre. A stride through it goes along many fibres at once, and the grain that is drawn out that far stands for them.
vec2 fibre;                                             // which way they lie: along the trail, across it
float bandAt(vec3 q, float stride, vec3 way, out vec2 u) {
  float y = q.z - a3.z; vec2 rest = vec2(along - mark - a4.y * y, q.y - a4.x * y - w0.w * a3.x * .8);
  u = vec2(rest.y / (a3.x * (1. + .45 * w0.z)), y / (a3.y * (1. + .25 * w0.w)));
  float was = drawn; drawn = abs(dot(vec2(-way.x - a4.y * way.z, way.y - a4.x * way.z), fibre)) * stride * ${FIBRE} + rush * abs(fibre.x) * ${FIBRE}; lap = bandLap;
  vec3 p = vec3(dot(rest, fibre) * ${FIBRE}, dot(rest, vec2(-fibre.y, fibre.x)), y * .8);
  vec4 slow_ = grainAt(p, 2048., vec3(.2, .8, .4)); p.y += (slow_.z - .5) * 420.; p.z += (slow_.x - .5) * 200.; // the threads wind, no two of them quite alike
  vec4 g = grainAt(p, 1024., vec3(.5, .3, .1)), h = fine_ < 24. ? grainAt(p, 256., vec3(.9, .2, .6)) : vec4(.5);
  drawn = was; lap = vec3(0.);
  // soft and whole in its middle, frayed into threads at its rims, and brighter where the ice has sunk to
  float out_ = length(u + (slow_.xy - .5) * vec2(.9, .7)), thread = (g.w - .5) * .9 + (g.z - .5) * .7 + (h.w - .5) * .45 + (h.z - .5) * .3;
  return max(0., exp(-1.25 * out_ * out_) * (1. + thread * mix(.8, 1.9, smoothstep(.2, 1.5, out_)) + 1.5 * (slow_.z - .5) + .45 * w0.z - .30 * u.y) - (.035 + .5 * eaten + .30 * (1. - a2.w)) * smoothstep(0., .5, .75 - slow_.y + .5 * eaten + .3 * out_));
}
// how much light is lost between a place in a tube and the sun, if the tube were smooth
float tubeShade(vec2 l, float r, vec3 s) {
  float across = length(s.yz), w = r * .85; vec2 n = s.yz / max(across, 1e-4); float t = dot(l, n), h = dot(l, l) - t * t;
  return a0.w * w * 1.772 * exp(-h / (w * w)) * (1. - normalBelow(t / w)) / max(across, .22);
}
float bandShade(vec2 u, vec3 s) {
  vec2 v = vec2(s.y - a4.x * s.z, s.z) / a3.xy; float n = max(length(v), 1e-6); v /= n; float t = dot(u, v), h = dot(u, u) - t * t;
  return a3.w * .8 * 1.772 * exp(-h / .64) * (1. - normalBelow(t / .8)) / n;
}
float hg_(float c, float g) { return (1. - g * g) / (12.566 * pow(max(1e-4, 1. + g * g - 2. * g * c), 1.5)); }

void main() {
  vec2 ends_ = texelFetch(hull, ivec2(gl_FragCoord.xy), 0).xy, spot = (floor(gl_FragCoord.xy) * often + nudge) / full;
  light = vec4(0.); where = vec4(0.);
  if (ends_.y <= 0.) return;
  vec3 way = mix(mix(corner[0], corner[1], spot.x), mix(corner[2], corner[3], spot.x), spot.y);
  float wayLong = length(way); way /= wayLong;
  float t = inside > .5 ? 0. : max(0., exp2(-ends_.x) * .993 - 1.), far = exp2(ends_.y) * 1.007 - 1.; // the hull is kept in half floats
  if (t >= far) return;

  vec3 wayIn = vec3(-dot(way, ahead), dot(way, right), dot(way, over)), sunIn = vec3(-dot(towards, ahead), dot(towards, right), dot(towards, over));
  drawn = rush; lap = vec3(0.); fibre = normalize(vec2(a4Lean.y, a4Lean.x) + vec2(1e-5));
  float across = max(length(wayIn.yz), 1e-3), c = dot(way, towards);
  // ice crystals throw most light on, and a little back
  float one = .55 * hg_(c, .78) + .45 * .0796;
  vec3 sun0 = keyAt(eye + way * t) * shadeAt(eye + way * t), sun1 = keyAt(eye + way * far) * shadeAt(eye + way * far), above = whiteAt(eye + way * t, upAt(eye + way * t)), below = whiteAt(eye + way * t, -upAt(eye + way * t));
  // the last light of a day is red, but not like paint: some of the pale sky is always in it
  sun0 = mix(sun0, vec3(dot(sun0, vec3(.3, .5, .2))) * vec3(1.12, .95, .88), .34); sun1 = mix(sun1, vec3(dot(sun1, vec3(.3, .5, .2))) * vec3(1.12, .95, .88), .34);
  // without the sun a bag may not stand out from its curtain by more than a shade, or the trail comes apart in beads
  float sunny = smoothstep(.05, .8, dot(sun0 + sun1, vec3(.17)) / max(dot(above, vec3(.33)), 1e-6));
  float first = t, left = 1., sum = 0., weight = 0., slow = 0., was = -1., wasAt = 0.; vec3 got = vec3(0.);
  for (int i = 0; i < int(effort.x); i++) {
    if (t >= far || left < .025) break;
      vec3 q = toTrail(way * t);
    if (q.x < reach.x) { if (wayIn.x <= 0.) break; t += max((reach.x - q.x) / wayIn.x, .5); continue; }
    if (q.x > reach.y) { if (wayIn.x >= 0.) break; t += max((q.x - reach.y) / -wayIn.x, .5); continue; }
    stretch(q.x);
    // how fast the ray moves in the trail's own measures, which are bent like the earth
    vec3 go = vec3(wayIn.x, wayIn.y - turning * q.x * wayIn.x, wayIn.z + q.x / EARTH_ * wayIn.x); across = max(length(go.yz), 1e-3);
    float see = max(t * pixel, .02), side = q.y < 0. ? -1. : 1.;
    eaten = max(smoothstep(reach.y * .75, reach.y, q.x), reach.x > 2e4 ? 1. - smoothstep(reach.x, reach.x + 4e4, q.x) : 0.); // it ends by degrees, and so it begins where its aircraft is long gone
    vec3 tl = tube(-1.), tr = tube(1.);
    // what is finer than a pixel is drawn a pixel wide and that much thinner
    float grow = sqrt(1. + see * see / (a0.x * a0.x)), whole = a0.w * 1.7 * a0.x; tl.z *= grow; tr.z *= grow;
    solid = a0.w;
    // as thick as before for the light that comes in, as thin as it looks for the eye
    if (grow > 1.0001) { solid = -log(1. - min((1. - exp(-whole)) / grow, .9995)) / (1.7 * a0.x * grow); a0.w /= grow; }
    vec3 here = side < 0. ? tl : tr;
    bool tubes = a0.w > 1e-5, veil = a2.y > 1e-5, band = a3.w > 1e-6;
    // how far along the ray everything begins, so that empty air is crossed in long strides that end where vapour can
    // begin and nowhere else: if they went further by chance, the chance would be seen as lines on the vapour
    float most = (5. + .1 * q.x) / max(abs(wayIn.x), 1e-3), leap = most, own = 1e6, thickBand = 1e6, low = min(tl.y, tr.y);
    if (tubes) {
      if (swing > .05) leap = min(leap, 60. / max(abs(wayIn.x), 1e-3));
      vec2 l = q.yz - tl.xy, r = q.yz - tr.xy; float hang = 1. + 1.1 * pinch, skin = 1.08 + .28 * a2.z;
      l.y /= l.y < 0. ? hang : 1.; r.y /= r.y < 0. ? hang : 1.;
      own = min(length(l) - tl.z * skin, length(r) - tr.z * skin) - see * .5; leap = min(leap, own > 0. ? max(own * .92, effort.w * here.z) / across : 0.);
    }
    if (veil) {
      vec2 at_ = vec2(q.y - a4.x * (q.z - low), q.z - .5 * (low + 1.27 * (a0.x * .4 - low) + low - a0.x * .4)), half_ = vec2(a2.x * 1.35 + see, .5 * (1.27 * (a0.x * .4 - low) + a0.x * .4));
      vec2 v = vec2(go.y - a4.x * go.z, go.z); v = mix(vec2(1e-5), v, step(1e-5, abs(v)));
      vec2 e = (-sign(v) * half_ - at_) / v, o = (sign(v) * half_ - at_) / v; float in_ = max(max(e.x, e.y), 0.);
      if (min(o.x, o.y) > in_) leap = min(leap, in_);
    }
    if (band) {
      // A ray that goes with the trail comes past many of its bends, and past other ages that lean more: so it looks for all of them.
      float y = q.z - a3.z, same = smoothstep(.2, .8, across); vec2 size_ = vec2(a3.x * mix(1.5, 1., same), a3.y);
      vec2 u = vec2(q.y - a4.x * y - w0.w * a3.x * mix(0., .5, same), y) / size_, v = vec2(go.y - a4.x * go.z - a4Lean.x / speed * go.x * y, go.z) / size_;
      // so many metres of this ray for one radius of the band, which leans and is wider than it is high
      float n = max(length(v), 1e-5), edge = 1.5 + see / a3.y, m = dot(u, v) / n, c = m * m - dot(u, u) + edge * edge; thickBand = 1. / n;
      if (c > 0. && sqrt(c) > m) leap = min(leap, max(-m - sqrt(c), 0.) / n);
    }
    if (leap > here.z * .015 / across) { slow = 0.; was = -1.; t += leap; continue; }

    float size = own < 0. ? here.z : veil && !band ? a2.x * .8 : a3.y * .55;
    float wide = clamp(own < 0. || !band ? size * (own < 0. ? .14 : .5) / max(across, .5) : thickBand * .15, see * (own < 0. ? .4 : 1.), most), dt = wide;
    // short steps where vapour begins, long ones deep inside it and where there is none
    if (slow > 0.) dt = max(wide * mix(.8, effort.z * 1.4, smoothstep(.1, .6, left) * smoothstep(.2, 2.5, whole) * (1. - .75 * smoothstep(.25, .8, a1.w))), see * .4);
    dt *= 1. + 3. * smoothstep(.55, 1., float(i) / effort.x);    // rather coarse at the end than nothing
    if (own > 0.) dt = min(dt, max(own * .92 / across, here.z * .03));
    dt = min(dt, max(far - t, .01));
    fine_ = max(see, dt * .2);
    q = toTrail(way * (t + dt * .5)); side = q.y < 0. ? -1. : 1.; here = side < 0. ? tl : tr;
    float dens = 0., shade = 0., core = 0., thin = 0., r = 2., near = -1.;
    if (tubes && own < size * .3) {
      vec3 h = here; float f = tubeField(q, side, h, r), soft = a1.w + min(see / h.z, 1.), seam = abs(q.y) / (.45 * h.z);
      // where the two have run into each other neither may end at the middle
      if (seam < 1. && abs(h.x) < 1.6 * h.z) { float r2, f2 = tubeField(q, -side, side < 0. ? tr : tl, r2), k = .5 + .5 * smoothstep(0., 1., seam); f = mix(f2, f, k); r = mix(r2, r, k); }
      near = f;
      // the first step into a tube begins on its skin
      if (slow > 0. && f > 0. && was < 0. && was > -1.) { t = mix(wasAt, t + dt * .5, was / (was - f)); was = 1.; continue; }
      was = f; wasAt = t + dt * .5;
      float it = solid * smoothstep(0., soft, f) * mix(.55, 1.15, clamp(f, 0., 1.));
      it *= 1. - .55 * a1.y * linked * max(-w0.x, 0.);
      dens += it;
      if (it > 1e-6) {
        vec2 l = q.yz - h.xy;
        float smooth_ = tubeShade(l, h.z, sunIn), relief = 0.;
        float care = smoothstep(.2, .45, left);
        if (care > 0.) for (int k = 1; k <= int(effort.y); k++) {
          float s = h.z * (k == 1 ? (effort.y > 1.5 ? .13 : .2) : .38), rr; vec3 p = q + sunIn * s;
          relief += a0.w * smoothstep(0., soft, tubeField(p, side, h, rr)) * h.z * (k == 1 ? (effort.y > 1.5 ? .22 : .42) : .4);
        }
        if (effort.y > .5) relief = mix(.35 * h.z * it, relief, care);
        shade += it * (relief + (effort.y > .5 ? .75 : 1.) * smooth_ + tubeShade(q.yz - (side < 0. ? tr.xy : tl.xy), h.z, sunIn));
        core += it * max(0., 1. - r) * h.z * a0.w;
      }
    }
    float outside = smoothstep(-.5, -.2, own / here.z);
    if (veil && outside > 0.) {
      float f = veilField(q, tl, tr), it = a2.y * smoothstep(0., 1.6, f) * 1.5 * (1. - eaten) * outside;
      dens += it; shade += it * (a2.y * a2.x * .7 + tubeShade(q.yz - tr.xy, tr.z, sunIn) + tubeShade(q.yz - tl.xy, tl.z, sunIn)); core += it * .3; thin += it;
    }
    if (band) {
      vec2 v; float it = a3.w * .85 * bandAt(q, dt, wayIn, v);
      dens += it; shade += it * bandShade(v, sunIn); core += it * max(0., 1. - length(v)) * a3.w * a3.y;
    }
    if (slow <= 0. && near > -.34 && dt > see * .5) { slow = 2.; continue; }
    slow = near > -.34 ? 2. : slow - 1.;
    if (dens > 1e-7) {
          shade /= dens; core /= dens;
      // light that has been thrown about once, and light that has been thrown about many times
      float body = max(1. - exp(-(shade + core) * .9 - dens * size * .6), .45 * thin / dens);
      float often = body * (.2 * exp(-.9 * shade) + .12 * exp(-.32 * shade) + .028 * exp(-.07 * shade)) * (1. + .55 * smoothstep(.1, .95, c)) * mix(1., 1.35 - .5 * clamp(core * .5, 0., 1.), smoothstep(.1, .95, c)); // against the sun most of it still comes on
      vec3 sun = mix(sun0, sun1, clamp((t - first) / max(far - first, 1.), 0., 1.));
      float upper = mix(.34, .5, sunny) + mix(.08, band ? .25 : .45, sunny) * clamp((q.z - here.y) / here.z, -1., 1.);
      vec3 round_ = mix(below, above, upper) * mix(mix(.8, 1., sunny), mix(1.02, .62, sunny), clamp(core * .6, 0., 1.));
      vec3 glow = sun * (one * exp(-shade) + often) + round_ * 1.15;
      if (flash[0].x + flash[2].x > 0.) for (int k = 0; k < 3; k++) { vec3 to = flashAt[k] - way * t; glow += flash[k] / max(dot(to, to), 100.) * .16 * exp(-.5 * core); }
      float kept = exp(-dens * dt);
      got += left * (1. - kept) * glow;
      sum += left * (1. - kept) * (t + dt * .5); weight += left * (1. - kept);
      left *= kept;
    }
    t += dt;
  }
  if (weight < 1e-4) return;
  float mean = sum / weight; vec4 haze = airTo(eye + way * mean);
  left = max(0., left - .025) / .975;
  float clear_ = cloudsLeave(eye + way * mean);
  float cover = (1. - left) * clear_; light = vec4((got * haze.w + haze.rgb * weight) * clear_, cover); where = vec4(mean * .001 * cover, 0., mean * .001 * cover, cover);
}`

// How far the grain is drawn out when it comes so many metres further from one frame to the next: a little less than that
// while the eye can follow, and more once it would lose it.
const hurry = metres => metres * (0.65 + 0.55 * smooth(3, 8, metres))
const LONGER = 1 / 2

/** Steps of quality: how many strides a ray may take, and how often it feels for the shade of single lumps. */
export const QUALITY = { best: { steps: 180, relief: 2, fine: 0.30 }, good: { steps: 130, relief: 1, fine: 0.38, skim: 0.03 }, plain: { steps: 84, relief: 1, fine: 0.5, skim: 0.06 }, least: { steps: 52, relief: 0, fine: 0.7, skim: 0.12 } }

/**
 * Trails. `air` is { glsl, values(frame) }: the four functions of the engine and what they need. A flight is
 *   { position, forward, speed, turning, seed, from, until, life, strength, bold, shear, wind, flash }
 * with `position` where the aircraft is now, `flash` what `glow` of aircraft.js gives, `from` and `until` how many seconds behind it its trail begins and ends;
 * `bold` widens its tubes, for a view from so far away that a true one would be a hair. An aircraft that does not keep
 * its speed has to say how many metres it has `flown`.
 */
export function makeTrails(gl, { air, grain, quality = QUALITY.best }) {
  const hull = program(gl, HULL, NEARFAR, 'hull of a trail'), march = program(gl, WHOLE, MARCH(air.source), 'trail')
  const box = target(gl, ['rgba16f'], { near: true })
  const kinds = new Map(), rings = new Map()
  const none = [0, 0, 0, 0, 0, 0, 0, 0, 0]
  const agesOf = flight => {
    const kind = { life: flight.life, shear: flight.shear, strength: flight.strength, bold: flight.bold, wake: flight.wake }, key = JSON.stringify(kind)
    if (!kinds.has(key)) { for (const k in kind) if (kind[k] === undefined) delete kind[k]; const table = tableOfAges(kind); kinds.set(key, Object.assign(texture(gl, { width: AGES, height: 5, format: 'rgba16f', data: table }), { table })) }
    return kinds.get(key)
  }
  const wavesOf = seed => {
    if (!rings.has(seed)) rings.set(seed, texture(gl, { width: WAVES, height: 3, format: 'rgba16f', data: tableOfWaves(seed), wrap: 'around' }))
    return rings.get(seed)
  }
  // The grain of an old band lies along its fibres and not along the trail, so it does not close in the ring of the others.
  // How far it has come is worked out here, where numbers are long enough, for the widest cube; the smaller ones fit into that.
  const lapOf = (flown, [x, m]) => {
    const long = Math.hypot(m, x) || 1, f = m / long * FIBRE, g = -x / long
    return [0, 1, 2].map(i => wrap((INTO[i] * f + INTO[i + 3] * g) * flown, TILE * 2))
  }
  /** What a flight's shaders need, seen from the camera. */
  const placed = (flight, frame) => {
    const { forward, speed = 236, turning = 0, seed = 1, from = 0.13, until = 900, life = 1500 } = flight
    const flown = (flight.flown ?? frame.time * speed) + seed * 1234.5, right = unit([-forward[2], 0, forward[0]]), over = cross(right, forward)
    return { head: less(flight.position, frame.camera.position), ahead: forward, right, over, speed, turning, flown, mark: wrap(flown, ROUND), ages: agesOf(flight), table: agesOf(flight).table, waves: wavesOf(seed), reach: [from * speed, Math.min(until, life) * speed] }
  }
  /** Which part of the picture a trail is in, or null: its box at some places along it, thrown onto the picture. */
  const bounds = (at, m, pixel, width, height) => {
    const out = [1e9, 1e9, -1e9, -1e9], { reach: [from, to], head, ahead, right, over, turning, speed, table } = at
    let was = 0
    for (let i = 0; i <= 48; i++) {
      let front = 0
      const d = from + (to - from) * (Math.exp(5 * i / 48) - 1) / (Math.exp(5) - 1), k = Math.min(AGES - 1, Math.round(Math.log2(1 + d / speed * 10) / COLUMN * (AGES - 1))) * 4 + AGES * 16, bend = 0.5 * turning * d * d, fall = d * d / (2 * EARTH), step = (to - from) * 0.02 * Math.exp(5 * i / 48) / 30
      for (let c = 0; c < 4; c++) {
        const y = table[k + (c & 1)] * 1.15 + bend, z = table[k + 2 + (c >> 1)] * 1.15 - fall + (c >> 1 ? step * 0.1 : -step * 0.1), p = [0, 1, 2].map(j => head[j] - ahead[j] * d + right[j] * y + over[j] * z), w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15]
        if (w < 3) { if (Math.hypot(...p) < 4000) return [0, 0, width, height]; continue }
        front++
        const sx = ((m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]) / w * 0.5 + 0.5) * width, sy = ((m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / w * 0.5 + 0.5) * height
        out[0] = Math.min(out[0], sx); out[1] = Math.min(out[1], sy); out[2] = Math.max(out[2], sx); out[3] = Math.max(out[3], sy)
      }
      if (i && front !== was) return [0, 0, width, height] // it passes beside the camera
      was = front
    }
    const x = Math.max(0, Math.floor(out[0] - 12)), y = Math.max(0, Math.floor(out[1] - 12)), x2 = Math.min(width, Math.ceil(out[2] + 12)), y2 = Math.min(height, Math.ceil(out[3] + 12))
    return x2 > x && y2 > y ? [x, y, x2, y2] : null
  }
  return {
    ease(step) { quality = step },
    /** Whether all of these trails are so thin in the picture that a ray for each pixel is needed, and cheap. */
    thin(frame, flights) {
      const pixel = 2 / frame.projection[5] / frame.size[1]; let most = 0
      for (const flight of flights) {
        const { head, ahead, speed, reach: [from, to] } = placed(flight, frame), d = clamp(-dot(less([0, 0, 0], head), ahead), from, to), s = stage(d / speed, flight), away = Math.hypot(...head.map((v, i) => v - ahead[i] * d))
        most = Math.max(most, Math.max(s.thick > 1e-5 ? s.radius : 0, s.band > 1e-7 ? s.tall : 0) / Math.max(away, 1) / pixel)
      }
      return most < 7
    },
    /**
     * Draws the trails, the farther ones first, as if nothing solid existed: a ray for one pixel in `often` times `often`, at
     * the place `nudge` among them. Gives the piece of the picture that they are in, [x, y, width, height] in pixels, or null.
     */
    draw(frame, flights, { into, often, nudge }) {
      const [width, height] = frame.size, { width: w, height: h } = into
      box.size(w, h); into.bind(); gl.clearColor(0, 0, 0, 0); gl.colorMask(true, true, true, true); gl.disable(gl.SCISSOR_TEST); gl.clear(gl.COLOR_BUFFER_BIT)
      // The land may be cut off a long way before the camera, a trail never.
      const own = Float64Array.from(frame.projection); own[10] = -1.000001; own[14] = -1
      const lens = multiply(own, turned(frame.view)), tall = 1 / frame.projection[5], wide = 1 / frame.projection[0], pixel = 2 * tall / height, ox = frame.projection[8] * wide, oy = frame.projection[9] * tall
      const v = frame.view, r = [v[0], v[4], v[8]], u = [v[1], v[5], v[9]], f = [-v[2], -v[6], -v[10]], corner = (x, y) => f.map((n, i) => n + r[i] * (wide * x + ox) + u[i] * (tall * y + oy))
      const corners = [...corner(-1, -1), ...corner(1, -1), ...corner(-1, 1), ...corner(1, 1)], lit = frame.key
      let all = null
      gl.disable(gl.CULL_FACE); gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.enable(gl.SCISSOR_TEST)
      for (const flight of flights) {
        const at = placed(flight, frame), part = bounds(at, lens, pixel, width, height); if (!part) continue
        const values = { ...at, lens }, [x, y, x2, y2] = part, few = [Math.max(0, Math.floor(x / often) - 1), Math.max(0, Math.floor(y / often) - 1), Math.min(w, Math.ceil(x2 / often) + 1), Math.min(h, Math.ceil(y2 / often) + 1)]
        gl.scissor(few[0], few[1], few[2] - few[0], few[3] - few[1])
        all = all ? [Math.min(all[0], x), Math.min(all[1], y), Math.max(all[2], x2), Math.max(all[3], y2)] : part
        box.bind(); gl.disable(gl.BLEND); gl.clearColor(-60, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT)
        gl.enable(gl.BLEND); gl.blendEquation(gl.MAX)
        hull.use().set({ ...values, pixel: pixel * often }); gl.bindVertexArray(null); gl.drawArrays(gl.TRIANGLES, 0, 192 * 24 + 12)
        gl.blendEquation(gl.FUNC_ADD)

        // is the camera itself in the trail's box?
        const q = less([0, 0, 0], at.head), d = -dot(q, at.ahead), s = stage(clamp(d / at.speed, 0, OLDEST), flight), room = 8 + (s.apart * 2.4 + s.radius * 3 + (s.band ? s.wide * 1.3 + Math.abs(s.leanX) * s.tall * 1.3 : 0))
        const inside = d > at.reach[0] - 5 && d < at.reach[1] + 5 && Math.abs(dot(q, at.right) - 0.5 * at.turning * d * d) < room && Math.abs(dot(q, at.over) + d * d / (2 * EARTH) - s.below) < room + s.tall * 2.4
        const drift = less(frame.camera.moves ?? [0, 0, 0], flight.wind ?? [0, 0, 0]), past = Math.abs(dot(drift, at.ahead)) * (frame.step ?? 1 / 30)
        into.bind(); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
        march.use().set({
          ...air.values(frame), ...values, pixel: pixel * 1.2, hull: box.textures[0], corner: corners, full: frame.size, often, nudge, effort: [quality.steps, quality.relief, quality.fine, quality.skim ?? 0.02],
          grain: grain[0], grain1: grain[1], grain2: grain[2], grain3: grain[3], inside, rush: hurry(past), ride: smooth(5.5, 7.5, past),
          towards: lit.towards, a4Lean: flight.shear ?? SHEAR, bandLap: lapOf(at.flown, flight.shear ?? SHEAR), flashAt: flight.flash ? flight.flash.places.flat() : none, flash: flight.flash ? flight.flash.lights.flat() : none,
        }).whole()
      }
      gl.disable(gl.BLEND); gl.disable(gl.SCISSOR_TEST); gl.depthMask(true)
      return all && [all[0], all[1], all[2] - all[0], all[3] - all[1]]
    },
    forget() { hull.forget(); march.forget(); box.forget(); for (const t of [...kinds.values(), ...rings.values()]) t.drop() },
  }
}
