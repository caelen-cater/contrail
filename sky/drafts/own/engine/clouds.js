// The clouds. A field of balls (grow.js) is melted into a volume that says for every point how many metres it is to
// the nearest cloud (minus: how deep it is inside), so that a ray can cross empty sky in a few long steps and creep
// along a rim in short ones. Two sizes of tiled noise then carve that shape: round heads where the cloud still grows,
// torn wisps where it dissolves. A second, coarser volume holds the light: how much cloud there is towards the sun,
// and how much of the sky and of the ground a point can see.

import { AIR } from './air.js'
import { LUCK } from './gl.js'
import { grow } from './grow.js'

// red: heaps of round heads with deep creases between them; green: torn threads; blue: a slow stir for the finer size.
const DETAIL = LUCK + `
uniform float uLayer;
in vec2 vAt; out vec4 ink;
float heads(vec3 at, int cells, int seed) {
  at *= float(cells);
  ivec3 cell = ivec3(floor(at)); vec3 in3 = fract(at); float near = 9.0;
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int z = -1; z <= 1; z++) {
    ivec3 c = ivec3(x, y, z);
    vec3 to = vec3(c) + toss(((cell + c + cells) % cells) + seed * 131) - in3;
    near = min(near, dot(to, to));
  }
  return clamp(1.0 - near, 0.0, 1.0);
}
float lean(ivec3 at, vec3 to) { return dot(toss(at) * 2.0 - 1.0, to); }
float swirl(vec3 at, int cells, int seed) {
  at *= float(cells);
  ivec3 cell = ivec3(floor(at)); vec3 f = fract(at), w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); float sum = 0.0;
  for (int i = 0; i < 8; i++) {
    ivec3 c = ivec3(i & 1, (i >> 1) & 1, i >> 2);
    vec3 b = mix(1.0 - w, w, vec3(c));
    sum += b.x * b.y * b.z * lean(((cell + c) % cells) + seed * 173, f - vec3(c));
  }
  return sum;
}
void main() {
  vec3 at = vec3(vAt, uLayer);
  vec3 slow = vec3(swirl(at, 4, 1), swirl(at, 4, 2), swirl(at, 4, 3));
  vec3 bent = at + slow * 0.05 + vec3(swirl(at, 8, 4), swirl(at, 8, 5), swirl(at, 8, 6)) * 0.022;
  float round4 = heads(at + slow * 0.03, 4, 7), round8 = heads(bent, 8, 8), round16 = heads(bent, 16, 9), round32 = heads(bent, 32, 10);
  float big = round4 * 0.5 + round8 * 0.28 + round16 * 0.15 + round32 * 0.07;
  vec3 far = at + slow * 0.16 + vec3(swirl(at, 8, 11), swirl(at, 8, 12), swirl(at, 8, 13)) * 0.07;
  float torn = 1.0 - abs(swirl(far, 5, 14)) * 2.6 - abs(swirl(far, 11, 15)) * 1.1 - abs(swirl(far, 23, 16)) * 0.5;
  ink = vec4(clamp((big - 0.42) / 0.48, 0.0, 1.0), clamp(torn, 0.0, 1.0), slow.x * 0.8 + 0.5, 1.0);
}`

const LOW = 400, WIDE = 900            // metres that the volume can tell: 400 inside to 500 outside
const MELT = 42                        // metres over which two balls run into each other
const FINE = [51, 337]                 // how often the noise repeats across the field, for its two sizes

