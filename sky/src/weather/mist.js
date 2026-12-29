// What hangs in the air near the ground: banks of fog in the valleys and over the water, mist, and rain that falls far away.
// One pass over the finished scene that knows how far away every pixel is. Nothing in it is looked for step by step, so
// nothing in it can have grain or bands: a bank is cut into slabs, and what a ray crosses in each is known exactly; a
// shaft of rain is a leaning column, and how much of it lies on a ray is a formula too.
import { flat, program, whole } from '../gl.js'
import { wrap } from '../math.js'

export const SHAFTS = 10
const SLABS = 7

const CORNERS = air => `${air}
uniform mat4 fromClip, fromView; uniform vec4 fog; // top of the bank, metres; how uneven that is; light lost in a metre; how patchy it is
out vec2 uv; out vec3 way; flat out vec3 sun, fromSky, fromLand;
void main() {
  uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
  vec4 view = fromClip * vec4(uv * 2.0 - 1.0, 1.0, 1.0); way = (fromView * vec4(view.xyz / view.w, 0.0)).xyz;
  vec3 up = eyeUp.xyz; sun = keyAt(eye); fromSky = skyAt(eye, up) / PI; fromLand = skyAt(eye, -up) / PI;
}`

const MIST = air => `${air}
in vec2 uv; in vec3 way; flat in vec3 sun, fromSky, fromLand; layout(location = 0) out vec4 ink;
uniform sampler2D farthest; // how far away what one sees is, in kilometres, 4000 for the sky
uniform vec2 fogWind; uniform vec4 fog;
uniform vec4 rain;                       // light lost in a metre, how much it comes in curtains, how high it falls from, white (1, snow) or clear (0, rain)
uniform vec2 rainWind, rainLean; uniform int shafts; uniform vec4 shaftAt[${SHAFTS}], shaftHow[${SHAFTS}]; // x, z, radius, top; lean east and south, light lost in a metre, seed
uniform float clock, pixel;
float hazy(float g, float c) { float g2 = g * g; return (1.0 - g2) / (12.566371 * pow(max(1.0 + g2 - 2.0 * g * c, 1e-5), 1.5)); }
// The rainbow, 42 degrees from the point opposite the sun, red outside, the sky brighter within it; and the second one, much fainter, the other way round.
vec3 bowOf(float cosine) {
  float angle = acos(clamp(-cosine, -1.0, 1.0)) * 57.29578; if (angle > 60.0) return vec3(0.0);
  vec3 one = (vec3(angle) - vec3(42.2, 41.35, 40.5)) / 0.62, two = (vec3(angle) - vec3(50.4, 51.6, 53.0)) / 1.0;
  return exp(-one * one) + 0.22 * exp(-two * two) + 0.10 * (1.0 - smoothstep(36.0, 41.5, angle));
}
// From one side of a bell curve to the other: how much of it lies below x.
float bell(float x) { float a = 1.0 + 0.278393 * abs(x) + 0.230389 * x * x + 0.000972 * abs(x * x * x) + 0.078108 * x * x * x * x; a *= a; a *= a; return x > 0.0 ? 1.0 - 0.5 / a : 0.5 / a; }
vec4 swells(vec2 at, float wide, float size) { return textureLod(farGrain, at / wide, log2(max(size, 1.0) / wide * 512.0)); }

// How high the bank stands at a place, 0 to 1: long swells with rounded heads on them.
float bank(vec2 at, float size) { vec4 a = swells(at, 5200.0, size), b = swells(at.yx + 900.0, 1450.0, size), c = swells(at + 77.0, 430.0, size); return 0.42 * a.r + 0.26 * a.b + 0.22 * b.r + 0.10 * c.r; }

void main() {
  float long_ = length(way); vec3 ray = way / long_; float mu = dot(ray, eyeUp.xyz), h = eyeUp.w * 1e-3, cosine = dot(ray, keyTo);
  // A single pixel that is far nearer or farther than all beside it is a leaf or a rim: it goes with its neighbours, or it would be a dot in the fog.
  vec2 one = 2.5 / vec2(textureSize(farthest, 0)); vec4 round_ = vec4(textureLod(farthest, uv + vec2(one.x, 0.0), 0.0).r, textureLod(farthest, uv - vec2(one.x, 0.0), 0.0).r, textureLod(farthest, uv + vec2(0.0, one.y), 0.0).r, textureLod(farthest, uv - vec2(0.0, one.y), 0.0).r);
  float far = clamp(textureLod(farthest, uv, 0.0).r, min(min(round_.x, round_.y), min(round_.z, round_.w)), max(max(round_.x, round_.y), max(round_.z, round_.w))) * 1e3; if (far > 3e6) far = 1e7;
  if (mu < edgeOf(h)) far = min(far, meets(h, mu, 0.0, false) * 1e3);
  vec3 got = vec3(0.0); float left = 1.0;

  // Fog: slabs that lie on each other, each with its own holes, fewer of them the deeper it is.
  if (fog.z > 0.0) {
    bool above = eyeUp.w > fog.x; float side = 1.0, sunUp = dot(keyTo, eyeUp.xyz), face = above ? meets(h, mu, fog.x * 1e-3, false) * 1e3 : -1.0; vec3 glow = sun * (0.45 * hazy(0.72, cosine) + 0.5 * hazy(0.25, cosine) + 0.05), grey = 0.62 * fromSky + 0.38 * fromLand;
    if (face > 0.0 && face < far * 1.5) {
      // The side of a swell that looks at the sun is the brighter one.
      float slope = max(abs(mu + face / 6.371e6), 0.004), size = max(face * pixel / slope * 0.3, 8.0), step_ = max(35.0, size); vec2 at = (eye + ray * face).xz + fogWind, to_ = normalize(keyTo.xz + 1e-4);
      side = clamp(1.0 + (bank(at, size) - bank(at + to_ * step_, size)) * fog.y * 2.0 / step_ * sqrt(max(0.0, 1.0 - sunUp * sunUp)) / max(sunUp + 0.12, 0.12), 0.35, 1.7);
    }
    for (int k = 0; k <= ${SLABS}; k++) {
      int i = above ? k : ${SLABS} - k; // the slab nearest to the eye first
      float top = fog.x + fog.y * (1.0 - 2.0 * float(i) / ${SLABS}.0), low = i == ${SLABS} ? -400.0 : fog.x + fog.y * (1.0 - 2.0 * float(i + 1) / ${SLABS}.0), from = 0.0, to = far;
      if (eyeUp.w > top) { float t = meets(h, mu, top * 1e-3, false); if (t <= 0.0) continue; from = t * 1e3; float b = meets(h, mu, low * 1e-3, false); to = b > 0.0 ? b * 1e3 : meets(h, mu, top * 1e-3, true) * 1e3; }
      else if (eyeUp.w > low) { float b = mu < 0.0 ? meets(h, mu, low * 1e-3, false) : -1.0; to = b > 0.0 ? b * 1e3 : meets(h, mu, top * 1e-3, true) * 1e3; }
      else { if (mu < 0.0) { float b = meets(h, mu, low * 1e-3, true); if (b <= 0.0) continue; from = b * 1e3; } else from = meets(h, mu, low * 1e-3, true) * 1e3; to = meets(h, mu, top * 1e-3, true) * 1e3; }
      to = min(to, far); if (to <= from) continue;
      float middle = i == ${SLABS} ? from + min(0.5 * (to - from), 0.7 / fog.z) : 0.5 * (from + to), slope = max(abs(mu + middle / 6.371e6), 0.004), size = max(middle * pixel / slope * 0.3, min((to - from) * 0.12, 90.0)); vec2 at = (eye + ray * middle).xz + fogWind;
      float share = float(i) / ${SLABS}.0, here = 1.0;
      if (i < ${SLABS}) {
        float high = bank(at, size); here = smoothstep(0.50 - 0.5 * share, 0.80 - 0.5 * share, high);
      }
      if (fog.w > 0.0) here *= mix(1.0, smoothstep(0.32, 0.62, swells(at * 0.61, 9000.0, size).b + 0.25 * share), fog.w);
      float took = 1.0 - exp(-fog.z * here * (to - from) * (0.35 + 0.65 * share)); if (took <= 0.0) continue;
      // The sun comes down through what lies above, and what it hits glows; deeper down it is grey.
      float down = 1.0 / (1.0 + 0.12 * fog.z * max(0.0, fog.x + fog.y - 0.5 * (max(low, 0.0) + top)) * 2.0);
      vec3 place = eye + ray * middle; got += left * took * (glow * mix(0.25 * (1.0 - cloudOver.x), 1.0, shadeAt(place)) * mix(0.55, 1.0, down) * side + grey * mix(0.8, 1.0, down)); left *= 1.0 - took;
      if (left < 0.004) break;
    }
  }

  // Rain or snow everywhere: the farther away, the less is seen, and in curtains, some thicker than others.
  if (rain.x > 0.0) {
    float was = 240.0, end = far, level = max(length(ray - eyeUp.xyz * mu), 0.05); if (mu > 0.0) end = min(end, meets(h, mu, rain.z * 1e-3, true) * 1e3); vec3 glow = (sun * shadeAt(eye) * (0.25 * hazy(0.75, cosine) + 0.05) + 0.6 * fromSky + 0.4 * fromLand) * mix(0.92, 1.3, rain.w);
    // The cover is thinner towards the sun, and low over the horizon there one looks out under its edge.
    float gap = (1.0 - 0.6 * rain.w) * exp(-max(mu, 0.0) * 7.0) * smoothstep(-0.012, 0.01, mu) * mix(0.4, 1.0, pow(0.5 + 0.5 * dot(level > 0.06 ? normalize(ray - eyeUp.xyz * mu) : keyTo, normalize(keyTo - eyeUp.xyz * dot(keyTo, eyeUp.xyz) + 1e-4)), 2.0));
    for (int i = 0; i < 6; i++) {
      // One curtain behind the other, each at its own distance, so that they hang straight down, and lean as the wind has it.
      float next = was * 2.2, to = min(i == 5 ? end : next, end); if (to <= was || left < 0.02) break; float ring = was * 1.48 / level, y = eyeUp.w + mu * ring; vec2 at = (eye + ray * ring).xz - rainWind + rainLean * y;
      float a = swells(at, 26000.0, was * 0.2).b, b = swells(at.yx + 3000.0, 9500.0, was * 0.08).r, c = swells(at * 1.7 + 700.0, 3100.0, was * 0.03).b, much = clamp(0.5 + 3.4 * (a - 0.36) + 3.2 * (b - 0.5) + 1.4 * (c - 0.36), 0.0, 2.0), here = mix(1.0, 0.12 + 0.95 * much, rain.y);
      // Where more falls it is darker, and through the gaps the light of what lies behind comes in.
      float took = 1.0 - exp(-rain.x * here * (to - was)); got += left * took * glow * mix(vec3(1.0), mix(vec3(1.5), vec3(0.44, 0.47, 0.51), smoothstep(0.1, 1.4, much)), rain.y) * (1.0 + 8.0 * gap * float(i) * 0.2 * (1.0 - 0.8 * smoothstep(0.2, 1.2, much))); left *= 1.0 - took; was = to;
    }
  }

  // Shafts under single clouds: seen from the side they are veils that hang down and lean with the wind.
  for (int i = 0; i < shafts; i++) {
    vec4 c = shaftAt[i], how = shaftHow[i]; float top = c.w, y = eyeUp.w;
    // In the frame that leans with the column it stands upright: x, z of a place at height y are moved by the lean.
    vec2 o = eye.xz - c.xy + how.xy * (top - y), d = ray.xz - how.xy * mu; float dd = max(dot(d, d), 1e-6), t = -dot(o, d) / dd, r2 = dot(o + d * t, o + d * t), s = c.z / sqrt(dd);
    float from = 0.0, to = far, up = meets(h, mu, top * 1e-3, y < top); if (y < top) { if (mu > 0.0) to = min(to, up * 1e3); } else { if (up <= 0.0) continue; from = up * 1e3; }
    if (to <= from || t < -2.0 * s) continue;
    float in_ = 1.7725 * s * exp(-r2 / (c.z * c.z)) * (bell((to - t) / s) - bell((from - t) / s)); if (in_ < 1.0) continue;
    vec3 p = eye + ray * clamp(t, from, to); float high = heightOf(p), falls = clamp(high / top, 0.0, 1.0);
    // Streaks: gusts let more fall in one place than beside it, and it takes minutes to come down.
    vec2 q = p.xz - c.xy + how.xy * (top - high); float side = dot(q, vec2(-d.y, d.x)) / sqrt(dd); vec4 g = textureLod(farGrain, vec2(side / 5200.0 + how.w, (high + clock * 7.0) / 21000.0 + how.w * 3.0), log2(max(clamp(t, from, to) * pixel, 1.0) / 5200.0 * 512.0)), g2 = textureLod(farGrain, vec2(side / 1700.0 + how.w * 5.0, (high + clock * 7.0) / 15000.0), log2(max(clamp(t, from, to) * pixel, 1.0) / 1700.0 * 512.0));
    float took = (1.0 - exp(-in_ * how.z * max(0.0, 0.25 + 1.3 * g.b + 0.7 * (g2.b - 0.5)) * mix(0.55, 1.0, smoothstep(0.0, 0.25, falls)) * smoothstep(1.0, 0.86, falls))) * cloudsLeave(p); if (took <= 0.0) continue;
    vec3 lost, air = airTo(p, lost), light; float lit = 0.0; for (int k = 0; k < 5; k++) lit += shadeAt(eye + ray * clamp(t + s * (float(k) - 2.0) * 0.55, from, to)) * 0.2; float under = mix(0.3, 1.0, smoothstep(0.0, 0.7, lit)); lit = mix(0.6, 0.25 + 0.75 * lit, mix(0.25, 1.0, smoothstep(0.06, 0.30, keyFlat.y))); // a low sun shines along the floors of the clouds' volume, and their edges would lie across the shaft as level lines
    light = (sun * lit * under * under * (0.55 * hazy(0.8, cosine) + 0.055 + 0.11 * bowOf(cosine)) + 0.55 * fromSky * 0.8 + 0.45 * fromLand) * under; // under its cloud the rain has little sky above it, and is dark
    got += left * took * (light * lost + air); left *= 1.0 - took;
  }
  if (left > 0.9995) discard;
  ink = vec4(got, 1.0 - left);
}`

