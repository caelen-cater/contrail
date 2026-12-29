// The one air that everything stands in: what it lets through, what it throws on, by sun and moon, from the ground to the
// edge of space. After Sébastien Hillaire, "A Scalable and Production Ready Sky and Atmosphere Rendering Technique"
// (2020), written anew from the paper. Three small tables hold for as long as the air stays as clear as it is:
//   airThrough  how much of a light gets through to a height, for every angle of that light
//   airMany     light that has been scattered more than once
//   airLight    how much light comes from the sky and the ground out of five directions, for every height of the light
// and two follow the camera, the sun and the moon:
//   airDome     the whole sky from where the camera is, finest at the horizon
//   airWay      what the air adds and what it leaves on the way to a place, for every direction and 32 distances
// Both lie round the true horizon of the camera, so that sky, sea, land and clouds meet in one line at every height.
// Lengths in here are kilometres, because the squares of metres would not fit into these numbers.
import { book, flat, HEAD, into, program, texture, together, whole, WHOLE } from './gl.js'
import { cross, EARTH, heightOf, smooth, unit, upOf } from './math.js'

const MANY = [48, 32], LIGHT = [96, 40], HIGH = 14
const size = quality => [{ dome: [128, 96], way: [48, 40, 20], steps: 20 }, { dome: [128, 112], way: [64, 40, 20], steps: 22 }, { dome: [192, 128], way: [64, 48, 24], steps: 26 }, { dome: [224, 160], way: [80, 56, 28], steps: 32 }][Math.min(quality, 3)]

