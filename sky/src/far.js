// The earth from far above: one picture of 5200 km, drawn once at the start. It has the coasts beyond the maps of the world,
// large weather, and the towns that shine at night. A smaller picture, which repeats, gives all of it its grain.
import { flat, into, program, texture, WHOLE } from './gl.js'

/** Half as wide as the picture is, in metres. */
const REACH = 2600e3
/** Where the world has its own maps, and how wide they are to each side. */
const HOME = [3200, -26000], OWN = 262144

const NOISE = `
int corner(int i, int j) { uint h = uint(i) * 0x9e3779b1u ^ uint(j) * 0x85ebca77u; h = (h ^ (h >> 15)) * 0x2c1b3c6du; return int((h ^ (h >> 13)) & 255u); }
vec2 lean(int c) { float a = float(c) / 256.0 * 6.2831853; return 1.6 * vec2(cos(a), sin(a)); }
// The same noise as in world/make/noise.js, so that the coast goes on where the maps end.
float noise(vec2 p, int seed) {
  vec2 i = floor(p), f = p - i, s = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); int a = int(i.x) + seed * 7919, b = int(i.y) - seed * 10473;
  return mix(mix(dot(lean(corner(a, b)), f), dot(lean(corner(a + 1, b)), f - vec2(1, 0)), s.x), mix(dot(lean(corner(a, b + 1)), f - vec2(0, 1)), dot(lean(corner(a + 1, b + 1)), f - vec2(1, 1)), s.x), s.y);
}
float many(vec2 p, int seed, int octaves, float keep) { float sum = 0.0, w = 1.0; for (int i = 0; i < octaves; i++) { sum += w * noise(p, seed + i); p = mat2(1.6, 1.2, -1.2, 1.6) * p; w *= keep; } return sum; }
`
const MAP = seed => `${NOISE}
in vec2 uv; layout(location = 0) out vec4 ink; const int SEED = ${seed};
void main() {
  vec2 p = (uv * 2.0 - 1.0) * ${REACH}.0, town = vec2(${HOME}.0);
  // The coast as world/make/land.js draws it, and beyond its maps larger seas and countries.
  vec2 q = p + 2600.0 * vec2(noise(p / 11000.0, SEED + 7), noise(p / 11000.0, SEED + 8));
  float near = q.x - 1500.0 - 12500.0 * noise(vec2(q.y / 61000.0, 0.3), SEED) - 7200.0 * noise(vec2(q.y / 21000.0, 4.7), SEED + 1) + 5200.0 * noise(q / 15000.0, SEED + 2);
  vec2 w = p + 90000.0 * vec2(many(p / 520000.0, 41, 3, 0.5), many(p / 520000.0, 51, 3, 0.5));
  float wide = 330000.0 * (many(w / 980000.0 + 0.37, 31, 7, 0.52) + 0.24 * (1.0 - smoothstep(-900e3, 900e3, -p.x)) - 0.10), far = smoothstep(150e3, 420e3, length((p - town) * vec2(1.0, 0.8)));
  float coast = mix(near, wide, far), land = clamp(coast / 5200.0 + 0.5, 0.0, 1.0);
  // Weather: fronts that wind themselves round lows, and fields of heaps between them.
  vec2 c = p; for (int i = 0; i < 3; i++) { vec2 m = i == 0 ? vec2(1050e3, -620e3) : i == 1 ? vec2(-900e3, -1300e3) : vec2(-300e3, 1500e3), d = c - m; float r = length(d) / (i == 0 ? 430e3 : 600e3), a = (i == 1 ? -1.7 : 2.3) * exp(-r * r); c = m + mat2(cos(a), sin(a), -sin(a), cos(a)) * d; }
  c += 150e3 * vec2(many(c / 520e3, 71, 4, 0.6), many(c / 520e3, 81, 4, 0.6));
  float field = many(c / 640e3, 101, 7, 0.62), front = exp(-17.64 * pow(abs(many(c / vec2(1500e3, 900e3), 91, 3, 0.5)), 2.0)), broken = many(p / 90e3, 105, 5, 0.65);
  float cover = smoothstep(0.0, 1.0, 0.40 + 0.75 * field + 0.42 * front + 0.20 * broken);
  // Towns: thick along coasts and rivers, few in the hills; roads between them as faint threads.
  float people = smoothstep(-0.25, 0.55, many(p / 330e3, 111, 3, 0.55)) * (0.55 + 0.9 * exp(-max(coast, 0.0) / 60e3)), shine = 0.0;
  for (int layer = 0; layer < 3; layer++) {
    float cell = layer == 0 ? 150e3 : layer == 1 ? 52e3 : 17e3; vec2 g = p / cell, i = floor(g);
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 o = i + vec2(x, y); int h = corner(int(o.x) + layer * 971, int(o.y) - layer * 577), k = corner(h + int(o.x), int(o.y) * 3 + 11); float luck = float(h) / 255.0, size = (layer == 0 ? 17e3 : layer == 1 ? 6.5e3 : 2.6e3) * (0.35 + 1.1 * luck * luck);
      vec2 d = p - (o + 0.15 + 0.7 * vec2(float(k & 15), float(k >> 4)) / 15.0) * cell; float r = length(d + 0.4 * size * vec2(noise(p / size * 0.9, 121), noise(p / size * 0.9, 122))) / size; shine += (layer == 0 ? 1.0 : 0.62) * step(1.0 - people * 0.9, float(k) / 255.0 * 0.6 + 0.4) * exp(-r * 1.9);
    }
  }
  float roads = smoothstep(0.985, 1.0, 1.0 - abs(noise(w / 47000.0, 131)) * 0.32) + smoothstep(0.985, 1.0, 1.0 - abs(noise(w / 31000.0 + 7.0, 132)) * 0.42);
  shine = (shine + 0.10 * roads * people) * smoothstep(0.45, 0.8, land);
  ink = vec4(land, cover, sqrt(clamp(shine, 0.0, 1.0)), clamp(0.5 + 0.55 * many(p / 260e3, 141, 5, 0.6), 0.0, 1.0));
}`
// Red: heaps, green: the same finer and torn, blue: soft swells, alpha: specks of light.
const GRAIN = `
int corner(ivec2 p, int seed) { uint h = uint(p.x) * 0x9e3779b1u ^ uint(p.y) * 0x85ebca77u ^ uint(seed) * 0xc2b2ae3du; h = (h ^ (h >> 15)) * 0x2c1b3c6du; h = (h ^ (h >> 12)) * 0x297a2d39u; return int((h ^ (h >> 15)) & 0xffffu); }
vec2 lot(ivec2 p, int seed) { int h = corner(p, seed); return vec2(h & 255, h >> 8) / 255.0; }
float heap(vec2 p, int n, int seed) { p *= float(n); ivec2 i = ivec2(floor(p)); vec2 f = fract(p); float near = 9.0; for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { ivec2 o = ivec2(x, y); vec2 d = vec2(o) + lot((i + o + n) % n, seed) - f; near = min(near, dot(d, d)); } return 1.0 - min(sqrt(near), 1.0); }
float soft(vec2 p, int n, int seed) { p *= float(n); ivec2 i = ivec2(floor(p)); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(lot(i % n, seed).x, lot((i + ivec2(1, 0)) % n, seed).x, f.x), mix(lot((i + ivec2(0, 1)) % n, seed).x, lot((i + 1) % n, seed).x, f.x), f.y); }
in vec2 uv; layout(location = 0) out vec4 ink;
void main() {
  vec2 bent = uv + 0.03 * vec2(soft(uv, 5, 1), soft(uv, 5, 2)) + 0.012 * vec2(soft(uv, 13, 3), soft(uv, 13, 4));
  float red = heap(bent, 7, 5) * 0.4 + heap(bent, 15, 6) * 0.28 + heap(bent, 31, 7) * 0.18 + heap(bent, 63, 8) * 0.14, green = heap(bent, 23, 9) * 0.45 + soft(bent, 47, 10) * 0.3 + soft(bent, 97, 11) * 0.25;
  float blue = soft(uv, 6, 12) * 0.5 + soft(uv, 13, 13) * 0.27 + soft(uv, 29, 14) * 0.15 + soft(uv, 61, 15) * 0.08, specks = pow(lot(ivec2(uv * 256.0), 16).x, 5.0);
  ink = vec4(clamp((red - 0.3) * 1.9, 0.0, 1.0), clamp((green - 0.25) * 1.7, 0.0, 1.0), blue, specks);
}`

