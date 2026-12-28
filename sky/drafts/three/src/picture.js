import { HalfFloatType, LinearFilter, LinearMipmapLinearFilter, RedFormat, RepeatWrapping, RGBAFormat, UnsignedByteType, WebGLRenderTarget } from 'three'
import { airDefines, airShader, airUniforms, EARTH } from './air.js'
import { cloudShader } from './clouds.js'
import { groundShader } from './ground.js'
import { Pass } from './pass.js'

// Thin ice clouds, drawn once as a picture that repeats: threads that a slow wind has combed and bent.
export function makeCirrus(renderer, size = 1024) {
  const target = new WebGLRenderTarget(size, size, { depthBuffer: false, format: RGBAFormat, type: UnsignedByteType, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter, wrapS: RepeatWrapping, wrapT: RepeatWrapping, anisotropy: 8 })
  const pass = new Pass('Cirrus', `
    layout(location = 0) out vec4 cirrus;
    float hash(ivec2 p) { uvec2 q = uvec2(p) * uvec2(1597334673u, 3812015801u); uint n = (q.x ^ q.y) * 1597334673u; return float(n >> 8) / 16777216.0; }
    float value(vec2 p, ivec2 n) {
      vec2 i = floor(p), f = p - i; f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); ivec2 a = ivec2(i);
      #define AT(x, y) hash(((a + ivec2(x, y)) % n + n) % n + n * 31)
      return mix(mix(AT(0, 0), AT(1, 0), f.x), mix(AT(0, 1), AT(1, 1), f.x), f.y);
    }
    float hills(vec2 p, ivec2 n, int many, float keep) { float s = 0.0, w = 1.0, all = 0.0; for (int i = 0; i < many; i++) { s += w * value(p * vec2(n), n); all += w; w *= keep; n *= 2; p += 0.37; } return s / all; }
    void main() {
      vec2 at = uv;
      vec2 bend = vec2(hills(at + 0.13, ivec2(3), 4, 0.5), hills(at + 0.71, ivec2(3), 4, 0.5)) - 0.5;
      at += bend * vec2(0.10, 0.085);
      float threads = 0.0, w = 0.55;
      ivec2 n = ivec2(3, 26);
      vec2 p = at;
      for (int i = 0; i < 4; i++) { threads += w * hills(p, n, 3, 0.55); n *= 2; w *= 0.55; p += bend * 0.02; }
      float where = hills(uv + bend * 0.16 + 0.31, ivec2(4, 5), 5, 0.52);
      float thickness = smoothstep(0.45, 0.78, where) * pow(smoothstep(0.38, 1.05, threads), 1.4);
      cirrus = vec4(thickness, where, threads, 1.0);
    }`)
  pass.draw(renderer, target)
  renderer.setRenderTarget(null)
  pass.dispose()
  return target.texture
}

// What the air does, which is smooth and so is drawn small: the sky, the air over the ground, what is left of the light
// from there, and the sky as the sea mirrors it. Rays that see no ground ask for the horizon instead, and the other way round.
export const makeVeil = (tables, shared) => new Pass('Veil', `
${airShader}
uniform mat4 fromClip, fromView; uniform vec3 eye, sunTowards; const float EARTH = ${EARTH}.0;
layout(location = 0) out vec4 sky; layout(location = 1) out vec4 air; layout(location = 2) out vec4 left; layout(location = 3) out vec4 mirror;
void main() {
  vec4 view = fromClip * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  vec3 ray = normalize((fromView * vec4(view.xyz / view.w, 0.0)).xyz), centre = vec3(0.0, EARTH, 0.0), from = (eye + centre) * METER_TO_LENGTH_UNIT;
  float edge = -sqrt(eye.y * (2.0 * EARTH + eye.y)) / (EARTH + eye.y);
  vec2 flat2 = ray.xz / max(length(ray.xz), 1e-5);
  float up = max(ray.y, edge + 0.0004), down = min(ray.y, edge - 0.0002);
  vec3 above = vec3(flat2 * sqrt(1.0 - up * up), up).xzy, below = vec3(flat2 * sqrt(1.0 - down * down), down).xzy;
  vec3 t; sky = vec4(GetSkyRadiance(from, above, 0.0, sunTowards, t), 1.0);
  float b = below.y * (EARTH + eye.y), hit = -b - sqrt(max(0.0, b * b - eye.y * (2.0 * EARTH + eye.y)));
  vec3 at = eye + below * hit + centre, normal = normalize(at);
  air = vec4(GetSkyRadianceToPoint(from, at * METER_TO_LENGTH_UNIT, 0.0, sunTowards, t), 1.0); left = vec4(t, 1.0);
  vec3 bounce = reflect(below, normal); bounce.y = abs(bounce.y) + 0.12;
  mirror = vec4(GetSkyRadiance(at * METER_TO_LENGTH_UNIT, normalize(bounce), 0.0, sunTowards, t), 1.0);
}`, { ...airUniforms(tables), ...shared }, airDefines)