// A loop whose end nobody knows beforehand is not written out turn by turn by the compiler of Windows, which takes ten times
// as long and gives no faster picture. Never set, so it is always 0.
export const OPEN_END = 'uniform highp int more_;\n'
const ROUND = `
const float PI = 3.14159265, RG = ${EARTH / 1000}.0, RT = ${EARTH / 1000 + 100}.0;
uniform float haze;
void medium(float h, out vec3 thin, out float thick, out vec3 lost) {
  h = max(h, 0.0);
  thick = exp(-h / 1.2) * haze * 3.996e-3;
  thin = exp(-h / 8.0) * vec3(5.802e-3, 13.558e-3, 33.1e-3);
  lost = thin + thick * 1.11 + vec3(1.5e-3, 1.55e-3, 0.08e-3) * max(0.0, 1.0 - abs(h - 25.0) / 15.0);
}
// Where a ray from the height h with the cosine mu meets the shell at the height to: the nearer or the farther place, -1 if it never does.
float meets(float h, float mu, float to, bool far) {
  float b = (RG + h) * mu, c = (h - to) * (2.0 * RG + h + to), d = b * b - c;
  if (d < 0.0) return -1.0;
  float q = b > 0.0 ? -b - sqrt(d) : -b + sqrt(d), other = q == 0.0 ? 0.0 : c / q, low = min(q, other), high = max(q, other);
  return far || low < 0.0 ? high : low;
}
float climb(float h, float mu, float t) { float q = t * t + 2.0 * (RG + h) * mu * t, r = RG + h; return h + q / (sqrt(max(r * r + q, 1.0)) + r); }
float edgeOf(float h) { h = max(h, 0.0); return -sqrt(h * (2.0 * RG + h)) / (RG + h); }
vec2 throughAt(float h, float mu) {
  h = clamp(h, 0.0, RT - RG);
  float H = sqrt(RT * RT - RG * RG), rho = sqrt(h * (2.0 * RG + h)), least = RT - RG - h, most = rho + H;
  float way = meets(h, max(mu, edgeOf(h)), RT - RG, true);
  return vec2((way - least) / max(most - least, 1e-4), rho / H) * vec2(255.0 / 256.0, 63.0 / 64.0) + vec2(0.5 / 256.0, 0.5 / 64.0);
}
// The heights of a light are looked up finest where it stands low.
float byLow(float mu) { return 0.5 + 0.5 * sign(mu) * sqrt(abs(mu)); }
float fromLow(float x) { x = 2.0 * x - 1.0; return sign(x) * x * x; }
`
const LOOK = `
uniform sampler2D airThrough, airMany;
vec3 through(float h, float mu) { return textureLod(airThrough, throughAt(h, mu), 0.0).rgb; }
// The light of a body with the size of the sun: it does not go out at once behind the horizon.
vec3 lightAt(float h, float mu) { return through(h, mu) * smoothstep(-0.0047, 0.0047, mu - edgeOf(h)); }
vec3 many(float h, float mu) { return exp2(textureLod(airMany, vec2(byLow(mu), sqrt(clamp(h / 100.0, 0.0, 1.0))) * (vec2(${MANY}) - 1.0) / vec2(${MANY}) + 0.5 / vec2(${MANY}), 0.0).rgb); }
`
const WALK = `
float phaseThin(float c) { return 0.0596831 * (1.0 + c * c); }
float phaseThick(float c) { const float g = 0.8; return 0.1193662 * (1.0 - g * g) * (1.0 + c * c) / ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * c, 1.5)); }
// What the air sends towards the eye between two distances. Steps are short where the ray is lowest, wherever that is.
// sun, moon: how high they stand over the eye, and the cosine between them and the ray.
vec3 walk(float h, float mu, vec2 sun, vec3 sunShine, vec2 moon, vec3 moonShine, float from, float far, int steps, out vec3 left) {
  vec3 sum = vec3(0.0); left = vec3(1.0);
  float span = far - from, low = clamp((-(RG + h) * mu - from) / max(span, 1e-4), 0.0, 1.0), w = sqrt(low) / (sqrt(low) + sqrt(1.0 - low) + 1e-6), last = from;
  float thinSun = phaseThin(sun.y), thickSun = phaseThick(sun.y), thinMoon = phaseThin(moon.y), thickMoon = phaseThick(moon.y);
  for (int i = 0; i < steps; i++) {
    float s = (float(i) + 1.0) / float(steps), k = s < w ? 1.0 - s / max(w, 1e-4) : (s - w) / max(1.0 - w, 1e-4);
    float next = from + span * (s < w ? low - low * k * k : low + (1.0 - low) * k * k), t = mix(last, next, 0.5), width = next - last; last = next;
    float at = climb(h, mu, t); vec3 thin, lost; float thick; medium(at, thin, thick, lost);
    float up = ((RG + h) * sun.x + t * sun.y) / (RG + at);
    vec3 here = sunShine * (lightAt(at, up) * (thin * thinSun + thick * thickSun) + many(at, up) * (thin + thick));
    if (moonShine.g > 0.0) { up = ((RG + h) * moon.x + t * moon.y) / (RG + at); here += moonShine * (lightAt(at, up) * (thin * thinMoon + thick * thickMoon) + many(at, up) * (thin + thick)); }
    vec3 stay = exp(-lost * width);
    sum += left * here * (1.0 - stay) / max(lost, 1e-9);
    left *= stay;
  }
  return sum;
}
`
// Where a direction lies in the pictures round the horizon. The rows above it and below it never mix.
const AROUND = `
uniform vec4 eyeUp; uniform mat3 airTurn; uniform float airBend, airEven;  // up at the eye and how many metres high it is; from the world into the eye's own east, up, south
vec2 airSpot(vec3 v, vec2 grid) {
  v = airTurn * v;
  float edge = acos(edgeOf(eyeUp.w * 1e-3)), angle = acos(clamp(v.y, -1.0, 1.0)), rows = grid.y * 0.5;
  float y = angle < edge ? rows + pow(max(1.0 - angle / edge, 0.0), airBend) * (rows - 1.0) + 0.5 : rows - 1.0 - pow(max((angle - edge) / (PI - edge), 0.0), airBend) * (rows - 1.0) + 0.5;
  return vec2(atan(v.x, -v.z) / (2.0 * PI) + 0.5, y / grid.y);
}
vec3 airRay(vec2 spot, vec2 grid, out bool down) { // in the eye's own directions
  float edge = acos(edgeOf(eyeUp.w * 1e-3)), rows = grid.y * 0.5, r = floor(spot.y); down = r < rows;
  float s = pow(max((down ? rows - 1.0 - r : r - rows) / (rows - 1.0), 0.0), 1.0 / airBend), angle = down ? edge + (PI - edge) * s : edge * (1.0 - s);
  float a = (spot.x / grid.x - 0.5) * 2.0 * PI; return vec3(sin(angle) * sin(a), cos(angle), -sin(angle) * cos(a));
}
// Where the air begins and ends in a direction, in km.
vec2 airSpan(float h, float mu, bool down) {
  float from = h > RT - RG ? max(meets(h, mu, RT - RG, false), 0.0) : 0.0;
  if (h > RT - RG && meets(h, mu, RT - RG, true) < 0.0) return vec2(0.0);
  float to = down ? meets(h, mu, 0.0, false) : meets(h, mu, RT - RG, true); if (to < 0.0) to = sqrt(h * (2.0 * RG + h));
  return vec2(from, to);
}
float airFar(vec2 span, bool down) { return down ? span.y : min(span.y, span.x + 420.0 + span.x); }
`

