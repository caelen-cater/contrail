// From the parts to a picture: what stands behind everything, the glare of a lens, and the film.
import { flat, program, SOUND, target, whole, WHOLE } from './gl.js'
import { HEAVEN } from './weather/heaven.js'

// Behind everything solid: heaven, air, and where the world has no maps, open sea. Clouds and ice lie over it.
const BEHIND = air => `${air} ${HEAVEN}
in vec2 uv; layout(location = 0) out vec4 ink; uniform mat4 fromClip, fromView; uniform vec2 full;
// How far a ray goes through a layer of air, against the longest way that there is through it.
float shell(float h, float mu, float low, float high) {
  float r = (RG + h) * sqrt(max(1.0 - mu * mu, 0.0)); if (mu > 0.0) return 0.0;
  return (sqrt(max((RG + high) * (RG + high) - r * r, 0.0)) - sqrt(max((RG + low) * (RG + low) - r * r, 0.0))) / sqrt((high - low) * (2.0 * RG + high + low));
}
void main() {
  vec4 view = fromClip * vec4(uv * 2.0 - 1.0, 1.0, 1.0); vec3 ray = normalize((fromView * vec4(view.xyz / view.w, 0.0)).xyz), light = vec3(0.0); float before = 1.0;
  float h = max(eyeUp.w * 1e-3, 0.001), mu = dot(ray, eyeUp.xyz), pixel = 2.0 * fromClip[1][1] / full.y;
  if (mu < edgeOf(h)) {
    vec3 at = eye + ray * meets(h, mu, 0.0, false) * 1e3, up = upAt(at); float slope = max(-dot(ray, up), 0.01);
    light = farGround(at, ray, length(at - eye) * pixel / sqrt(slope));
    vec4 lies = under(light, at); light = lies.rgb; before = lies.a;
  } else {
    light = textureLod(airDome, airSpot(ray, vec2(textureSize(airDome, 0))), 0.0).rgb + airGlow() * (1.0 - smoothstep(2e4, 9e4, eyeUp.w)) + heavenTo(ray, pixel);
    // Seen from outside, the highest air has a faint light of its own: a thin green line, and red far above it.
    if (h > 60.0) light += (shell(h, mu, 88.0, 99.0) * vec3(0.30, 1.0, 0.42) + shell(h, mu, 91.0, 95.0) * vec3(0.35, 1.0, 0.45) + 0.5 * shell(h, mu, 210.0, 300.0) * vec3(1.0, 0.16, 0.13)) * 1.0e-5 * exposure * smoothstep(60.0, 180.0, h);
  }
  ink = vec4(light, before);
}`

// The light once more, smaller and smaller, and back up again.
const DOWN = `${SOUND}in vec2 uv; uniform sampler2D light; uniform vec2 texel; uniform float first; layout(location = 0) out vec4 glare;
vec3 at(float x, float y) { vec3 c = textureLod(light, uv + texel * vec2(x, y), 0.0).rgb; if (first < 0.5) return c; return sound(vec4(c, 1.0)) ? c / (1.0 + 0.01 * max(c.r, max(c.g, c.b))) : vec3(0.0); }
void main() { glare = vec4(at(0.0, 0.0) * 0.25 + (at(-1.0, -1.0) + at(1.0, -1.0) + at(-1.0, 1.0) + at(1.0, 1.0)) * 0.125 + (at(-2.0, 0.0) + at(2.0, 0.0) + at(0.0, -2.0) + at(0.0, 2.0)) * 0.0625, 1.0); }`
const UP = `in vec2 uv; uniform sampler2D small, light; uniform vec2 texel; uniform float wide; layout(location = 0) out vec4 glare;
vec3 at(float x, float y) { return textureLod(small, uv + texel * vec2(x, y), 0.0).rgb; }
void main() { glare = vec4(mix(textureLod(light, uv, 0.0).rgb, at(0.0, 0.0) * 0.25 + (at(-1.0, 0.0) + at(1.0, 0.0) + at(0.0, -1.0) + at(0.0, 1.0)) * 0.125 + (at(-1.0, -1.0) + at(1.0, -1.0) + at(-1.0, 1.0) + at(1.0, 1.0)) * 0.0625, wide), 1.0); }`

export function makeGlare(gl, steps = 6) {
  const down = program(gl, WHOLE, DOWN, 'glare, smaller'), up = program(gl, WHOLE, UP, 'glare, larger'), many = steps - 1, downs = Array.from({ length: many }, () => target(gl, ['r11'])), ups = Array.from({ length: many - 1 }, () => target(gl, ['r11'])) // the first is a quarter as wide as the picture
  return {
    size(w, h) { for (let i = 1; i <= many; i++) { const a = Math.max(2, w >> i + 1), b = Math.max(2, h >> i + 1); downs[i - 1].size(a, b); ups[i - 1]?.size(a, b) } },
    /** The glare of a picture, and beside it the whole picture in a few pixels. */
    draw(light) {
      let from = light
      flat(gl)
      downs.forEach((t, i) => { t.bind(); down.use().set({ light: from, first: i ? 0 : 1, texel: [(i ? 1 : 2) / from.width, (i ? 1 : 2) / from.height] }); whole(gl); from = t.texture })
      for (let i = many - 2; i >= 0; i--) { const small = (i === many - 2 ? downs[many - 1] : ups[i + 1]).texture; ups[i].bind(); up.use().set({ small, light: downs[i].texture, texel: [1 / small.width, 1 / small.height], wide: 0.6 }); whole(gl) }
      return { glare: ups[0].texture, few: (downs.findLast(t => t.height >= 5) ?? downs[0]).texture }
    },
  }
}

