// From the parts to a picture: the clouds are put together over several frames, laid over sky and ground, and what a
// lens and a film do to all of it comes last.

import { CLOUD } from './clouds.js'
import { LUCK } from './gl.js'
import { GROUND } from './ground.js'
import { HEAVEN } from './heaven.js'

const RESOLVE = CLOUD + `
uniform sampler2D uFresh, uFreshDepth, uPast;
uniform mat3 uLook; uniform mat4 uLast; uniform vec4 uSize, uFull; uniform vec2 uJitter; uniform vec3 uGone; uniform float uCount, uKeep;
in vec2 vAt; out vec4 ink;
vec4 past(vec2 at) {
  // Catmull and Rom in five samples, so that a picture that is carried along for minutes stays sharp.
  vec2 spot = at * uFull.xy, middle = floor(spot - 0.5) + 0.5, f = spot - middle;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2, a = (middle - 1.0) * uFull.zw, b = (middle + w2 / w12) * uFull.zw, c = (middle + 2.0) * uFull.zw;
  vec4 north = textureLod(uPast, vec2(b.x, a.y), 0.0), west = textureLod(uPast, vec2(a.x, b.y), 0.0), here = textureLod(uPast, b, 0.0), east = textureLod(uPast, vec2(c.x, b.y), 0.0), south = textureLod(uPast, vec2(b.x, c.y), 0.0);
  vec4 sum = north * (w12.x * w0.y) + west * (w0.x * w12.y) + here * (w12.x * w12.y) + east * (w3.x * w12.y) + south * (w12.x * w3.y);
  sum /= w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
  return clamp(sum, min(here, min(min(north, south), min(west, east))), max(here, max(max(north, south), max(west, east))));
}
void main() {
  vec2 spot = vAt * uSize.xy - uJitter;
  ivec2 cell = ivec2(floor(spot)), most = ivec2(uSize.xy) - 1;
  vec4 sum = vec4(0.0), mean = vec4(0.0), square = vec4(0.0);
  float all = 0.0, voices = 0.0, near = 2.0, sure = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 at = clamp(cell + ivec2(x, y), ivec2(0), most);
    vec4 c = texelFetch(uFresh, at, 0);
    vec2 d = vec2(cell + ivec2(x, y)) + 0.5 - spot;
    float w = exp(-dot(d, d) * 7.0), v = exp(-dot(d, d) * 0.6);
    sum += c * w; all += w; sure = max(sure, w);
    mean += c * v; square += c * c * v; voices += v;
    if (x * y == 0) { vec4 far = texelFetch(uFreshDepth, at, 0); if (far.y > 0.02) near = min(near, far.x); }
  }
  vec4 now = sum / all;
  mean /= voices;
  vec4 wide = sqrt(max(square / voices - mean * mean, 0.0)) * uKeep + 1e-4;
  float far = near < 1.5 ? exp2(near * 20.0) - 1.0 : 200e3;
  vec3 seen = uEye + normalize(uLook * vec3(vAt * 2.0 - 1.0, 1.0)) * far - uGone;
  vec4 clip = uLast * vec4(seen, 1.0);
  vec2 was = clip.xy / clip.w * 0.5 + 0.5;
  now = mix(mean, now, smoothstep(0.0, 0.5, sure));   // far from every ray, the neighbours together know best
  ink = mix(now, mean, 0.75);                         // with no past to go by, softer is calmer
  if (uCount < 0.5 || clip.w <= 0.0 || any(lessThan(was, vec2(0.0))) || any(greaterThan(was, vec2(1.0)))) return;
  vec4 old = past(was);
  vec4 off = (old - mean) / wide, size = abs(off);
  float out4 = max(max(size.x, size.y), max(size.z, size.w));
  if (out4 > 1.0) { old = mean + (old - mean) / out4; now = mix(now, mean, 0.8 * min(out4 - 1.0, 1.0)); }
  ink = mix(old, now, max(1.0 / (uCount + 1.0), 0.12) * sure);
}`