const THROUGH = `${ROUND} ${OPEN_END}
in vec2 uv; out vec4 ink;
void main() {
  vec2 at = (uv - vec2(0.5 / 256.0, 0.5 / 64.0)) / vec2(255.0 / 256.0, 63.0 / 64.0);
  float H = sqrt(RT * RT - RG * RG), rho = H * at.y, r = sqrt(rho * rho + RG * RG), h = rho * rho / (r + RG);
  float least = RT - RG - h, d = least + at.x * (rho + H - least), mu = d == 0.0 ? 1.0 : clamp((H * H - rho * rho - d * d) / (2.0 * r * d), -1.0, 1.0);
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 64 + more_; i++) { vec3 thin, lost; float thick; medium(climb(h, mu, (float(i) + 0.5) / 64.0 * d), thin, thick, lost); sum += lost; }
  ink = vec4(exp(-sum * d / 64.0), 1.0);
}`
const MANY_MAKE = `${ROUND} ${OPEN_END}
uniform sampler2D airThrough; in vec2 uv; out vec4 ink;
vec3 lightAt(float h, float mu) { return textureLod(airThrough, throughAt(h, mu), 0.0).rgb * smoothstep(-0.0047, 0.0047, mu - edgeOf(h)); }
void main() {
  vec2 at = floor(gl_FragCoord.xy) / (vec2(${MANY}) - 1.0); float sun = fromLow(at.x), h = max(at.y * at.y * 100.0, 0.002);
  vec3 light = vec3(0.0), share = vec3(0.0);
  for (int i = 0; i < 64 + more_; i++) {
    float mu = (float(i >> 3) + 0.5) / 4.0 - 1.0, phi = (float(i & 7) + 0.5) * PI / 4.0, turn = mu * sun + sqrt(max((1.0 - mu * mu) * (1.0 - sun * sun), 0.0)) * cos(phi);
    float ground = mu < edgeOf(h) ? meets(h, mu, 0.0, false) : -1.0, far = ground > 0.0 ? ground : meets(h, mu, RT - RG, true), last = 0.0; vec3 left = vec3(1.0);
    for (int k = 0; k < 24 + more_; k++) {
      float s = (float(k) + 1.0) / 24.0, next = far * s * s, t = mix(last, next, 0.5), width = next - last; last = next;
      float here = climb(h, mu, t), angle = ((RG + h) * sun + t * turn) / (RG + here); vec3 thin, lost; float thick; medium(here, thin, thick, lost);
      vec3 stay = exp(-lost * width), took = left * (1.0 - stay) / max(lost, 1e-9) * (thin + thick);
      light += took * lightAt(here, angle) / (4.0 * PI); share += took; left *= stay;
    }
    if (ground > 0.0) { float angle = ((RG + h) * sun + far * turn) / RG; light += left * lightAt(0.0, angle) * max(angle, 0.0) * 0.2 / PI; }
  }
  ink = vec4(log2(light / 64.0 / (1.0 - share / 64.0) + 1e-9), 1.0);
}`
// Five sides (up, down, towards the light, away from it, beside it) at eight heights.
const LIGHT_MAKE = `${ROUND} ${LOOK} ${WALK} ${OPEN_END}
in vec2 uv; out vec4 ink;
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy); int side = at.y / 8; float share = float(at.y % 8) / 7.0, h = 0.03 + ${HIGH}.0 * share * share, low = fromLow(float(at.x) / ${LIGHT[0] - 1}.0);
  vec3 normal = side == 0 ? vec3(0, 1, 0) : side == 1 ? vec3(0, -1, 0) : side == 2 ? vec3(1, 0, 0) : side == 3 ? vec3(-1, 0, 0) : vec3(0, 0, 1), sun = vec3(sqrt(max(0.0, 1.0 - low * low)), low, 0.0), sum = vec3(0.0), left;
  for (int i = 0; i < 128 + more_; i++) {
    float mu = 1.0 - (float(i) + 0.5) / 64.0, phi = float(i) * 2.39996; vec3 ray = vec3(sqrt(1.0 - mu * mu) * vec2(cos(phi), sin(phi)), mu).xzy;
    float weight = max(0.0, dot(ray, normal)); if (weight == 0.0) continue;
    bool down = mu < edgeOf(h); float far = down ? meets(h, mu, 0.0, false) : meets(h, mu, RT - RG, true), turn = min(dot(ray, sun), 0.97);
    vec3 glow = walk(h, mu, vec2(low, turn), vec3(1.0), vec2(0.0), vec3(0.0), 0.0, far, 16, left);
    if (down) glow += left * 0.15 / PI * (lightAt(0.0, low) * max(low, 0.0) + many(0.0, low) * 4.0);
    sum += glow * weight;
  }
  ink = vec4(log2(sum * 4.0 * PI / 128.0 + 1e-9), 1.0);
}`
const DOME_MAKE = (grid, steps) => `${ROUND} ${LOOK} ${WALK} ${AROUND}
uniform vec3 sunOwn, moonOwn, sunShine, moonShine; in vec2 uv; out vec4 ink;
void main() {
  bool down; vec3 v = airRay(gl_FragCoord.xy, vec2(${grid}), down), left; float h = max(eyeUp.w * 1e-3, 0.001); vec2 span = airSpan(h, v.y, down);
  if (span.y <= span.x) { ink = vec4(0.0); return; }
  ink = vec4(walk(h, v.y, vec2(sunOwn.y, dot(v, sunOwn)), sunShine, vec2(moonOwn.y, dot(v, moonOwn)), moonShine, span.x, span.y, ${steps}, left), 1.0);
}`
// Several slices at once, each going on from where the one before it ends.
const WAY_MAKE = (grid, many) => `${ROUND} ${LOOK} ${WALK} ${AROUND}
uniform vec3 sunOwn, moonOwn, sunShine, moonShine; uniform float slice; in vec2 uv; ${Array.from({ length: many }, (_, i) => `layout(location = ${i}) out vec4 ink${i}; layout(location = ${many + i}) out vec4 kept${i};`).join(' ')}
void main() {
  bool down; vec3 v = airRay(gl_FragCoord.xy, vec2(${grid.slice(0, 2)}), down), left; float h = max(eyeUp.w * 1e-3, 0.001); vec2 span = airSpan(h, v.y, down);
  bool none = span.y <= span.x; vec3 sum = vec3(0.0), all = vec3(1.0); float last = span.x, whole = airFar(span, down) - span.x, s, t;
  ${Array.from({ length: many }, (_, i) => `
  if (!none) { s = (slice + ${i + 1}.0) / ${grid[2]}.0; t = span.x + whole * ((1.0 - 2.0 * airEven) * s * s + 2.0 * airEven * s); sum += all * walk(h, v.y, vec2(sunOwn.y, dot(v, sunOwn)), sunShine, vec2(moonOwn.y, dot(v, moonOwn)), moonShine, last, t, ${i ? 2 : '5 + int(slice) * 2 / 5'}, left); all *= left; last = t; }
  ink${i} = vec4(sum, 1.0); kept${i} = vec4(all, 1.0);`).join('')}
}`

