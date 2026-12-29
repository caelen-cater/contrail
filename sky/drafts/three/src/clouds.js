import { EARTH } from './air.js'
import { Pass } from './card.js'

// What a cloud is, for every shader that asks. A place q has metres of air to the east and south in x and z (the air
// moves with the wind, so clouds stand still in it) and the height above the round earth in y.
export const cloudShader = `
uniform sampler3D shell, billows, lamp;
uniform vec4 box; // how wide the sky is until it repeats, the bottom and the top of the layer, the base of the clouds
uniform float thick; uniform vec3 sunTowards;
const float EARTH = ${EARTH}.0;
const float REACH = 130.0; // the billows move the surface by no more than this
vec3 inBox(vec3 q) { return vec3(q.xz / box.x, (q.y - box.y) / (box.z - box.y)).xyz; }
vec2 shellAt(vec3 q) { return textureLod(shell, inBox(q), 0.0).rg; }

// How deep a place lies inside a cloud, in metres, and over how many metres its rim becomes thick. 'wide' is what one
// pixel covers there: finer cells are not drawn. Large clouds are crisp above and soft below, small ones are torn.
float depthAt(vec3 q, vec2 e, float wide, bool near, out float soft, out float crease) {
  float y = q.y - box.w, calm = mix(0.3, 1.0, smoothstep(0.0, mix(260.0, 110.0, e.y), y));
  vec4 b = textureLod(billows, q * (20.0 / 32000.0), log2(max(wide, 1.0) / 12.5)) - 0.74;
  float torn = clamp(e.y + b.r * 1.4 + 0.25 - 0.35 * smoothstep(0.0, 700.0, y), 0.0, 1.0);
  crease = calm * (b.g + 0.7 * b.b) - 0.1 * (1.0 - calm);
  float knobs = 0.62 + 0.62 * smoothstep(-0.5, 0.2, b.r); // some sides are smoother than others
  float d = e.x + calm * dot(b, vec4(190.0, 135.0, 84.0 * knobs, 40.0 * knobs)) - torn * 28.0;
  // The finer cells add no more than 20 metres, so outside they need not be asked.
  if (near && wide < 12.0 && d > -20.0) {
    vec3 swirl = (b.gba) * mix(14.0, 60.0, torn);
    vec4 s = textureLod(billows, (q.zyx + vec3(31.0, 7.0, 13.0) + swirl) * (164.0 / 32000.0), log2(max(wide, 0.05) / 1.52)) - 0.74;
    float show = mix(0.2, 1.0, calm) * smoothstep(12.0, 6.0, wide);
    crease += show * (0.7 * s.r + 0.65 * s.g + 0.55 * s.b + 0.4 * s.a);
    d += show * (dot(s, vec4(24.0, 15.5, 10.5, 7.0)) - torn * 34.0 * (s.g + s.b));
    if (wide < 1.6) {
      vec4 f = textureLod(billows, (q.yxz + s.gba * 9.0 + swirl * 0.4) * (1804.0 / 32000.0), log2(max(wide, 0.02) / 0.139)) - 0.74;
      d += show * smoothstep(1.6, 0.6, wide) * dot(f, vec4(6.5, 4.6, 2.9, 1.7)) * mix(1.0, -1.6, torn);
      crease += show * smoothstep(1.6, 0.6, wide) * (0.5 * f.r + 0.5 * f.g + 0.4 * f.b);
    }
  }
  soft = max(mix(mix(60.0, 5.5, smoothstep(0.0, 380.0, y)), 62.0, torn * torn), wide * 2.0);
  return d;
}
float denseAt(float d, float soft) { return thick * smoothstep(0.0, soft, d); }

// How much of the sun reaches a place, past the clouds.
float shadeAt(vec3 q) {
  if (q.y > box.z) return 1.0;
  if (q.y < box.y) q += sunTowards * ((box.y - q.y) / max(0.03, sunTowards.y));
  return textureLod(lamp, inBox(q), 0.0).a;
}
`