// Sky, sun or moon, stars, ice clouds, ground and clouds together, in light. The clouds come as light already in front,
// and how much they cover.
export const makePicture = (tables, clouds, shared) => new Pass('Picture', `
${airShader}
${clouds ? cloudShader : 'uniform vec3 sunTowards; const float EARTH = 6371000.0; float shadeAt(vec3 q) { return 1.0; }'}
${groundShader}
uniform sampler2D cloudsLight, cloudsWhere, cirrus, veilSky, veilAir, veilLeft, veilMirror; uniform mat4 fromClip, fromView; uniform vec3 eye; uniform vec2 drift, place, full, high; uniform float night, icy, spin, within; uniform vec3 gone;
layout(location = 0) out vec4 light;
float lobe(float g, float c) { float g2 = g * g; return (1.0 - g2) / (12.566371 * pow(1.0 + g2 - 2.0 * g * c, 1.5)); }

// Stars: at most one in a cell of a cube round the sky, most of them faint.
vec3 stars(vec3 ray, float pixel) {
  float a = spin; ray = vec3(ray.x, ray.y * cos(0.7) + ray.z * sin(0.7), ray.z * cos(0.7) - ray.y * sin(0.7)); ray.xz = mat2(cos(a), sin(a), -sin(a), cos(a)) * ray.xz;
  vec3 s = abs(ray); float side; vec2 p;
  if (s.x > s.y && s.x > s.z) { side = ray.x > 0.0 ? 0.0 : 1.0; p = ray.yz / s.x; } else if (s.y > s.z) { side = ray.y > 0.0 ? 2.0 : 3.0; p = ray.xz / s.y; } else { side = ray.z > 0.0 ? 4.0 : 5.0; p = ray.xy / s.z; }
  vec3 sum = vec3(0.0);
  for (int layer = 0; layer < 2; layer++) {
    float cells = layer == 0 ? 14.0 : 46.0; vec2 q = p * cells, c = floor(q); vec2 h = hash22(c + side * 200.0 + float(layer) * 1000.0 + 500.0);
    vec2 h2 = hash22(c + side * 200.0 + float(layer) * 1000.0 + 700.0);
    vec2 at = c + 0.2 + 0.6 * h; float far = length((q - at) / cells) / pixel;
    float power = (layer == 0 ? 1.0 : 0.22) * pow(h2.x, 9.0) + 0.004 * step(0.5, h2.x);
    vec3 tint = mix(vec3(1.0, 0.82, 0.62), vec3(0.72, 0.84, 1.0), smoothstep(0.1, 0.7, h2.y));
    sum += tint * power * exp(-far * far * 0.9);
  }
  return sum;
}
void main() {
  vec4 view = fromClip * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  vec3 ray = normalize((fromView * vec4(view.xyz / view.w, 0.0)).xyz);
  vec3 centre = vec3(0.0, EARTH, 0.0), from = (eye + centre) * METER_TO_LENGTH_UNIT;
  float pixel = 2.0 * fromClip[1][1] / full.y, cosine = dot(ray, sunTowards);
  float b = ray.y * (EARTH + eye.y), c = eye.y * (2.0 * EARTH + eye.y), d = b * b - c;
  vec4 clouds = texture(cloudsLight, uv);
  float shaft = 1.0 - 0.55 * ${clouds ? 'texture(cloudsWhere, uv).g' : '0.0'};
  vec3 through, back;
  float hit = d > 0.0 && b < 0.0 ? -b - sqrt(d) : -1.0;
  if (hit > 0.0) {
    vec3 at = eye + ray * hit, normal = normalize(at + centre);
    float slope = max(0.02, -dot(ray, normal)), wide = hit * pixel / sqrt(slope);
    vec4 ground = groundAt(at.xz + place, wide);
    float shade = shadeAt(vec3(at.x + drift.x, 0.0, at.z + drift.y));
    vec3 sky, sun = GetSunAndSkyIrradiance((at + centre) * METER_TO_LENGTH_UNIT, normal, sunTowards, sky) * mix(shade, 1.0, 0.04);
    back = mix(ground.rgb * (sun + sky), vec3(0.008, 0.02, 0.03) * (sun + sky), ground.a) / PI;
    // The sea: a mirror of the sky, rough with waves.
    float mirror = 0.02 + 0.98 * pow(1.0 - slope, 5.0) * 0.55;
    vec3 above = texture(veilMirror, uv).rgb;
    vec3 halfway = normalize(sunTowards - ray); float facing = max(0.0, dot(halfway, normal)), rough = 0.045;
    float lean = (1.0 - facing * facing) / (facing * facing + 1e-4), glint = exp(-lean / rough) / (PI * rough * pow(facing, 4.0) + 1e-3);
    mirror *= 0.75 + 0.5 * hills(at.xz * vec2(1.0, 2.4) / 2600.0 + place / 2600.0, log2(2600.0 / wide));
    back += ground.a * (mirror * above + sun * glint * 0.02 / (4.0 * slope + 0.1));
    back = back * texture(veilLeft, uv).rgb + texture(veilAir, uv).rgb * shaft;
  } else {
    back = texture(veilSky, uv).rgb * mix(1.0, shaft, 0.7);
    float r = length(from); through = GetTransmittanceToTopAtmosphereBoundary(ATMOSPHERE, transmittance_texture, r, dot(from, ray) / r);
    float angle = acos(clamp(cosine, -1.0, 1.0));
    float disc = smoothstep(0.004675 + pixel, 0.004675 - pixel, angle);
    back += through * disc * mix(vec3(120.0), vec3(1.0, 0.95, 0.85) * 60.0, night);
    if (night > 0.0) back += night * through * stars(ray, pixel) * 0.9 * (1.0 - disc);
    if (icy > 0.0 && eye.y < high.x) {
      float h = high.x, far = -b + sqrt(b * b - (eye.y - h) * (2.0 * EARTH + eye.y + h));
      vec3 at = eye + ray * far; vec2 p = (at.xz + place - high.y) / 62000.0; p = mat2(0.83, 0.56, -0.56, 0.83) * p;
      vec4 ice = texture(cirrus, p), fine = texture(cirrus, p * 3.1 + 0.4);
      float thickness = icy * ice.r * (0.55 + 0.9 * fine.b) * min(2.4, 1.0 / max(0.12, ray.y));
      vec3 sky, sun = GetSunAndSkyScalarIrradiance((at + centre) * METER_TO_LENGTH_UNIT, sunTowards, sky), t2;
      t2 = through;
      vec3 glow = sun * (0.5 * lobe(0.78, cosine) + 1.1 * lobe(0.1, cosine)) + sky / 6.283;
      back = back * (0.85 + 0.15 * exp(-thickness)) + glow * t2 * (1.0 - exp(-thickness)); // most of the blue lies in front of it
    }
  }
  light = vec4(back * (1.0 - clouds.a) + clouds.rgb, 1.0);
${clouds ? '' : '}\n/*'}
  // In a cloud: vapour that passes the lens, as long as the shutter is open.
  if (within > 0.0) {
    float mist = 0.0, all = 0.0;
    for (int k = 0; k < 3; k++) {
      float far = k == 0 ? 7.0 : k == 1 ? 17.0 : 38.0, w = k == 0 ? 0.7 : 1.0;
      vec3 q = eye + ray * far; q.xz += drift;
      for (int i = 0; i < 6; i++) {
        vec4 b = textureLod(billows, (q - gone * (float(i) + 0.5) / 12.0) * (k == 0 ? 984.0 : k == 1 ? 492.0 : 164.0) / 32000.0, 1.0);
        mist += w * (b.r + 0.6 * b.g + 0.35 * b.b - 1.44); all += w;
      }
    }
    light.rgb *= 1.0 + within * clouds.a * clamp(mist / all, -0.6, 0.6) * 1.3;
  }
}${clouds ? '' : '*/'}`, {
  within: { value: 0 }, gone: { value: [0, 0, 0] }, ...airUniforms(tables), ...shared, cloudsLight: { value: null }, cloudsWhere: { value: null }, cirrus: { value: null }, veilSky: { value: null }, veilAir: { value: null }, veilLeft: { value: null }, veilMirror: { value: null }, night: { value: 0 }, icy: { value: 0 }, spin: { value: 0 }, high: { value: [9500, 0] }, place: { value: [0, 0] },
}, airDefines)