/**
 * What any shader asks the air. Places are in metres, y up at the origin, the earth is round. All light is written times
 * `exposure`, because a moonlit field is a hundred thousand times darker than a sunlit one.
 */
const ASK = ({ dome, way }) => `${ROUND} ${LOOK} ${AROUND}
uniform sampler2D airLight, airDome; uniform sampler3D airWay, airLeft;
uniform vec3 eye, sunTo, sunLight, moonTo, moonLight; uniform float exposure, night;
float heightOf(vec3 at) { float q = dot(at, at) + 2.0e3 * RG * at.y; return q / (1.0e3 * RG + sqrt(1.0e6 * RG * RG + q)); }
vec3 upAt(vec3 at) { return normalize(at + vec3(0.0, 1.0e3 * RG, 0.0)); }
vec3 sunAt(vec3 at) { return sunLight * lightAt(heightOf(at) * 1e-3, dot(upAt(at), sunTo)) * exposure; }
vec3 moonAt(vec3 at) { return moonLight * lightAt(heightOf(at) * 1e-3, dot(upAt(at), moonTo)) * exposure; }
// What is left in a clear night without a moon: stars, and the air's own faint light.
vec3 airGlow() { return vec3(0.45, 0.62, 1.0) * 4.5e-6 * exposure; }
vec3 airLightAt(float mu, float h, float side) { return exp2(textureLod(airLight, vec2((byLow(mu) * ${LIGHT[0] - 1}.0 + 0.5) / ${LIGHT[0]}.0, (side * 8.0 + sqrt(clamp(h / ${HIGH}.0, 0.0, 1.0)) * 7.0 + 0.5) / ${LIGHT[1]}.0), 0.0).rgb); }
vec3 airLightOn(vec3 up, float h, vec3 n, vec3 to) {
  float mu = dot(up, to), y = dot(n, up); vec3 ahead = normalize(to - up * mu + vec3(1e-5, 0.0, 0.0)); float x = dot(n, ahead);
  return y * y * airLightAt(mu, h, y > 0.0 ? 0.0 : 1.0) + x * x * airLightAt(mu, h, x > 0.0 ? 2.0 : 3.0) + max(1.0 - x * x - y * y, 0.0) * airLightAt(mu, h, 4.0);
}
/** Light from sky and ground on a surface that faces n: irradiance, so what a white, matt one throws back is this over pi. */
vec3 skyAt(vec3 at, vec3 n) {
  vec3 up = upAt(at), sum = vec3(0.0); float h = heightOf(at) * 1e-3; int bodies = moonLight.g > 0.0 ? 2 : 1;
  for (int i = 0; i < bodies; i++) sum += (i == 0 ? sunLight : moonLight) * airLightOn(up, h, n, i == 0 ? sunTo : moonTo); // one place in the text for both, see OPEN_END
  return sum * exposure + airGlow() * PI * (0.6 + 0.4 * dot(n, up));
}
/** The sky in a direction from the eye. Below the horizon: the air in front of the ground there. */
vec3 skyIn(vec3 v) { return textureLod(airDome, airSpot(v, vec2(${dome})), 0.0).rgb + airGlow(); }
/** What the air adds on the way to a place, and what it leaves of three colours. */
vec3 airTo(vec3 at, out vec3 left) {
  vec3 v = at - eye; float d = length(v) * 1e-3; v /= max(d * 1e3, 1e-4); vec2 spot = airSpot(v, vec2(${way.slice(0, 2)}));
  float h = max(eyeUp.w * 1e-3, 0.001); bool down = spot.y < 0.5; float mu = dot(v, eyeUp.xyz); vec2 span = airSpan(h, mu, down); left = vec3(1.0);
  if (d <= span.x || span.y <= span.x) return vec3(0.0);
  float x = clamp((d - span.x) / max(airFar(span, down) - span.x, 1e-5), 0.0, 1.0), s = x / max(airEven + sqrt(max(airEven * airEven + (1.0 - 2.0 * airEven) * x, 0.0)), 1e-5) * ${way[2]}.0;
  vec3 place = vec3(spot, (max(s, 1.0) - 0.5) / ${way[2]}.0), sum = textureLod(airWay, place, 0.0).rgb; left = textureLod(airLeft, place, 0.0).rgb;
  if (s < 1.0) { sum *= s; left = mix(vec3(1.0), left, s); }
  return sum + airGlow() * (1.0 - left.g);
}
vec4 airTo(vec3 at) { vec3 left; vec3 sum = airTo(at, left); return vec4(sum, dot(left, vec3(0.3, 0.5, 0.2))); }
`