/**
 * The rain under single clouds. A layer says how much of it rains (`rains`, 0 to 1 of its tallest clouds); its shafts hang
 * under those clouds and go with them, and the farthest are faint, so that none comes or goes at once.
 */
export function shaftsOf(layers, wayOf, [x, , z]) {
  const all = []
  for (const { layer, plan: { heaps, scene: { across, base }, form } } of layers) {
    const { rains = 0, less = 0 } = layer; if (!(rains > 0) || !heaps.length) continue
    const way = wayOf(layer), many = Math.max(1, Math.round(heaps.length * Math.min(rains, 1) * 0.12)), near = v => v - Math.round(v / across) * across
    heaps.slice(0, many).forEach((h, i) => {
      const dx = near(h.x + way[0] - x), dz = near(h.z + way[1] - z), far = Math.hypot(dx, dz), edge = across / 2, share = Math.max(0, Math.min(1, (edge * 1.0 - Math.max(Math.abs(dx), Math.abs(dz))) / 4000)) * Math.max(0, 1 - less / (200 * form.size))
      if (share > 0) all.push({ at: [x + dx, z + dz], wide: Math.min(h.wide * 0.62, 5200), top: base + 60, thick: (0.0005 + 0.0005 * ((i * 0.37) % 1)) * share * Math.min(3.4, 0.4 + rains) / form.size, far })
    })
  }
  return all.sort((a, b) => a.far - b.far).slice(0, SHAFTS)
}