export const FAR = `
uniform sampler2D farMap, farGrain;
/** Land, cloud, lights and tone of the earth at a place, where a pixel is so many metres wide. */
vec4 farAt(vec2 p, float size) { return textureLod(farMap, p / ${2 * REACH}.0 + 0.5, log2(max(size, 1.0) * float(textureSize(farMap, 0).x) / ${2 * REACH}.0)); }
vec4 farGrainAt(vec2 p, float width, float size) { return textureLod(farGrain, p / width, log2(max(size, 1.0) / width * 512.0)); }
/** How far the weather is away from what it is at home: 1 there, less where the clouds are thinner. */
float coverAt(vec2 p) { vec2 d = (p - vec2(${HOME}.0)) / 95e3; return mix(textureLod(farMap, p / ${2 * REACH}.0 + 0.5, 0.0).g, 1.0, exp(-dot(d, d))); }
`

export function makeFar(gl, step, seed) {
  const n = [1024, 1024, 2048, 2048][step], map = texture(gl, { width: n, levels: true, sharp: 4 }), grain = texture(gl, { width: 512, levels: true, repeat: true, sharp: 4 })
  const draw = program(gl, WHOLE, MAP(seed), 'the earth from afar'), weave = program(gl, WHOLE, GRAIN, 'its grain')
  return {
    values: { farMap: map, farGrain: grain },
    *make() {
      const rows = 8
      for (let i = 0; i < rows; i++) { flat(gl); into(gl, map); gl.enable(gl.SCISSOR_TEST); gl.scissor(0, i * n / rows, n, n / rows); draw.use(); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.disable(gl.SCISSOR_TEST); yield }
      map.mips(); flat(gl); into(gl, grain); weave.use(); gl.drawArrays(gl.TRIANGLES, 0, 3); grain.mips(); draw.forget(); weave.forget()
    },
  }
}