export function makeAir(gl, { step = 3 } = {}) {
  const grid = size(step), table = (width, height, more) => texture(gl, { width, height, format: 'rgba16f', ...more })
  const t = { airThrough: table(256, 64), airMany: table(...MANY), airLight: table(...LIGHT), airDome: table(...grid.dome, { wrap: 'around' }), airWay: table(grid.way[0], grid.way[1], { deep: grid.way[2], volume: true, wrap: 'around' }), airLeft: table(grid.way[0], grid.way[1], { deep: grid.way[2], volume: true, wrap: 'around' }) }
  const many = Math.max(1, together(gl, Math.min(8, book(gl).room)) >> 1)
  const make = Object.fromEntries(Object.entries({ through: THROUGH, many: MANY_MAKE, light: LIGHT_MAKE, dome: DOME_MAKE(grid.dome, grid.steps), way: WAY_MAKE(grid.way, many) }).map(([k, f]) => [k, program(gl, WHOLE, f, 'air, ' + k)]))
  let haze = null, before = null, late = false // late: the way still has to follow the dome
  const paint = (to, what, values, layer = 0) => { into(gl, to, layer); what.use().set(values); whole(gl) }
  const air = {
    tables: t, source: ASK(grid),
    values(frame) {
      const { camera: { position: p, exposure }, sun, moon, night } = frame, up = upOf(p), high = Math.max(heightOf(p), 1), east = unit([1 - up[0] * up[0], -up[0] * up[1], -up[0] * up[2]]), south = cross(east, up)
      const airTurn = Float32Array.of(east[0], up[0], south[0], east[1], up[1], south[1], east[2], up[2], south[2]), own = v => [east, up, south].map(a => a[0] * v[0] + a[1] * v[1] + a[2] * v[2])
      return {
        ...t, haze: frame.haze ?? 1, eye: p, eyeUp: [...up, high], airTurn, airBend: 0.5 - 0.2 * smooth(3e4, 1.2e5, high), airEven: 0.9 * smooth(1.5e4, 8e4, high),
        sunTo: sun.towards, sunLight: sun.light, moonTo: moon.towards, moonLight: moon.light, exposure, night,
        sunOwn: own(sun.towards), moonOwn: own(moon.towards), sunShine: sun.light.map(v => v * exposure), moonShine: moon.light.map(v => v * exposure),
      }
    },
    /** Fills the tables for this frame; those that would come out the same are left as they are. `live`: what has hardly changed may be a frame old. */
    ready(frame, v = air.values(frame), live = false) {
      flat(gl)
      if (haze !== v.haze) {
        haze = v.haze; before = null
        paint(t.airThrough, make.through, v); paint(t.airMany, make.many, v); paint(t.airLight, make.light, v)
      }
      const now = Float64Array.from([...v.eyeUp, ...v.sunTo, ...v.moonTo, ...v.sunShine, ...v.moonShine])
      const off = before ? now.reduce((most, x, i) => Math.max(most, Math.abs(x - before[i]) / (i === 3 ? x : i < 10 ? 1 : Math.max(Math.abs(x) * 0.3, 1e-9))), 0) : 1
      const dome = () => { paint(t.airDome, make.dome, v); before = now }
      const way = () => { make.way.use().set(v); for (let i = 0; i < grid.way[2]; i += many) { const some = Array.from({ length: many }, (_, k) => i + k); into(gl, [...some.map(() => t.airWay), ...some.map(() => t.airLeft)], [...some, ...some]); gl.uniform1f(make.way.at('slice'), i); whole(gl) } }
      if (!live || off > 0.03) { dome(); way(); late = false }
      else if (late) { way(); late = false }
      else if (off > 2e-5) { dome(); late = true } // the sun of a third of a second, for a camera that stands still
    },
  }
  return air
}