const BALL_CORNER = `
layout(location = 0) in vec4 aBall; layout(location = 1) in float aKind;
uniform float uSize;
out vec3 vTo; flat out vec2 vBall;
void main() {
  float r = aBall.w, wide = min(500.0, r * 1.3 + 130.0), side = sqrt(max(0.0, (r + wide) * (r + wide) - aBall.z * aBall.z));
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  vTo = vec3(corner * side, aBall.z); vBall = vec2(r, aKind);
  gl_Position = vec4((aBall.xy + corner * side) / uSize * 2.0 - 1.0, 0.0, 1.0);
}`
const BALL = `
in vec3 vTo; flat in vec2 vBall; out vec4 ink;
void main() { float near = exp(-clamp(length(vTo) - vBall.x, -400.0, 500.0) / ${MELT}.0); ink = vec4(near, near * vBall.y, 0.0, 0.0); }`
// Read back a little bent and swollen, so that nobody can tell that these were balls.
const MELTED = `
uniform sampler2D uHeap; uniform sampler3D uDetail; uniform float uSize, uHigh; in vec2 vAt; out vec4 ink;
void main() {
  vec3 at = vec3(vAt, uHigh / uSize);
  vec2 bend = vec2(textureLod(uDetail, at * 19.0, 0.0).b, textureLod(uDetail, at * 19.0 + vec3(0.37, 0.61, 0.13), 0.0).b) - 0.5;
  bend += (vec2(textureLod(uDetail, at * 47.0, 0.0).b, textureLod(uDetail, at * 47.0 + vec3(0.71, 0.23, 0.53), 0.0).b) - 0.5) * 0.45;
  // Between the points of the heap it is distances that have to be mixed, not their exponentials, or every point leaves a dent.
  ivec2 wide = textureSize(uHeap, 0); vec2 spot = (vAt + bend * 330.0 / uSize) * vec2(wide) - 0.5, part = fract(spot); float d = 0.0, kind = 0.0;
  for (int i = 0; i < 4; i++) {
    ivec2 c = ivec2(i & 1, i >> 1);
    vec2 near = texelFetch(uHeap, ((ivec2(floor(spot)) + c) % wide + wide) % wide, 0).rg, w = mix(1.0 - part, part, vec2(c));
    d += w.x * w.y * (near.x > 0.0 ? clamp(-log(near.x) * ${MELT}.0, -${LOW}.0, 500.0) : 500.0); kind += w.x * w.y * (near.x > 0.0 ? near.y / near.x : 0.5);
  }
  d += (0.62 - textureLod(uDetail, at * 13.0, 1.0).r) * 120.0;
  ink = vec4(clamp((d + ${LOW}.0) / ${WIDE}.0, 0.0, 1.0), kind, 0.0, 1.0);
}`

// How far a ray may go without a look, for every cell of a coarse grid: first which cells hold a cloud, or could once it
// has swollen, then again and again the way from one cell to the next.
const CELLS = [128, 16], ROUNDS = 9
const HELD = `
uniform sampler3D uShape; uniform float uLayer; in vec2 vAt; out vec4 ink;
void main() {
  ivec3 size = textureSize(uShape, 0), each = size / ivec3(${CELLS[0]}, ${CELLS[0]}, ${CELLS[1]}), from = ivec3(ivec2(gl_FragCoord.xy), int(uLayer)) * each; float near = 1.0;
  for (int x = 0; x < each.x; x++) for (int y = 0; y < each.y; y++) for (int z = 0; z < each.z; z++) near = min(near, texelFetch(uShape, from + ivec3(x, y, z), 0).r);
  ink = vec4(near * ${WIDE}.0 - ${LOW}.0 < 170.0 ? 0.0 : 1.0);
}`
const FREE = `
uniform sampler3D uCells; uniform float uLayer; uniform vec2 uCell; in vec2 vAt; out vec4 ink;
void main() {
  ivec3 here = ivec3(ivec2(gl_FragCoord.xy), int(uLayer)); float way = 1.0;
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int z = -1; z <= 1; z++) {
    ivec3 there = here + ivec3(x, y, z);
    if (there.z < 0 || there.z >= ${CELLS[1]}) continue;
    there.xy = (there.xy + ${CELLS[0]}) % ${CELLS[0]};
    way = min(way, texelFetch(uCells, there, 0).r + length(vec3(x, y, z) * uCell.xxy) / 2550.0);
  }
  ink = vec4(way);
}`