export function makeMist(gl, air) {
  const pass = program(gl, CORNERS(air.source), MIST(air.source), 'mist')
  return {
    /**
     * Lays fog and falling rain over the scene. weather.fog: { top, uneven, sight, patchy, wind }, metres, `sight` how far one
     * sees in it; weather.veil: { sight, curtains, from, white }; weather.shafts: [{ at: [x, z], wide, top, lean, thick }].
     */
    draw(frame, scene, values, way, fallen) {
      const { fog = null, veil = null, wind } = frame.weather, shafts = [...frame.weather.shafts ?? [], ...fallen]; if (!fog?.sight && !veil?.sight && !shafts.length) return
      const at = new Float32Array(4 * SHAFTS), how = new Float32Array(4 * SHAFTS), list = shafts.slice(0, SHAFTS), ROUND = 9000 * 64
      list.forEach(({ at: [x, z], wide, top, thick, lean = wind.map(v => v * 0.045) }, i) => { at.set([x, z, wide, top], 4 * i); how.set([...lean, thick, (i * 0.618) % 1], 4 * i) })
      flat(gl, 'over'); gl.bindFramebuffer(gl.FRAMEBUFFER, scene.frame); gl.viewport(0, 0, scene.width, scene.height)
      pass.use().set({
        ...values, farthest: scene.far, pixel: 2 / frame.projection[5] / scene.height, clock: wrap(frame.time, 3000),
        fog: fog?.sight ? [fog.top ?? 90, fog.uneven ?? 18, 3 / fog.sight, fog.patchy ?? 0] : [0, 0, 0, 0], fogWind: way.map(v => wrap(-0.25 * v, ROUND)),
        rain: veil?.sight ? [3 / veil.sight, veil.curtains ?? 0.7, veil.from ?? 900, veil.white ?? 0] : [0, 0, 0, 0], rainWind: way.map(v => wrap(v, 26000 * 7)), rainLean: wind.map(v => v * 0.045), shafts: list.length, shaftAt: at, shaftHow: how,
      }); whole(gl); flat(gl)
    },
  }
}