// The eye gets used to what it sees, a little: worked out from this very picture, so that it can never lag behind.
const FILM_CORNERS = `uniform sampler2D few; uniform vec2 adapt; uniform float night; out vec2 uv; flat out float open_;
void main() {
  float sum = 0.0, square = 0.0;
  for (int y = 0; y < 5; y++) for (int x = 0; x < 9; x++) { float l = log2(0.002 + dot(textureLod(few, (vec2(x, y) + 0.5) / vec2(9.0, 5.0), 0.0).rgb, vec3(0.21, 0.72, 0.07))); sum += l; square += l * l; }
  float mean = sum / 45.0, spread = sqrt(max(square / 45.0 - mean * mean, 0.0)), want = adapt.x / exp2(mean);
  // It opens in the dark, but what is white stays white. And where there is nothing but cloud or fog, that is a white one.
  open_ = clamp(pow(want, want < 1.0 ? adapt.y * 0.9 : adapt.y) * mix(1.0, 2.1, smoothstep(0.22, 0.08, spread) * (1.0 - night)), 0.4, 3.0);
  uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}`
const FILM = `in vec2 uv; flat in float open_; uniform sampler2D light, glare; uniform float night, golden, larger; uniform vec2 inner; layout(location = 0) out vec4 colour;
vec3 film(vec3 c) {
  // Colours that are far too bright run into each other before the curve, as they do on film, so that nothing turns neon.
  const mat3 mixIn = mat3(0.88, 0.06, 0.06, 0.07, 0.87, 0.06, 0.05, 0.05, 0.90), mixOut = mat3(1.156, -0.078, -0.078, -0.091, 1.168, -0.077, -0.065, -0.065, 1.13);
  c = mixIn * c;
  c = c * (2.35 * c + mix(0.06, 0.175, max(smoothstep(0.0, 0.6, night), 0.75 * golden))) / (c * (2.25 * c + 0.78) + 0.12); // when the sun is low or gone, shadows are lifted, as eyes do it
  c = mixOut * c; float grey = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return clamp(mix(vec3(grey), c, 1.0 + 0.26 * golden * (1.0 - 0.5 * grey)), 0.0, 1.0);
}
vec3 seen(vec2 at) {
  if (larger < 1.01) {
    // What was put together from many frames is a little soft: some of the edge comes back, never beyond the neighbours.
    ivec2 i = ivec2(gl_FragCoord.xy), top = ivec2(inner) - 1;
    #define BY(x, y) min(texelFetch(light, clamp(i + ivec2(x, y), ivec2(0), top), 0).rgb, 60.0)
    vec3 c = BY(0, 0), a = BY(-1, 0), b = BY(1, 0), d = BY(0, -1), e = BY(0, 1); return clamp(c + (c - 0.25 * (a + b + d + e)) * 0.55, min(c, min(min(a, b), min(d, e))), max(c, max(max(a, b), max(d, e))));
  }
  // Catmull and Rom's curve, in nine looks.
  vec2 p = at * inner, m = floor(p - 0.5) + 0.5, f = p - m;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f), w = w1 + w2;
  vec2 a = (m - 1.0) / inner, b = (m + w2 / w) / inner, c = (m + 2.0) / inner;
  #define AT(x, y) min(textureLod(light, vec2(x, y), 0.0).rgb, 8.0)
  vec3 e = max(AT(b.x, b.y) * w.x * w.y + AT(b.x, a.y) * w.x * w0.y + AT(a.x, b.y) * w0.x * w.y + AT(c.x, b.y) * w3.x * w.y + AT(b.x, c.y) * w.x * w3.y
    + AT(a.x, a.y) * w0.x * w0.y + AT(c.x, a.y) * w3.x * w0.y + AT(a.x, c.y) * w0.x * w3.y + AT(c.x, c.y) * w3.x * w3.y, 0.0);
  // And some of the edge back, as above.
  vec2 o = 0.8 / inner; vec3 n0 = AT(at.x - o.x, at.y), n1 = AT(at.x + o.x, at.y), n2 = AT(at.x, at.y - o.y), n3 = AT(at.x, at.y + o.y);
  return clamp(e + (e - 0.25 * (n0 + n1 + n2 + n3)) * 0.9, min(e, min(min(n0, n1), min(n2, n3))), max(e, max(max(n0, n1), max(n2, n3))));
}
void main() {
  vec3 c = mix(seen(uv), textureLod(glare, uv, 0.0).rgb, 0.05) * open_;
  // Eyes see little colour in the dark, and that is blue.
  float bright = dot(c, vec3(0.2126, 0.7152, 0.0722)); c = mix(c, bright * vec3(0.62, 0.86, 1.32), 0.5 * night * (1.0 - smoothstep(0.02, 0.6, bright)));
  c = film(c);
  c = mix(c * 12.92, 1.055 * pow(max(c, vec3(1e-6)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  colour = vec4(c + (grain - 0.5) / 255.0, 1.0);
}`

export const makePicture = (gl, air) => ({ behind: program(gl, WHOLE.replace('0.0, 1.0); }', '1.0, 1.0); }'), BEHIND(air.source), 'behind everything'), film: program(gl, FILM_CORNERS, FILM, 'film') })