/** What any other shader needs to ask the clouds. */
export const CLOUD = AIR + `
uniform sampler3D uShape, uDetail, uLit;
uniform vec4 uField;                     // one over its width, its foot, one over its height, where the clouds stand
uniform vec3 uDrift;                     // how far the wind has carried them, and how far their rims have risen
uniform vec4 uSwell;                     // slow waves in which they grow and shrink
uniform vec3 uBody;                      // how dense they are, how much is carved, metres that all of them gain
uniform vec3 uGrain;                     // how fine the volumes are: metres of the shape, noise in 128ths, layers of light
const float KAPPA = 0.125;
float swellAt(vec2 at) { return uBody.z + 45.0 * (sin(at.x * 1.153e-4 + uSwell.x) + sin(at.y * 0.913e-4 + at.x * 0.31e-4 + uSwell.y) + sin((at.x - at.y) * 0.427e-4 + uSwell.z)); }
vec3 inField(vec3 at, float h) { return vec3((at.xz - uDrift.xy) * uField.x, (h - uField.y) * uField.z); }
vec2 shapeAt(vec3 at, float h, float lod) {
  vec2 s = textureLod(uShape, inField(at, h), lod).rg;
  return vec2(s.x * ${WIDE}.0 - ${LOW}.0 - swellAt(at.xz), s.y);
}
// Shape in, shape out: x is the distance to the carved rim, y how much a point sticks out (1) or lies in a crease (0),
// z how torn the rim is there, w how dense the cloud is inside. A cloud grows and dissolves at the same time, in different places.
vec4 carve(vec3 at, float h, vec2 s, float px) {
  vec3 q = vec3(at.xz - uDrift.xy, h - uDrift.z) * uField.x;
  vec4 a = textureLod(uDetail, q * ${FINE[0]}.0, max(0.0, log2(px * uGrain.y * ${(FINE[0] * 128 / 32768).toFixed(6)})));
  float kind = clamp(s.y + smoothstep(0.52, 0.8, a.b) * 0.55, 0.0, 1.0), eat = mix(1.0 - a.r, 1.0 - a.g, kind * 0.8) * uBody.y * mix(1.0, 1.2, kind), relief = a.r, full = 0.55 + 0.45 * smoothstep(0.2, 0.7, a.g);
  if (px < 5.0) {
    vec4 b = textureLod(uDetail, q * ${FINE[1]}.0 + (a.bgr - 0.5) * vec3(0.35, 0.12, 0.2), max(0.0, log2(px * uGrain.y * ${(FINE[1] * 128 / 32768).toFixed(6)})));
    float fine = 1.0 - smoothstep(2.0, 5.0, px);
    eat += mix(1.0 - b.r, 1.0 - b.g, kind * 0.7) * uBody.y * mix(0.24, 0.4, kind) * fine;
    relief = mix(relief, b.r, 0.35 * fine);
    full *= mix(1.0, 0.3 + 0.9 * b.g, fine);
  }
  // Underneath a cloud is flat and calm.
  float foot = uField.w + (a.b - 0.5) * 50.0 - h, up = smoothstep(0.0, 280.0, -foot);
  return vec4(max(s.x + eat * mix(0.62, 1.0, up), foot), mix(0.75, relief, 0.4 + 0.6 * up), kind, full);
}
// Extinction per metre.
float bodyAt(float d, float kind, float h, float px) {
  float soft = mix(9.0, 70.0, kind) + px * 1.2;
  return uBody.x * smoothstep(0.0, 1.0, -d / soft) * mix(1.0, 0.45, kind) * mix(0.35, 1.0, smoothstep(0.0, 500.0, h - uField.w));
}
float litSun(vec4 lit) { return -6.0 * log(max(1.0 - lit.r, 0.004)); }
// Optical depth of the clouds towards the sun, for any point below, in or above them.
float overAt(vec3 at) {
  float h = heightOf(at), up = dot(upAt(at), uKey), foot = uField.y + 0.5 / uField.z / uGrain.z;
  if (h < foot) { if (up < 0.002) return 0.0; at += uKey * (foot - h) / up; h = foot; }
  if ((h - uField.y) * uField.z > 1.0) return 0.0;
  return litSun(textureLod(uLit, inField(at, h), 0.0));
}
float shadeAt(vec3 at) { float over = overAt(at); return exp(-over) + 0.25 * (1.0 - exp(-over)) / (1.0 + KAPPA * over); }
`