// The glare of a lens: the light once more, smaller and smaller, and back up again.
export function makeGlare(steps = 6) {
  const down = new Pass('Glare down', `uniform sampler2D light; uniform vec2 texel; uniform float first; layout(location = 0) out vec4 glare;
    vec3 at(float x, float y) { vec3 c = textureLod(light, uv + texel * vec2(x, y), 0.0).rgb; return first > 0.5 ? c * (1.0 / (1.0 + 0.02 * max(c.r, max(c.g, c.b)))) : c; }
    void main() { glare = vec4(at(0.0, 0.0) * 0.25 + (at(-1.0, -1.0) + at(1.0, -1.0) + at(-1.0, 1.0) + at(1.0, 1.0)) * 0.125 + (at(-2.0, 0.0) + at(2.0, 0.0) + at(0.0, -2.0) + at(0.0, 2.0)) * 0.0625, 1.0); }`,
  { light: { value: null }, texel: { value: [0, 0] }, first: { value: 0 } })
  const up = new Pass('Glare up', `uniform sampler2D small, light; uniform vec2 texel; uniform float wide; layout(location = 0) out vec4 glare;
    vec3 at(float x, float y) { return textureLod(small, uv + texel * vec2(x, y), 0.0).rgb; }
    void main() { glare = vec4(mix(textureLod(light, uv, 0.0).rgb, at(0.0, 0.0) * 0.25 + (at(-1.0, 0.0) + at(1.0, 0.0) + at(0.0, -1.0) + at(0.0, 1.0)) * 0.125 + (at(-1.0, -1.0) + at(1.0, -1.0) + at(-1.0, 1.0) + at(1.0, 1.0)) * 0.0625, wide), 1.0); }`,
  { small: { value: null }, light: { value: null }, texel: { value: [0, 0] }, wide: { value: 0.6 } })
  let downs = [], ups = []
  const make = (w, h) => new WebGLRenderTarget(w, h, { depthBuffer: false, type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter })
  return {
    size(w, h) {
      for (const t of [...downs, ...ups]) t.dispose()
      downs = []; ups = []
      for (let i = 1; i <= steps; i++) { const a = Math.max(2, w >> i), b = Math.max(2, h >> i); downs.push(make(a, b)); if (i < steps) ups.push(make(a, b)) }
    },
    draw(renderer, light) {
      let from = light, size = [light.image.width, light.image.height]
      downs.forEach((t, i) => { down.uniforms.light.value = from; down.uniforms.first.value = i ? 0 : 1; down.uniforms.texel.value = [1 / size[0], 1 / size[1]]; down.draw(renderer, t); from = t.texture; size = [t.width, t.height] })
      for (let i = steps - 2; i >= 0; i--) { const small = i === steps - 2 ? downs[steps - 1] : ups[i + 1]; up.uniforms.small.value = small.texture; up.uniforms.light.value = downs[i].texture; up.uniforms.texel.value = [1 / small.width, 1 / small.height]; up.draw(renderer, ups[i]) }
      this.all = downs[steps - 1].texture
      return ups[0].texture
    },
  }
}