// Inside a cloud nothing is left to be seen but the vapour that passes the lens. How deep the eye is in it is asked once.
const COMPOSE_CORNER = CLOUD + `
out vec2 vAt; flat out float vIn;
void main() {
  float h = heightOf(uEye), d = 100.0;
  if (h > uField.w && h < uField.y + 1.0 / uField.z) { vec2 s = shapeAt(uEye, h, 0.0); d = s.x > 0.0 ? s.x : carve(uEye, h, s, 6.0).x; }
  vIn = 1.0 - smoothstep(-45.0, 5.0, d);
  vec2 at = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0; vAt = at; gl_Position = vec4(at * 2.0 - 1.0, 0.0, 1.0);
}`
const VAPOUR = `
uniform sampler2D uForms;
uniform vec4 uFlow; uniform float uWay;  // where the camera goes, how fast, and how far it has come
float vapourTo(vec3 ray) {
  float ahead = dot(ray, uFlow.xyz);
  vec3 side = normalize(cross(uFlow.xyz, vec3(0.31, 0.17, 0.93))), up = cross(uFlow.xyz, side);
  float turn = atan(dot(ray, up), dot(ray, side)) / 6.2831853, open = sqrt(max(1.0 - ahead * ahead, 1e-6)), sum = 0.0;
  for (int i = 0; i < 4; i++) {
    float r = 1.6 * exp2(float(i) * 1.1), z = ahead / open * r, longer = r * 30.0 + uFlow.w * 0.12, here = 1.0 - smoothstep(r * 1.0, r * 7.0, abs(z));
    vec2 at = vec2(turn + float(i) * 0.37, (z + uWay) / longer);
    sum += (textureLod(uForms, at, 4.0).g + textureLod(uForms, at * vec2(2.0, 1.7) + 0.2, 4.0).r - 1.0) * here;
  }
  return sum;
}
`
const BACK = CLOUD + GROUND + HEAVEN + `
uniform mat3 uLook;
in vec2 vAt; out vec4 ink;
void main() {
  vec3 ray = normalize(uLook * vec3(vAt * 2.0 - 1.0, 1.0)), back = domeTo(ray);
  float mu = dot(ray, uUp), down = mu < edgeOf(uHeight) ? reach(uHeight, mu, 0.0, false) * 1e3 : -1.0;
  if (down > 0.0) { vec3 at = uEye + ray * down; back += groundAt(at, ray, down) * leftOf(at); }
  else back = heavenTo(ray, back);
  ink = vec4(back, 1.0);
}`
// Between two pictures of the clouds the wind goes on: they are laid as far along as a cloud at the usual height has come.
const LAY = CLOUD + VAPOUR + `
uniform sampler2D uClouds, uBehind; uniform mat3 uLook; uniform vec3 uBlown;
in vec2 vAt; flat in float vIn; out vec4 ink;
void main() {
  vec3 ray = normalize(uLook * vec3(vAt * 2.0 - 1.0, 1.0));
  vec2 spot = vAt;
  if (dot(uBlown, uBlown) > 0.0) {
    float t = reach(uHeight, dot(ray, uUp), uField.w * 1e-3 + 0.35, uHeight * 1e3 < uField.w + 350.0);
    if (t > 0.0) { vec4 clip = uNow * vec4(uEye + ray * min(t * 1e3, 9e4) - uBlown, 1.0); spot = clip.xy / clip.w * 0.5 + 0.5; }
  }
  vec4 cloud = textureLod(uClouds, spot, 0.0);
  ink = vec4(textureLod(uBehind, vAt, 0.0).rgb * clamp(cloud.a, 0.0, 1.0) + cloud.rgb, 1.0);
  if (vIn > 0.0) ink.rgb *= (1.0 + 1.1 * vIn) * (1.0 + 0.22 * vapourTo(ray) * vIn * smoothstep(0.0, 60.0, uFlow.w));
}`
/** For parts that draw something of their own into the scene: what the clouds leave of a point. Everything that CLOUD can tell comes with it. */
export const SCENE = LUCK + CLOUD + `
uniform sampler2D uClouds, uCloudsFar;
float cloudsLeave(vec3 at) {
  vec4 clip = uNow * vec4(at, 1.0); vec2 spot = clip.xy / clip.w * 0.5 + 0.5;
  vec4 far = textureLod(uCloudsFar, spot, 0.0);
  return far.y > 0.02 && length(at - uEye) > exp2(far.x * 20.0) - 1.0 ? clamp(textureLod(uClouds, spot, 0.0).a, 0.0, 1.0) : 1.0;
}
`