// The coarse cloud that light sees from afar.
const COARSE = `
uniform sampler3D uShape; uniform vec4 uField; uniform vec3 uBody, uGrain, uKeyFlat; uniform float uLayer;
in vec2 vAt; out vec4 ink;
float haze(vec3 at, float wide) {
  float y = (at.z - uField.y) * uField.z;
  if (y < 0.0 || y > 1.0) return 0.0;
  vec2 s = textureLod(uShape, vec3(at.xy * uField.x, y), max(0.0, log2(wide / uGrain.x))).rg;
  float d = s.x * ${WIDE}.0 - ${LOW}.0 - uBody.z + uBody.y * 0.45, soft = 45.0 + wide * 0.3;
  return uBody.x * smoothstep(-1.0, 1.0, -d / soft) * mix(1.0, 0.45, s.y) * mix(0.35, 1.0, smoothstep(0.0, 500.0, at.z - uField.w)) * step(uField.w, at.z);
}
float along(vec3 at, vec3 ray, float far, int steps) {
  float sum = 0.0, last = 0.0;
  for (int i = 0; i < steps; i++) { float s = (float(i) + 1.0) / float(steps), next = far * s * s, wide = next - last; sum += haze(at + ray * (last + wide * 0.5), wide) * wide; last = next; }
  return sum;
}
const vec3 AROUND[5] = vec3[5](vec3(0.81, 0.0, 0.59), vec3(0.25, 0.77, 0.59), vec3(-0.655, 0.476, 0.59), vec3(-0.655, -0.476, 0.59), vec3(0.25, -0.77, 0.59));
void main() {
  vec3 at = vec3(vAt / uField.x, uField.y + uLayer / uField.z);
  float roof = uField.y + 1.0 / uField.z;
`
const LIT_SUN = COARSE + `
  float far = min((roof - at.z) / max(uKeyFlat.z, 0.03), 30000.0);
  ink = vec4(1.0 - exp(-along(at, uKeyFlat, far, 30) / 6.0), 0.0, 0.0, 0.0);
}`
const LIT_AROUND = COARSE + `
  float over = 0.3 / (1.0 + 0.13 * along(at, vec3(0.0, 0.0, 1.0), 2200.0, 7)), under = 0.3 / (1.0 + 0.13 * along(at, vec3(0.0, 0.0, -1.0), 1600.0, 6));
  for (int i = 0; i < 5; i++) {
    over += 0.14 / (1.0 + 0.13 * along(at, AROUND[i], 2600.0, 6));
    under += 0.14 / (1.0 + 0.13 * along(at, vec3(AROUND[i].xy, -AROUND[i].z), 1800.0, 5));
  }
  ink = vec4(0.0, over, under, 0.0);
}`