// The film: exposure, white balance, the curve of the tones, and a grain too fine to see, against bands.
export const makeFilm = () => new Pass('Film', `
uniform sampler2D light, glare, all; uniform float exposure, night, within, larger; uniform vec2 inner;
layout(location = 0) out vec4 colour;
// Straight in the shadows and the middle, with a long shoulder, so that a white cloud keeps its forms.
vec3 curve(vec3 x) { const float start = 0.5, most = 1.0; vec3 over = max(x - start, 0.0) / (most - start); return mix(x, start + (most - start) * over / (1.0 + over), step(start, x)); }
vec3 seen(vec2 at) {
  if (larger < 1.01) return texelFetch(light, ivec2(gl_FragCoord.xy), 0).rgb;
  // Catmull and Rom's curve, in nine looks.
  vec2 p = at * inner, m = floor(p - 0.5) + 0.5, f = p - m;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f), w = w1 + w2;
  vec2 a = (m - 1.0) / inner, b = (m + w2 / w) / inner, c = (m + 2.0) / inner;
  #define AT(x, y) min(textureLod(light, vec2(x, y), 0.0).rgb, 8.0)
  return max(AT(b.x, b.y) * w.x * w.y + AT(b.x, a.y) * w.x * w0.y + AT(a.x, b.y) * w0.x * w.y + AT(c.x, b.y) * w3.x * w.y + AT(b.x, c.y) * w.x * w3.y
    + AT(a.x, a.y) * w0.x * w0.y + AT(c.x, a.y) * w3.x * w0.y + AT(a.x, c.y) * w0.x * w3.y + AT(c.x, c.y) * w3.x * w3.y, 0.0);
}
void main() {
  vec3 c = mix(seen(uv), texture(glare, uv).rgb, 0.055) * exposure * vec3(0.87, 1.0, 1.1);
  if (within > 0.0) {
    // The eye opens in the dim light inside a cloud, until it is white there.
    float level = 0.0;
    for (int i = 0; i < 9; i++) level += dot(textureLod(all, vec2(float(i % 3), float(i / 3)) / 3.0 + 0.1667, 0.0).rgb, vec3(0.185, 0.715, 0.08)) / 9.0;
    c *= mix(1.0, clamp(0.85 / max(level * exposure, 1e-4), 0.7, 14.0), within);
  }
  float bright = dot(c, vec3(0.2126, 0.7152, 0.0722));
  // Eyes see little colour by moonlight, and that is blue.
  c = mix(c, mix(c, bright * vec3(0.62, 0.82, 1.32), 0.62), night);
  c = max(mix(vec3(bright), c, 1.14), 0.0);
  bright = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float shown = curve(vec3(bright)).x;
  c = mix(c * shown / max(bright, 1e-5), curve(c), 0.7);
  c = mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  colour = vec4(clamp(c, 0.0, 1.0) + (grain - 0.5) / 255.0, 1.0);
}`, { light: { value: null }, glare: { value: null }, all: { value: null }, within: { value: 0 }, larger: { value: 1 }, inner: { value: [1, 1] }, exposure: { value: 1 }, night: { value: 0 } })