// The ground as it looks from so far away that the world has no maps of it: seas, countries, and at night the light of towns.
// In light, without the air before it.
export const FAR_GROUND = `
vec3 farGround(vec3 at, vec3 ray, float size) {
  vec2 p = at.xz; vec4 m = farAt(p, size), g = farGrainAt(p, 71000.0, size), g2 = farGrainAt(p.yx + 3100.0, 11700.0, size); vec3 up = upAt(at); float slope = max(-dot(ray, up), 0.01), land = m.r;
  float sunUp = dot(up, sunTo), dark = smoothstep(0.02, -0.09, sunUp); float shine_ = shadeAt(at); vec3 sun = sunAt(at) * shine_, moon = moonAt(at) * shine_, over = skyAt(at, up), lit = (sun * max(sunUp, 0.0) + moon * max(dot(up, moonTo), 0.0) + over) / PI;
  vec3 c = vec3(0.0);
  if (land > 0.0) {
    float tone = m.a + 0.3 * (g.b - 0.5) + 0.2 * (g2.b - 0.5); vec3 soil = mix(vec3(0.030, 0.050, 0.018), mix(vec3(0.066, 0.078, 0.034), vec3(0.150, 0.120, 0.066), smoothstep(0.55, 0.85, tone)), smoothstep(0.28, 0.55, tone));
    c = weathered(soil * (0.7 + 0.6 * g2.g), 0.8, 0.9 * g2.b) * lit;
    float towns = m.b * m.b; c += vec3(1.0, 0.50, 0.17) * dark * exposure * 6.5e-3 * (towns * (0.35 + 4.5 * g2.a * g2.a) + 0.05 * towns * g.a);
  }
  if (land < 1.0) {
    vec3 to = sun.g > moon.g ? sunTo : moonTo, half_ = normalize(to - ray); float facing = max(dot(half_, up), 0.0), rough = 0.06, lean = (1.0 - facing * facing) / (facing * facing + 1e-4), glint = exp(-lean / rough) / (PI * rough * pow(facing, 4.0) + 1e-3), mirror = 0.02 + 0.98 * pow(max(1.0 - slope, 0.0), 5.0) * 0.45;
    vec3 bounce = normalize(reflect(ray, up) + up * 0.14); vec3 sky = eyeUp.w > 3e4 ? over / PI * 1.2 : skyIn(bounce);
    c = mix(vec3(0.0045, 0.0165, 0.024) * lit + mirror * sky + (sun + moon) * glint * 0.02 * (0.7 + 0.6 * g.b) / (4.0 * slope + 0.12), c, land);
  }
  return c;
}
`