// One picture of the clouds, smaller than the display: light and what is left of what is behind, and how far away it is.
const MARCH = CLOUD + `
uniform sampler2D uBlue; uniform sampler3D uFree;
uniform mat3 uLook; uniform vec4 uSize; uniform vec2 uJitter; uniform float uSpare; uniform float uFrame, uPixel, uStride;
layout(location = 0) out vec4 ink; layout(location = 1) out vec4 depth;
float lobe(float c, float g) { return 0.0795775 * (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * c, 1.5); }
void main() {
  vec2 screen = (gl_FragCoord.xy + uJitter) * uSize.zw * 2.0 - 1.0;
  vec3 ray = normalize(uLook * vec3(screen, 1.0));
  float dither = fract(texelFetch(uBlue, ivec2(gl_FragCoord.xy) & 63, 0).r + uFrame * 0.61803399);
  float mu = dot(ray, uUp), roof = uField.y + 1.0 / uField.z, high = uHeight * 1e3;
  float floorAt = mu < edgeOf(uHeight) ? reach(uHeight, mu, 0.0, false) * 1e3 : 1e9;
  float t = 0.0, end;
  if (high > roof) {
    t = reach(uHeight, mu, roof * 1e-3, false) * 1e3;
    end = t < 0.0 ? -1.0 : reach(uHeight, mu, roof * 1e-3, true) * 1e3;
  } else {
    if (high < uField.w - 40.0) t = reach(uHeight, mu, (uField.w - 40.0) * 1e-3, true) * 1e3;
    end = reach(uHeight, mu, roof * 1e-3, true) * 1e3;
  }
  end = min(end, min(floorAt, 260e3));
  ink = vec4(0.0, 0.0, 0.0, 1.0); depth = vec4(0.0);

  float turn = dot(ray, uKey), left = 1.0, way = 0.0, ways = 0.0;
  float tight = lobe(turn, 0.82) * 0.72 + lobe(turn, -0.25) * 0.28, loose = lobe(turn, 0.42), even = 0.0795775;
  int seen2 = 0;
  vec3 light = vec3(0.0), sum = vec3(0.0), sun = vec3(0.0), over = vec3(0.0), under = vec3(0.0);
  float known = -1e9;
  t = t < 0.0 ? 1e9 : t + dither * max(4.0, t * uStride);
  bool open = true; float wasAt = t, wasOut = 0.0;
  int i = 0; float creeping = 0.0;
  for (; i < STEPS && t < end; i++) {
    vec3 at = uEye + ray * t;
    // Who creeps along the flank of a cloud for long has to hurry in the end, or the flank would show holes.
    float late = creeping / float(STEPS), h = heightOf(at), px = t * uPixel, fine = max(4.0, t * uStride) * (1.0 + 1.6 * float(i) / float(STEPS) + late * (2.0 + late * late * 40.0));
    float climbs = dot(ray, upAt(at));
    if (h > roof + 1.0 && t > 1.0 && climbs > 0.0) break;
    if (h < uField.w - 26.0 && climbs < 0.0) break;             // under all of them, on the way down
    vec2 s = shapeAt(at, h, max(0.0, log2(px / uGrain.x)));
    if (s.x > 0.0) {
      wasAt = t; wasOut = s.x; open = true;
      // The balls were melted only so far around themselves: beyond that the coarse grid knows better.
      t += max(min(s.x * 0.9, 140.0), fine * 0.7);
      if (s.x > 120.0) t = max(t, wasAt + texture(uFree, inField(at, h)).r * 2346.0 - uSpare);
      continue;
    }
    vec4 c = carve(at, h, s, px);
    float body = c.x < 0.0 ? bodyAt(c.x, c.z, h, px) * c.w : 0.0;
    if (body < 1e-5) { creeping++; wasAt = t; wasOut = max(c.x, 0.0); t += max(c.x * 0.6, fine * 0.5); open = true; continue; }
    // Every ray meets the rim at another depth of its first step, or the steps would show as rings.
    if (open) { open = false; t = mix(wasAt, t, wasOut / (wasOut - c.x)) + (0.08 + 0.92 * dither) * fine; continue; }
    float width = fine * (1.0 + 1.5 * (1.0 - left));
    if (t - known > 600.0) {
      known = t;
      sun = sunAt(at);
      vec3 beside = aroundAt(h, 4.0) * 0.5 + aroundAt(h, 2.0) * 0.25 + aroundAt(h, 3.0) * 0.25;
      over = mix(aroundAt(h, 0.0), beside, 0.5); under = mix(aroundAt(h, 1.0), beside, 0.35);
    }
    // Deep in a cloud, where little of it is seen any more, two samples share one look at the sun.
    if (left > 0.55 || (seen2++ & 1) == 0) {
      float depthTo = 0.0, reachTo = 0.0, first = max(7.0, fine), slope = 0.0, luck = fract(dither + float(i) * 0.7548777);
      for (int k = 0; k < 4; k++) {
        float wide = first * exp2(float(k) * 1.15), off = reachTo + wide * (0.15 + 0.7 * fract(luck + float(k) * 0.5698403));
        vec3 there = at + uKey * off;
        float hh = h + uKey.y * off;
        reachTo += wide;
        vec2 ss = shapeAt(there, hh, 0.0); vec4 cc = vec4(ss.x + uBody.y * 0.45, 0.5, ss.y, 0.7);
        if (ss.x < 0.0) {
          if (k < 3) cc = carve(there, hh, ss, max(px, wide * 0.35));
          depthTo += bodyAt(cc.x, cc.z, hh, px) * cc.w * wide;
        }
        if (k < 3) slope += clamp((cc.x - c.x) / max(off, 5.0), -1.0, 1.0) * (k == 1 ? 0.4 : 0.3);
      }
      vec3 beyond = at + uKey * reachTo;
      depthTo += litSun(textureLod(uLit, inField(beyond, h + uKey.y * reachTo), 0.0));
      vec4 lit = textureLod(uLit, inField(at, h), 0.0);
      // How squarely the sun meets the rim here: light that is scattered often remembers that, and little else.
      float deep = smoothstep(20.0, 110.0, -c.x), facing = mix(0.32 + 0.68 * smoothstep(-0.35, 1.0, slope), 0.62, deep);
      float crease = mix(c.y, 0.7, deep), built = 3.4 * facing * mix(0.6, 1.0, smoothstep(0.0, 50.0, -c.x)) * mix(0.75, 1.0, crease);
      light = sun * (tight * exp(-depthTo) + 0.45 * loose * exp(-depthTo * 0.3) + even * built / (1.0 + depthTo * (KAPPA + depthTo * 9e-4)))
        + (over * pow(lit.g, 0.7) + under * pow(lit.b, 0.7)) * 0.31831 * 0.45 * mix(0.55, 1.0, crease);
    }
    float stay = exp(-body * width);
    sum += left * (1.0 - stay) * light;
    way += left * (1.0 - stay) * t; ways += left * (1.0 - stay);
    left *= stay;
    if (left < 0.015) { left = 0.0; break; }
    t += width;
  }
  if (i >= STEPS && t < end && creeping > 0.15 * float(STEPS) && heightOf(uEye + ray * t) > uField.w + 60.0) {
    // Out of steps in the folds of a flank: what lies behind them is cloud, lit as far as the coarse volume knows.
    if (ways < 0.1) {
      vec3 at = uEye + ray * t; float h = heightOf(at), depthTo = litSun(textureLod(uLit, inField(at + uKey * 120.0, h + uKey.y * 120.0), 0.0)); vec4 lit = textureLod(uLit, inField(at, h), 0.0);
      sum = sunAt(at) * (even * 1.7 / (1.0 + depthTo * (KAPPA + depthTo * 9e-4))) + (mix(aroundAt(h, 0.0), aroundAt(h, 4.0), 0.5) * pow(lit.g, 0.7) + aroundAt(h, 1.0) * pow(lit.b, 0.7)) * 0.11;
      way = t; ways = 1.0;
    } else sum /= ways;
    left = 0.0;
  }
  float far = ways > 1e-4 ? way / ways : 0.0;
  if (ways > 1e-4) {
    vec3 seen = uEye + ray * far;
    ink = vec4(sum * leftOf(seen) + airTo(seen).rgb * (1.0 - left), left);
    depth = vec4(log2(1.0 + far) / 20.0, ways, 0.0, 0.0);
  }
#if SHAFTS > 0
  // The air was lit as if there were no clouds. What they keep from it is taken away again: shafts, and dusk under a deck.
  float ends = min(left < 0.03 ? far : floorAt, 45e3), thinly = phaseThin(turn), thickly = phaseThick(min(turn, 0.985));
  vec3 less = vec3(0.0), lessFar = vec3(0.0), gone = vec3(0.0);
  for (int i = 0; i < SHAFTS; i++) {
    float s = (float(i) + dither) / float(SHAFTS), t = ends * s * s, width = ends * 2.0 * s / float(SHAFTS);
    vec3 at = uEye + ray * t;
    float h = heightOf(at);
    if (h < roof) {
      vec3 thin, lost; float thick;
      medium(h * 1e-3, thin, thick, lost);
      float angle = dot(upAt(at), uKey), dark = 1.0 - exp(-overAt(at));
      less += exp(-gone - t * 5e-5) * width * 1e-3 * dark * (lightAt(h * 1e-3, angle) * (thin * thinly + thick * thickly) + 0.5 * many(h * 1e-3, angle) * (thin + thick));
      gone += lost * width * 1e-3;
    }
    if (t < far) lessFar = less;
  }
  // Light comes into such air from the sides too, which nobody counts here: some of it always stays.
  ink.rgb -= min(uKeyLight * lessFar, airTo(uEye + ray * max(far, 1.0)).rgb * 0.4 * exp(-far * 2.5e-5)) * (1.0 - left) + min(uKeyLight * less, domeTo(ray) * 0.4) * left;
#endif
}`