const SMALLER = `
uniform sampler2D uFrom; uniform vec4 uPart; in vec2 vAt; out vec4 ink;
vec3 at(float x, float y) { return textureLod(uFrom, vAt + vec2(x, y) * uPart.zw, 0.0).rgb; }
void main() {
  vec3 middle = at(-1.0, -1.0) + at(1.0, -1.0) + at(-1.0, 1.0) + at(1.0, 1.0);
  vec3 rim = at(-2.0, -2.0) + at(2.0, -2.0) + at(-2.0, 2.0) + at(2.0, 2.0), cross4 = at(0.0, -2.0) + at(0.0, 2.0) + at(-2.0, 0.0) + at(2.0, 0.0);
  ink = vec4(clamp(middle * 0.125 + rim * 0.03125 + cross4 * 0.0625 + at(0.0, 0.0) * 0.125, 0.0, 60.0), 1.0);
}`
const LARGER = `
uniform sampler2D uFrom, uOver; uniform vec4 uPart; uniform float uShare; in vec2 vAt; out vec4 ink;
vec3 at(float x, float y) { return textureLod(uFrom, vAt + vec2(x, y) * uPart.zw, 0.0).rgb; }
void main() {
  vec3 soft = at(0.0, 0.0) * 4.0 + (at(-1.0, 0.0) + at(1.0, 0.0) + at(0.0, -1.0) + at(0.0, 1.0)) * 2.0 + at(-1.0, -1.0) + at(1.0, -1.0) + at(-1.0, 1.0) + at(1.0, 1.0);
  ink = vec4(mix(textureLod(uOver, vAt, 0.0).rgb, soft / 16.0, uShare), 1.0);
}`
// The eye gets used to what it sees, a little: worked out from this very picture, so that it can never lag behind.
const PRINT_CORNER = `
uniform sampler2D uFew; uniform vec2 uAdapt; out vec2 vAt; flat out float vOpen;
void main() {
  float sum = 0.0;
  for (int y = 0; y < 5; y++) for (int x = 0; x < 9; x++) sum += log2(0.002 + dot(textureLod(uFew, (vec2(x, y) + 0.5) / vec2(9.0, 5.0), 0.0).rgb, vec3(0.21, 0.72, 0.07)));
  vOpen = clamp(pow(uAdapt.x / exp2(sum / 45.0), uAdapt.y), 0.6, 3.0);
  vec2 at = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0; vAt = at; gl_Position = vec4(at * 2.0 - 1.0, 0.0, 1.0);
}`
const PRINT = `
uniform sampler2D uPicture, uGlare, uBlue; uniform float uExposure, uFrame, uGlow; in vec2 vAt; flat in float vOpen; out vec4 ink;
vec3 film(vec3 c) {
  // Colours that are far too bright run into each other before the curve, as they do on film, so that nothing turns neon.
  const mat3 mixIn = mat3(0.88, 0.06, 0.06, 0.07, 0.87, 0.06, 0.05, 0.05, 0.90), mixOut = mat3(1.156, -0.078, -0.078, -0.091, 1.168, -0.077, -0.065, -0.065, 1.13);
  c = mixIn * c;
  c = c * (2.35 * c + 0.06) / (c * (2.25 * c + 0.78) + 0.12);
  return clamp(mixOut * c, 0.0, 1.0);
}
void main() {
  vec3 c = mix(max(textureLod(uPicture, vAt, 0.0).rgb, 0.0), textureLod(uGlare, vAt, 0.0).rgb, uGlow) * uExposure * vOpen;
  c = film(c);
  c = mix(c * 12.92, 1.055 * pow(max(c, vec3(1e-6)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  float grain = texelFetch(uBlue, ivec2(gl_FragCoord.xy) & 63, 0).r + texelFetch(uBlue, (ivec2(gl_FragCoord.xy) + 23) & 63, 0).r - 1.0;
  ink = vec4(c + grain / 255.0, 1.0);
}`

export function picture(kit, share) {
  const { texture, program, into, cover, drop } = kit, kind = 'rgba16f'
  const resolve = program('resolve', RESOLVE), back = program('back', BACK), lay = program('lay', LAY, COMPOSE_CORNER), smaller = program('smaller', SMALLER), larger = program('larger', LARGER), print = program('print', PRINT, PRINT_CORNER)
  const part = ({ width, height }) => [width, height, 1 / width, 1 / height]
  let fresh, far, past, next, whole, behind, steps = []
  return {
    get uSize() { return part(fresh) }, get uFull() { return part(whole) },
    /** Makes everything anew that is as large as the display. True if it was needed: nothing is left of the last picture then. */
    fit(width, height) {
      if (whole?.width === width && whole.height === height) return false
      drop(fresh, far, past, next, whole, behind, ...steps.flatMap(({ down, up }) => [down, up]))
      const low = { kind, width: Math.ceil(width * share), height: Math.ceil(height * share) }, full = { kind, width, height }
      fresh = texture(low); far = texture({ ...low, near: true }); past = texture(full); next = texture(full); whole = texture(full); behind = texture(full); steps = []
      for (let w = width, h = height; steps.length < 7 && h > 12;) { w = Math.ceil(w / 2); h = Math.ceil(h / 2); steps.push({ down: texture({ kind, width: w, height: h }), up: texture({ kind, width: w, height: h }) }) }
      return true
    },
    march(what, values) { into(fresh, far); what.use(values); cover() },
    resolve(values) { into(next); resolve.use(values, { uFresh: fresh, uFreshDepth: far, uPast: past }); cover(); [past, next] = [next, past] },
    behind(values) { into(behind); back.use(values); cover() },
    lay(values, parts) {
      const all = { ...values, uClouds: past, uCloudsFar: far, uBehind: behind }
      into(whole); lay.use(all); cover()
      for (const one of parts) { into(whole); one(all, kit) }
    },
    glare() {
      let from = whole
      for (const { down } of steps) { into(down); smaller.use({ uFrom: from, uPart: part(from) }); cover(); from = down }
      for (let i = steps.length - 2; i >= 0; i--) { into(steps[i].up); larger.use({ uFrom: from, uOver: steps[i].down, uPart: part(from), uShare: 0.62 }); cover(); from = steps[i].up }
    },
    print(values) { into(); print.use(values, { uPicture: whole, uGlare: steps[0].up, uFew: steps[steps.length - 1].down }); cover() },
  }
}