// What the world itself asks: the sky as its water shows it, and how it is laid into the picture.
export const LAID = `
uniform sampler2D cloudsMirrored; uniform float mirrorThere, mirrorSpread;
/** The sky with its clouds as water shows it: r goes up from the water, rough is how much its small waves lean, which draws all that it shows out up and down. */
vec3 mirrored(vec3 r, float rough) {
  vec3 sky = skyIn(r); if (mirrorThere <= 0.0) return sky;
  vec4 clip = toClip * vec4(r - 2.0 * eyeUp.xyz * dot(r, eyeUp.xyz), 0.0); if (clip.w <= 0.0) return sky;
  vec2 spot = clip.xy / clip.w * 0.5 + 0.5; float reach_ = rough * 3.2 * mirrorSpread, level = clamp(log2(max(reach_ * float(textureSize(cloudsMirrored, 0).y) * 0.5, 1.0)), 0.0, 4.5); vec4 cloud = vec4(0.0);
  for (int k = -2; k <= 2; k++) cloud += (k == 0 ? 0.3 : abs(k) == 1 ? 0.23 : 0.12) * textureLod(cloudsMirrored, clamp(spot + vec2(0.0, float(k) * 0.5 * reach_), 0.02, 0.98), level);
  cloud *= mirrorThere; return sky * (1.0 - cloud.a) + cloud.rgb;
}
uniform float worldThere, worldRim, dieTurn; // how much of the world has come in already; half as wide as its maps are
/** A number between 0 and 1 for a pixel, another one in every frame: what covers a third of a pixel is drawn in a third of the frames. */
float chance() { return 0.02 + 0.96 * fract(52.9829189 * fract(dot(gl_FragCoord.xy + 5.588238 * dieTurn, vec2(0.06711056, 0.00583715)))); }
/** The light of something in the world, as it comes to the eye. The world comes in softly and ends softly, over the far earth behind it. */
vec4 laid(vec3 light, vec3 at) {
  vec2 off = abs(at.xz - vec2(3200.0, -26000.0)); float own = worldThere * (1.0 - smoothstep(0.86, 0.985, max(off.x, off.y) / worldRim)); if (own < chance() * 1.02) discard;
  return under(light, at);
}
`

// Clouds so far away that they are only a pattern on the earth. Light with the air before it, and how much they hide.
export const FAR_CLOUDS = `
uniform float cloudMean; // how much of the sky this weather covers
vec4 farClouds(vec3 ray, float mu, float pixel, float high, out float far) {
  float h = eyeUp.w * 1e-3; far = 0.0; if (h < high + 0.5) return vec4(0.0);
  float t = meets(h, mu, high, false); if (t <= 0.0) return vec4(0.0); far = t * 1e3;
  float show = max(smoothstep(110e3, 230e3, far), smoothstep(45e3, 90e3, eyeUp.w)); if (show <= 0.0) return vec4(0.0);
  vec3 at = eye + ray * far, up = upAt(at); float slope = max(-dot(ray, up), 0.02), size = 1.6 * far * pixel / pow(slope, 0.92) /* as soft across as along the way one looks, or far clouds would be rows of dashes */, sunUp = dot(up, sunTo);
  vec2 p = at.xz; float cover = farAt(p, size).g, mass = farGrainAt(p.yx * 0.5 + cloudDrift.yx * 0.5 + 21000.0, 128000.0, size).b; vec4 g = farGrainAt(p + cloudDrift, 64000.0, size), g2 = farGrainAt(p.yx + cloudDrift.yx + 900.0, 17300.0, size);
  #define THICK(G, H) (cover * 1.15 + ((G).r - 0.5) * 0.85 + ((H).g - 0.5) * 0.40 + (mass - 0.5) * 0.9)
  float dense = THICK(g, g2), a = smoothstep(0.55 - 0.3 * cloudMean, 1.25 - 0.3 * cloudMean, dense) * show; if (a <= 0.003) return vec4(0.0);
  // The side towards the sun is brighter: one more look, a little that way.
  vec2 s = normalize(sunTo.xz + 1e-5) * max(2600.0, size); float beside = THICK(farGrainAt(p + s + cloudDrift, 64000.0, size), farGrainAt(p.yx + s.yx + cloudDrift.yx + 900.0, 17300.0, size)), side = clamp(0.8 + 1.5 * (dense - beside), 0.3, 1.5);
  vec3 c = (sunAt(at) * (max(sunUp, 0.0) * 0.85 + 0.10) * side + moonAt(at) * max(dot(up, moonTo), 0.0) * 0.85 + skyAt(at, up) * 0.8) / PI * mix(0.75, 1.0, smoothstep(0.6, 1.4, dense)), left, before = airTo(at, left);
  a *= mix(0.72, 0.97, smoothstep(0.7, 1.3, dense));
  return vec4(c * left * a + before * a, a);
}
`