export const makeClouds = (air, shared, quality) => new Pass('Clouds', `
${air.shader}
${cloudShader}
uniform sampler2D grain; uniform mat4 fromClip, fromView; uniform vec3 eye; uniform vec2 drift, full, nudge; uniform float often, turn, ground;
layout(location = 0) out vec4 light; layout(location = 1) out vec4 where;

float lobe(float g, float c) { float g2 = g * g; return (1.0 - g2) / (12.566371 * pow(1.0 + g2 - 2.0 * g * c, 1.5)); }
float phase(float c, float k) { return mix(lobe(0.82 * k, c), lobe(-0.28 * k, c), 0.32); }

void slab(vec3 ray, out float from, out float to) {
  float b = ray.y * (EARTH + eye.y);
  float low = b * b - (eye.y - box.y) * (2.0 * EARTH + eye.y + box.y), high = b * b - (eye.y - box.z) * (2.0 * EARTH + eye.y + box.z);
  float floorLine = b * b - eye.y * (2.0 * EARTH + eye.y);
  from = 0.0; to = -1.0;
  if (eye.y < box.y) { if (b < 0.0 && floorLine > 0.0) return; from = -b + sqrt(low); to = -b + sqrt(high); }
  else if (eye.y < box.z) to = b < 0.0 && low > 0.0 ? -b - sqrt(low) : -b + sqrt(high);
  else if (b < 0.0 && high > 0.0) { from = -b - sqrt(high); to = low > 0.0 ? -b - sqrt(low) : -b + sqrt(high); }
}

void main() {
  vec2 at = (floor(gl_FragCoord.xy) * often + nudge) / full;
  vec4 view = fromClip * vec4(at * 2.0 - 1.0, 1.0, 1.0);
  vec3 ray = normalize((fromView * vec4(view.xyz / view.w, 0.0)).xyz);
  float pixel = 2.0 * fromClip[1][1] / full.y;
  float luck = fract(texelFetch(grain, ivec2(gl_FragCoord.xy) & 63, 0).r + turn * 0.6180339887);
  float luck2 = fract(texelFetch(grain, (ivec2(gl_FragCoord.xy) + ivec2(29, 13)) & 63, 0).r + turn * 0.7548776662);
  vec3 centre = vec3(0.0, EARTH, 0.0);
  float cosine = dot(ray, sunTowards);

  float from, to; slab(ray, from, to);
  light = vec4(0.0); where = vec4(400.0, 0.0, 0.0, 0.0);
  float through = 1.0, far = 0.0, sum = 0.0; vec3 glow = vec3(0.0);
  if (to > from) {
    to = min(to, 240000.0);
    // The light at the bottom and at the top of the layer, there where the ray meets it.
    vec3 about = (ray * mix(from, to, 0.3) + eye), up = normalize(about + centre);
    vec3 skyLow, skyHigh;
    vec3 sunLow = GetSunAndSkyScalarIrradiance(up * (EARTH + box.y) * 0.001, sunTowards, skyLow), sunHigh = GetSunAndSkyScalarIrradiance(up * (EARTH + box.z) * 0.001, sunTowards, skyHigh);
    skyLow /= 6.2831853; skyHigh /= 6.2831853; // onto a level surface
    vec3 fromBelow = 0.16 * (sunLow * max(0.0, sunTowards.y) * 0.6 + skyLow) * 0.318;
    float hs, hc, depthHere = eye.y > box.y && eye.y < box.z ? depthAt(vec3(drift.x, eye.y, drift.y), shellAt(vec3(drift.x, eye.y, drift.y)), 0.1, true, hs, hc) : -1.0;
    vec3 paleLow = mix(sunLow, vec3(dot(sunLow, vec3(0.3, 0.5, 0.2))), 0.6), paleHigh = mix(sunHigh, vec3(dot(sunHigh, vec3(0.3, 0.5, 0.2))), 0.6);
    float tones[8]; float spread = 1.0;
    for (int n = 0; n < 8; n++) { tones[n] = phase(cosine, spread); spread *= 0.52; }

    bool outsideHere = eye.y < box.y || eye.y > box.z || depthHere <= 0.0;
    float t = from + luck * (outsideHere ? max(12.0, from * 0.004) : 2.5), before = from, cloud = -1.0; bool outside = outsideHere;
    for (int i = 0; i < STEPS; i++) {
      if (t > to) break;
      vec3 p = eye + ray * t;
      float y = p.y + dot(p.xz, p.xz) / (2.0 * EARTH);
      vec3 q = vec3(p.x + drift.x, y, p.z + drift.y);
      float wide = t * pixel, least = max(3.0, t * 0.0035) * (1.0 + float(i) * 0.012);
      vec2 e = shellAt(q);
      if (e.x < -REACH) { t += max(least, (-e.x - REACH) * 0.85 + 25.0); continue; }
      float soft, crease, d = depthAt(q, e, wide, true, soft, crease);
      if (d <= 0.0) { before = t; t += max(least, -d * 0.45); outside = true; continue; }
      if (outside) {
        // Back to where the cloud begins, so that every ray goes in from its very surface.
        float a = max(before, from), b = t;
        for (int k = 0; k < 3; k++) {
          float m = 0.5 * (a + b); vec3 g = eye + ray * m; g = vec3(g.x + drift.x, g.y + dot(g.xz, g.xz) / (2.0 * EARTH), g.z + drift.y);
          float gs, gc; if (depthAt(g, shellAt(g), wide, true, gs, gc) > 0.0) b = m; else a = m;
        }
        outside = false; t = b + luck * max(least, soft * 0.35); continue;
      }
      // Inside there are thinner places too, which one sees go by.
      float dense = denseAt(d, soft) * mix(1.0, clamp(0.75 + 0.75 * crease, 0.3, 1.3), smoothstep(10.0, 70.0, d));
      float step = min(max(least, soft * 0.35) * (1.0 + 2.0 * (1.0 - through)), 2.5 + 0.1 * t); // short ones before the lens, or thin mist would be grain

      // Towards the sun: a few places near by in full detail, and then what the volume knows.
      if (through > 0.12 || cloud < 0.0) {
      float way = 0.0, reach = max(1.0, wide * 0.12); cloud = 0.0;
      for (int k = 0; k < LIGHTS; k++) {
        float next = way + reach * (LIGHTS == 5 ? 11.0 : 18.0) * exp2(float(k) * 1.1), middle = 0.5 * (way + next);
        vec3 s = q + sunTowards * middle; vec2 se = shellAt(s);
        if (se.x > -REACH) { float ss, sc, sd = depthAt(s, se, max(wide, 1.6 + middle * 0.1), k < 2, ss, sc), blur = 0.4 * (next - way); cloud += thick * smoothstep(-blur, ss + blur, sd) * (next - way); }
        way = next;
      }
      cloud += textureLod(lamp, inBox(q + sunTowards * way), 0.0).r;
      }
      vec4 known = textureLod(lamp, inBox(q), 0.0);
      float a = 1.0, b = 1.0, first = 0.0, deep = 0.0, inside = mix(1.0, 0.7, exp(-d * 0.06)) * mix(0.66, 1.06, smoothstep(-0.7, 0.3, crease));
      for (int n = 0; n < 8; n++) { float l = a * tones[n] * exp(-b * cloud); if (n < 3) first += l * (n == 0 ? 1.0 : inside); else deep += l * inside; a *= 0.76; b *= 0.52; }
      deep += 0.022 * inside / (1.0 + 0.03 * cloud);
      float rise = clamp((y - box.y) / (box.z - box.y), 0.0, 1.0), open = exp(-max(d, 0.0) * 0.012) * mix(0.5, 1.1, smoothstep(-0.75, 0.3, crease));
      vec3 source = mix(sunLow, sunHigh, rise) * first + mix(paleLow, paleHigh, rise) * deep
        + mix(skyLow, skyHigh, rise) * 0.318 * known.g * open
        + fromBelow * known.b * open;
      float left = exp(-dense * step);
      glow += through * (1.0 - left) * source;
      through *= left;
      far += t * through; sum += through;
      if (through < 0.012) break;
      t += step;
    }
  }
  // How much of the air in front lies in the shade of clouds: the shafts of light.
  if (sum > 0.0) far /= sum;
  float end = through < 0.5 ? min(far, 60000.0) : 60000.0;
  float b = ray.y * (EARTH + eye.y), line = b * b - eye.y * (2.0 * EARTH + eye.y);
  if (b < 0.0 && line > 0.0) end = min(end, -b - sqrt(line));
  float shade = 0.0, weight = 0.0;
  for (int i = 0; i < SHAFTS; i++) {
    float s = (float(i) + luck2) / float(SHAFTS), t = end * s * s, w = s * exp(-t / 22000.0);
    vec3 p = eye + ray * t; p.y += dot(p.xz, p.xz) / (2.0 * EARTH);
    shade += w * (1.0 - shadeAt(vec3(p.x + drift.x, p.y, p.z + drift.y))); weight += w;
  }
  where.g = shade / max(weight, 1e-4);
  if (sum > 0.0) {
    // Far away the air has hidden the clouds before the tables lose their exactness.
    float cover = clamp((1.0 - through) / 0.988, 0.0, 1.0), haze = 1.0 - smoothstep(110000.0, 215000.0, far); glow *= haze; cover *= haze; 
    vec3 thinned, air = GetSkyRadianceToPoint((eye + centre) * METER_TO_LENGTH_UNIT, (eye + ray * far + centre) * METER_TO_LENGTH_UNIT, 0.0, sunTowards, thinned);
    light = vec4(glow * thinned + air * cover * (1.0 - 0.55 * where.g), cover); where.r = far * 0.001;
  }
}`, { ...air.given, ...shared }, { ...air.defines, STEPS: quality.steps, LIGHTS: quality.lights, SHAFTS: quality.shafts })