/** `tasks` are the pieces of the making, in order, each of them a few milliseconds long: they may be done in one go or between frames. */
export function clouds(kit, { seed, weather, fineness }) {
  const { gl, texture, program, into, cover, mips, drop } = kit
  const { size, foot, roof, base } = weather, { across, tall, lit: [litAcross, litTall], noise } = fineness
  const field = grow({ ...weather, seed }), tasks = []

  const uDetail = texture({ kind: 'rgb10', width: noise, height: noise, deep: noise, wrap: 'repeat', mips: true })
  const detail = program('detail', DETAIL)
  for (let i = 0; i < noise; i++) tasks.push(() => { into([uDetail, i]); detail.use({ uLayer: (i + 0.5) / noise }); cover() })
  tasks.push(() => mips(uDetail))

  const uShape = texture({ kind: 'rg8', width: across, height: across, deep: tall, wrap: 'repeat', tall: true, mips: true })
  const heap = texture({ kind: 'rg16f', width: across, height: across, wrap: 'repeat' }), ball = program('ball', BALL, BALL_CORNER), melted = program('melted', MELTED)
  const heaps = gl.createVertexArray(), room = gl.createBuffer(), step = (roof - foot) / tall
  gl.bindVertexArray(heaps)
  gl.bindBuffer(gl.ARRAY_BUFFER, room)
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 20, 0); gl.vertexAttribDivisor(0, 1)
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 20, 16); gl.vertexAttribDivisor(1, 1)
  gl.bindVertexArray(kit.plain)
  for (let i = 0; i < tall; i++) tasks.push(() => {
    const y = foot + (i + 0.5) * step, list = []
    for (const [x, by, z, r, kind] of field.balls) {
      const wide = r + Math.min(500, r * 1.3 + 130), up = y - by
      if (Math.abs(up) >= wide) continue
      const side = Math.sqrt(wide * wide - up * up)
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        const px = x + a * size, pz = z + b * size
        if (px + side > 0 && px - side < size && pz + side > 0 && pz - side < size) list.push(px, pz, up, r, kind)
      }
    }
    gl.bindVertexArray(heaps)
    into(heap)
    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0])
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE)
    gl.bindBuffer(gl.ARRAY_BUFFER, room)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(list), gl.STREAM_DRAW)
    ball.use({ uSize: size })
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, list.length / 5)
    gl.disable(gl.BLEND)
    gl.bindVertexArray(kit.plain)
    into([uShape, i]); melted.use({ uHeap: heap, uDetail, uSize: size, uHigh: y }); cover()
  })
  tasks.push(() => { mips(uShape); drop(heap); gl.deleteBuffer(room); gl.deleteVertexArray(heaps) })

  const cell = [size / CELLS[0], (roof - foot) / CELLS[1]], cells = [0, 1].map(() => texture({ kind: 'r8', width: CELLS[0], height: CELLS[0], deep: CELLS[1], wrap: 'repeat', tall: true, near: true }))
  const held = program('held', HELD), free = program('free', FREE)
  for (let round = 0; round <= ROUNDS; round++) tasks.push(() => {
    for (let i = 0; i < CELLS[1]; i++) {
      into([cells[round % 2], i])
      if (round) free.use({ uCells: cells[(round + 1) % 2], uLayer: i, uCell: cell }); else held.use({ uShape, uLayer: i })
      cover()
    }
  })
  tasks.push(() => drop(cells[(ROUNDS + 1) % 2]))
  const uFree = cells[ROUNDS % 2]

  const uLit = texture({ kind: 'rgba8', width: litAcross, height: litAcross, deep: litTall, wrap: 'repeat', tall: true })
  const litSun = program('litSun', LIT_SUN), litAround = program('litAround', LIT_AROUND)
  const values = { uField: [1 / size, foot, 1 / (roof - foot), base], uGrain: [size / across, noise / 128, litTall] }
  /** Works out the light of one layer of the volume for a direction of the sun, and once also what it sees of sky and ground. */
  const shine = (layer, [x, y, z], uBody, first) => {
    const all = { uShape, ...values, uBody, uKeyFlat: [x, z, y], uLayer: (layer + 0.5) / litTall }
    into([uLit, layer])
    gl.colorMask(true, false, false, false); litSun.use(all); cover()
    if (first) { gl.colorMask(false, true, true, false); litAround.use(all); cover() }
    gl.colorMask(true, true, true, true)
  }
  return { field, tasks, litTall, shine, pictures: { uDetail, uShape, uLit, uFree }, values: { ...values, uSpare: Math.hypot(cell[0], cell[0], cell[1]) }, drop: () => drop(uDetail, uShape, uLit, uFree) }
}

export const march = ({ steps, shafts }) => MARCH.replaceAll('STEPS', steps).replaceAll('SHAFTS', shafts)
