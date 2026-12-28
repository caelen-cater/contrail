// From the parts to a picture: the clouds are put together over several frames, laid over sky and ground, and what a
// lens and a film do to all of it comes last.

import { CLOUD } from './clouds.js'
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
  vec4 sum = textureLod(uPast, vec2(b.x, a.y), 0.0) * (w12.x * w0.y) + textureLod(uPast, vec2(a.x, b.y), 0.0) * (w0.x * w12.y) + textureLod(uPast, b, 0.0) * (w12.x * w12.y)
    + textureLod(uPast, vec2(c.x, b.y), 0.0) * (w3.x * w12.y) + textureLod(uPast, vec2(b.x, c.y), 0.0) * (w12.x * w3.y);
  return sum / (w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y);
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
    vec4 far = texelFetch(uFreshDepth, at, 0);
    if (far.y > 0.02) near = min(near, far.x);
  }
  vec4 now = sum / all;
  mean /= voices;
  vec4 wide = sqrt(max(square / voices - mean * mean, 0.0)) * uKeep + 1e-4;
  float far = near < 1.5 ? exp2(near * 20.0) - 1.0 : 200e3;
  vec3 seen = uEye + normalize(uLook * vec3(vAt * 2.0 - 1.0, 1.0)) * far - uGone;
  vec4 clip = uLast * vec4(seen, 1.0);
  vec2 was = clip.xy / clip.w * 0.5 + 0.5;
  ink = now;
  if (uCount < 0.5 || clip.w <= 0.0 || any(lessThan(was, vec2(0.0))) || any(greaterThan(was, vec2(1.0)))) return;
  vec4 old = past(was);
  vec4 off = (old - mean) / wide, size = abs(off);
  float out4 = max(max(size.x, size.y), max(size.z, size.w));
  if (out4 > 1.0) old = mean + (old - mean) / out4;
  ink = mix(old, now, max(1.0 / (uCount + 1.0), 0.12) * sure);
}`

const COMPOSE = CLOUD + GROUND + HEAVEN + `
uniform sampler2D uClouds; uniform mat3 uLook;
in vec2 vAt; out vec4 ink;
void main() {
  vec3 ray = normalize(uLook * vec3(vAt * 2.0 - 1.0, 1.0));
  float mu = dot(ray, uUp);
  vec4 cloud = textureLod(uClouds, vAt, 0.0);
  cloud.a = clamp(cloud.a, 0.0, 1.0);
  vec3 back = domeTo(ray);
  float down = mu < edgeOf(uHeight) ? reach(uHeight, mu, 0.0, false) * 1e3 : -1.0;
  if (down > 0.0) { vec3 at = uEye + ray * down; back += groundAt(at, ray, down) * leftOf(at); }
  else back = heavenTo(ray, back);
  ink = vec4(max(back * cloud.a + cloud.rgb, 0.0), 1.0);
}`

const SMALLER = `
uniform sampler2D uFrom; uniform vec4 uPart; in vec2 vAt; out vec4 ink;
vec3 at(float x, float y) { return textureLod(uFrom, vAt + vec2(x, y) * uPart.zw, 0.0).rgb; }
void main() {
  vec3 middle = at(-1.0, -1.0) + at(1.0, -1.0) + at(-1.0, 1.0) + at(1.0, 1.0);
  vec3 rim = at(-2.0, -2.0) + at(2.0, -2.0) + at(-2.0, 2.0) + at(2.0, 2.0), cross4 = at(0.0, -2.0) + at(0.0, 2.0) + at(-2.0, 0.0) + at(2.0, 0.0);
  ink = vec4(min(middle * 0.125 + rim * 0.03125 + cross4 * 0.0625 + at(0.0, 0.0) * 0.125, vec3(60.0)), 1.0);
}`
const LARGER = `
uniform sampler2D uFrom, uOver; uniform vec4 uPart; uniform float uShare; in vec2 vAt; out vec4 ink;
vec3 at(float x, float y) { return textureLod(uFrom, vAt + vec2(x, y) * uPart.zw, 0.0).rgb; }
void main() {
  vec3 soft = at(0.0, 0.0) * 4.0 + (at(-1.0, 0.0) + at(1.0, 0.0) + at(0.0, -1.0) + at(0.0, 1.0)) * 2.0 + at(-1.0, -1.0) + at(1.0, -1.0) + at(-1.0, 1.0) + at(1.0, 1.0);
  ink = vec4(mix(textureLod(uOver, vAt, 0.0).rgb, soft / 16.0, uShare), 1.0);
}`
const PRINT = `
uniform sampler2D uPicture, uGlare, uBlue; uniform float uExposure, uFrame, uGlow; in vec2 vAt; out vec4 ink;
vec3 film(vec3 c) {
  // Colours that are far too bright run into each other before the curve, as they do on film, so that nothing turns neon.
  const mat3 mixIn = mat3(0.88, 0.06, 0.06, 0.07, 0.87, 0.06, 0.05, 0.05, 0.90), mixOut = mat3(1.156, -0.078, -0.078, -0.091, 1.168, -0.077, -0.065, -0.065, 1.13);
  c = mixIn * c;
  c = c * (2.35 * c + 0.06) / (c * (2.25 * c + 0.78) + 0.12);
  return clamp(mixOut * c, 0.0, 1.0);
}
void main() {
  vec3 c = mix(textureLod(uPicture, vAt, 0.0).rgb, textureLod(uGlare, vAt, 0.0).rgb, uGlow) * uExposure;
  c = film(c);
  c = mix(c * 12.92, 1.055 * pow(max(c, vec3(1e-6)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  float grain = texelFetch(uBlue, ivec2(gl_FragCoord.xy) & 63, 0).r + texelFetch(uBlue, (ivec2(gl_FragCoord.xy) + 23) & 63, 0).r - 1.0;
  ink = vec4(c + grain / 255.0, 1.0);
}`

export function picture(kit, { width, height, share }) {
  const { texture, program, into, cover } = kit
  const low = [Math.ceil(width * share), Math.ceil(height * share)], kind = 'rgba16f'
  const fresh = texture({ kind, width: low[0], height: low[1] }), freshDepth = texture({ kind, width: low[0], height: low[1], near: true })
  let past = texture({ kind, width, height }), next = texture({ kind, width, height })
  const whole = texture({ kind, width, height })
  const resolve = program('resolve', RESOLVE), compose = program('compose', COMPOSE), smaller = program('smaller', SMALLER), larger = program('larger', LARGER), print = program('print', PRINT)
  const steps = []
  for (let w = width, h = height; steps.length < 7 && h > 12;) { w = Math.ceil(w / 2); h = Math.ceil(h / 2); steps.push({ down: texture({ kind, width: w, height: h }), up: texture({ kind, width: w, height: h }) }) }
  const part = ({ width, height }) => [width, height, 1 / width, 1 / height]
  return {
    low, uSize: part(fresh), uFull: part(whole),
    clouds(march, values) {
      into(fresh, freshDepth); march.use(values); cover()
      into(next); resolve.use(values, { uFresh: fresh, uFreshDepth: freshDepth, uPast: past }); cover();
      [past, next] = [next, past]
    },
    finish(values) {
      into(whole); compose.use(values, { uClouds: past }); cover()
      let from = whole
      for (const { down } of steps) { into(down); smaller.use({ uFrom: from, uPart: part(from) }); cover(); from = down }
      for (let i = steps.length - 2; i >= 0; i--) { into(steps[i].up); larger.use({ uFrom: from, uOver: steps[i].down, uPart: part(from), uShare: 0.62 }); cover(); from = steps[i].up }
      into(); print.use(values, { uPicture: whole, uGlare: from }); cover()
    },
  }
}