// Puts the few pixels of this frame into the picture that has gathered so far, there where the clouds have moved to.
export const makeSettle = shared => new Pass('Settle', `
uniform sampler2D light, where, before, beforeWhere;
uniform mat4 fromClip, fromView, clipBefore; uniform vec3 moved; uniform vec2 full, few, nudge; uniform float often, fresh;
layout(location = 0) out vec4 result; layout(location = 1) out vec4 place;
// Bright light is pressed together before it is averaged, or a few pixels would outshine all others. The light is that of
// the cloud alone, without its cover, or the rims would turn dark.
vec4 flat4(vec4 c) { float l = 1.0 + 6.0 * dot(c.rgb, vec3(0.2126, 0.7152, 0.0722)) / max(c.a, 1e-4); return vec4(c.rgb / l, c.a); }
vec4 full4(vec4 c) { float l = 1.0 - 6.0 * dot(c.rgb, vec3(0.2126, 0.7152, 0.0722)) / max(c.a, 1e-4); return vec4(c.rgb / max(l, 0.02), c.a); }
// No light without cover, which the curve below can make up.
vec4 tame(vec4 c) { float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722)); c.a = clamp(c.a, 0.0, 1.0); return vec4(c.rgb * min(1.0, 0.155 * c.a / max(l, 1e-6)), c.a); }
vec4 sharp(sampler2D map, vec2 at, vec2 size) {
  vec2 p = at * size, m = floor(p - 0.5) + 0.5, f = p - m;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w = w1 + w2, o = w2 / w, a = (m - 1.0) / size, b = (m + o) / size, c = (m + 2.0) / size;
  vec4 sum = textureLod(map, vec2(b.x, a.y), 0.0) * w.x * w0.y + textureLod(map, vec2(a.x, b.y), 0.0) * w0.x * w.y + textureLod(map, b, 0.0) * w.x * w.y + textureLod(map, vec2(c.x, b.y), 0.0) * w3.x * w.y + textureLod(map, vec2(b.x, c.y), 0.0) * w.x * w3.y;
  // The curve swings over beside an edge, and frame after frame that would grow into a second edge.
  ivec2 i = ivec2(m - 0.5), top = ivec2(size) - 1;
  #define NEAR(x, y) texelFetch(map, clamp(i + ivec2(x, y), ivec2(0), top), 0)
  vec4 p0 = NEAR(0, 0), p1 = NEAR(1, 0), p2 = NEAR(0, 1), p3 = NEAR(1, 1);
  return clamp(sum / (w.x * w0.y + w0.x * w.y + w.x * w.y + w3.x * w.y + w.x * w3.y), min(min(p0, p1), min(p2, p3)), max(max(p0, p1), max(p2, p3)));
}
void main() {
  ivec2 here = ivec2(gl_FragCoord.xy / often), most = ivec2(few) - 1;
  vec4 sum = vec4(0.0), rough = vec4(0.0), mean = vec4(0.0), square = vec4(0.0), least = vec4(1e4), top = vec4(0.0), spot = vec4(1e4, 0.0, 0.0, 0.0);
  float all = 0.0, allRough = 0.0, best = 0.0, shade = 0.0, way = 0.0, covered = 1e-5;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 c = clamp(here + ivec2(x, y), ivec2(0), most);
    vec4 s = flat4(texelFetch(light, c, 0)), w = texelFetch(where, c, 0);
    vec2 off = (vec2(here + ivec2(x, y)) * often + nudge) - gl_FragCoord.xy; float d2 = dot(off, off);
    float k = exp(-d2 * (often > 2.5 ? 0.6 : 1.4)), r = exp(-d2 * 0.7 / (often * often));
    sum += s * k; all += k; best = max(best, k); rough += s * r; allRough += r; shade += w.g * r;
    float near = (0.02 * r + k) * s.a; way += near * w.r; covered += near;
    mean += s; square += s * s; least = min(least, s); top = max(top, s);
    if (w.r < spot.r) spot = w;
  }
  mean /= 9.0; vec4 spread = sqrt(max(square / 9.0 - mean * mean, 0.0));
  rough /= allRough; shade /= allRough;
  float distant = covered > 1e-4 ? way / covered : 400.0; // of the cloud that is seen here, for what is drawn among the clouds
  vec4 now = all > 1e-3 ? sum / all : rough;
  vec2 uvHere = gl_FragCoord.xy / full;
  vec4 view = fromClip * vec4(uvHere * 2.0 - 1.0, 1.0, 1.0);
  vec3 ray = normalize((fromView * vec4(view.xyz / view.w, 0.0)).xyz);
  vec4 was = clipBefore * vec4(ray * spot.r * 1000.0 + moved, 1.0);
  vec2 then = was.xy / was.w * 0.5 + 0.5;
  bool lost = fresh > 0.5 || was.w <= 0.0 || any(lessThan(then, vec2(0.0))) || any(greaterThan(then, vec2(1.0)));
  float count = 0.0; vec4 old = rough;
  if (!lost) {
    vec4 oldPlace = textureLod(beforeWhere, then, 0.0);
    old = flat4(sharp(before, then, full));
    count = oldPlace.b;
    // Something else was there before, if it was much nearer or farther. That only happens when the camera has come a long way.
    float before2 = length(ray * spot.r * 1000.0 + moved) * 0.001, apart = abs(oldPlace.r - before2) / max(min(oldPlace.r, before2), 0.03);
    float other = smoothstep(0.35, 0.8, apart) * smoothstep(0.003, 0.02, length(moved) * 0.001 / max(min(spot.r, oldPlace.r), 0.01));
    vec4 middle = mean, room = spread * 1.6 + 0.02 * mean + 0.0004;
    // With few rays the edge of a cloud may lie between them.
    vec4 kept = often > 2.5 ? clamp(old, min(least, middle - room), max(top, middle + room)) : clamp(old, min(least, middle - room), middle + room);
    // Where hardly anything moves, near or far, what has gathered is right even if this frame's rays have missed a small cloud.
    float parallax = length(moved) * 0.001 / max(min(spot.r, oldPlace.r), 0.01) * full.y / (2.0 * fromClip[1][1]);
    kept = mix(old, kept, smoothstep(0.1, 0.5, max(parallax, 0.3 * length((then - uvHere) * full))));
    float off = max(max(abs(kept.r - old.r), abs(kept.g - old.g)), max(abs(kept.b - old.b), abs(kept.a - old.a)));
    old = mix(tame(kept), rough, other); count *= clamp(1.0 - off * 6.0, 0.15, 1.0) * (1.0 - other);
    shade = mix(shade, oldPlace.g, 0.9 * (1.0 - other));
    if (oldPlace.a < 390.0 && covered > 1e-4) distant = mix(distant, oldPlace.a, (1.0 - other) * (1.0 - 0.6 * best));
  }
  // Until enough has gathered, what lies round about helps out.
  float share = best / (count + best);
  vec4 seen = mix(rough, now, clamp(count * 0.5, 0.0, 1.0) * step(0.02, best));
  if (count < 0.5) share = 1.0;
  result = full4(tame(mix(old, seen, share)));
  place = vec4(spot.r, shade, min(count + best, KEEP), distant);
}`, shared, { KEEP: '14.0' })
