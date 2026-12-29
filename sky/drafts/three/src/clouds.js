import { EARTH } from './air.js'
import { Pass } from './card.js'

// What a cloud is, for every shader that asks. The sky has up to MOST layers of cloud, each with a wind of its own: a
// place p has metres to the east and south of the eye in x and z and the height above the round earth in y, and q = airAt(n, p)
// is the same place in the air of layer n, in which its clouds stand still.
export const MOST = 4
export const cloudShader = `
uniform sampler3D shell, billows, lamp;
uniform int layers;
uniform vec4 boxes[${MOST}]; // how wide the sky is until it repeats, the bottom and the top of the layer, the base of the clouds
uniform vec4 parts[${MOST}]; // where its floors are in the shell, and in the lamp: the first and how many, in shares of the volume
uniform vec4 forms[${MOST}]; // the size of its heads against a fair cumulus, how far they stand out, how soft it is, how torn
uniform vec4 looks[${MOST}]; // how much light it takes in a metre, how well light seeps through, whether it has a level base, how much the large waves take
uniform vec4 winds[${MOST}]; // where its air has got to, once for the piece that repeats, once for the large waves
uniform vec4 fades[${MOST}]; // how many metres it has shrunk, half a floor, how much of the sky's light comes to it from above, the height at which its water has turned into ice
uniform vec3 sunTowards;
const float EARTH = ${EARTH}.0;
const float REACH = 130.0; // the billows move the surface by no more than this, for clouds of size 1
vec3 airAt(int n, vec3 p) { return vec3(p.x + winds[n].x, p.y, p.z + winds[n].y); }
float riseIn(int n, float y) { return clamp((y - boxes[n].y) / (boxes[n].z - boxes[n].y), fades[n].y, 1.0 - fades[n].y); }
vec2 shellAt(int n, vec3 q) { return textureLod(shell, vec3(q.xz / boxes[n].x, parts[n].x + parts[n].y * riseIn(n, q.y)), 0.0).rg; }
vec4 lampAt(int n, vec3 q) { return textureLod(lamp, vec3(q.xz / boxes[n].x, parts[n].z + parts[n].w * riseIn(n, q.y)), 0.0); }
// Clouds dissolve by shrinking. Waves far wider than the piece that repeats make some regions poorer, so that nobody sees it repeat.
float lessAt(int n, vec3 q) {
  float wave = looks[n].w > 0.0 ? clamp(2.4 * (0.86 - textureLod(billows, vec3((q.xz - winds[n].xy + winds[n].zw) / 61000.0, 0.37).xzy, 0.0).r), 0.0, 1.0) : 0.0;
  return fades[n].x + looks[n].w * wave;
}

// How deep a place lies inside a cloud, in metres, and over how many metres its rim becomes thick. 'wide' is what one
// pixel covers there: finer cells are not drawn. Large clouds are crisp above and soft below, small ones are torn.
float depthAt(int n, vec3 q, vec2 e, float wide, bool near, out float soft, out float crease) {
  float size = forms[n].x, level = looks[n].z; q /= size; wide /= size;
  float y = q.y - boxes[n].w / size, calm = mix(1.0, mix(0.3, 1.0, smoothstep(0.0, mix(260.0, 110.0, e.y), y)), level);
  vec4 b = textureLod(billows, q * (20.0 / 32000.0), log2(max(wide, 1.0) / 12.5)) - 0.74;
  float torn = clamp(e.y + forms[n].w + b.r * 1.4 + 0.25 - 0.35 * smoothstep(0.0, 700.0, y) * level, 0.0, 1.0), push = calm * forms[n].y;
  // Ice: no heads, but threads that the wind has drawn out.
  float ice = smoothstep(-900.0, 700.0, q.y * size - fades[n].w);
  if (ice > 0.0) {
    vec4 thread = textureLod(billows, vec3(q.x * 0.0000875 + q.z * 0.0000375, q.y * 0.0003, q.z * 0.000625 - q.x * 0.00025), log2(max(wide, 1.0) / 20.0)) - 0.74;
    b = mix(b, thread * vec4(0.9, 0.6, 0.5, 0.5) - 0.12 * e.y, ice); torn = mix(torn, clamp(0.55 * e.y + 0.45, 0.0, 1.0), ice);
  }
  crease = calm * (b.g + 0.7 * b.b) - 0.1 * (1.0 - calm);
  float knobs = 0.62 + 0.62 * smoothstep(-0.5, 0.2, b.r); // some sides are smoother than others
  float d = e.x / size + push * dot(b, vec4(190.0, 135.0, 84.0 * knobs, 40.0 * knobs)) - torn * 28.0;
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
  soft = max(mix(mix(60.0, 5.5, smoothstep(0.0, 380.0, y) * level + 0.6 * (1.0 - level)), 62.0, torn * torn) * forms[n].z, wide * 2.0) * size;
  return d * size;
}
float denseAt(int n, float d, float soft) { return looks[n].x * smoothstep(0.0, soft, d); }

// How much of the sun reaches a place, past the clouds of one layer, of those above a height, or of all.
float shadeIn(int n, vec3 p) {
  if (p.y > boxes[n].z || (p.y < boxes[n].y && sunTowards.y <= 0.0)) return 1.0;
  if (p.y < boxes[n].y) p += sunTowards * ((boxes[n].y - p.y) / max(0.03, sunTowards.y));
  float left = lampAt(n, airAt(n, p)).a;
  return mix(left, 1.0, smoothstep(0.0, 260.0 * forms[n].x, fades[n].x));
}
float shadeOver(int but, vec3 p) { float left = 1.0; for (int n = 0; n < layers; n++) if (n != but && boxes[n].z > boxes[but].z) left *= shadeIn(n, p); return 0.3 + 0.7 * left; }
float shadeAt(vec3 p) { float left = 1.0; for (int n = 0; n < layers; n++) left *= shadeIn(n, p); return left; }
`

export const makeClouds = (air, shared, quality) => new Pass('Clouds', `
${air.shader}
${cloudShader}
uniform sampler2D grain; uniform mat4 fromClip, fromView; uniform vec3 eye, murk; uniform vec2 full, nudge; uniform float often, turn, albedo;
layout(location = 0) out vec4 light; layout(location = 1) out vec4 where;

float lobe(float g, float c) { float g2 = g * g; return (1.0 - g2) / (12.566371 * pow(1.0 + g2 - 2.0 * g * c, 1.5)); }
float phase(float c, float k) { return mix(lobe(0.82 * k, c), lobe(-0.28 * k, c), 0.32); }

void slab(vec3 ray, vec4 box, out float from, out float to) {
  float b = ray.y * (EARTH + eye.y);
  float low = b * b - (eye.y - box.y) * (2.0 * EARTH + eye.y + box.y), high = b * b - (eye.y - box.z) * (2.0 * EARTH + eye.y + box.z);
  float floorLine = b * b - eye.y * (2.0 * EARTH + eye.y);
  from = 0.0; to = -1.0;
  if (eye.y < box.y) { if (b < 0.0 && floorLine > 0.0) return; from = -b + sqrt(low); to = -b + sqrt(high); }
  else if (eye.y < box.z) to = b < 0.0 && low > 0.0 ? -b - sqrt(low) : -b + sqrt(high);
  else if (b < 0.0 && high > 0.0) { from = -b - sqrt(high); to = low > 0.0 ? -b - sqrt(low) : -b + sqrt(high); }
}
vec3 bowed(vec3 p) { return vec3(p.x, p.y + dot(p.xz, p.xz) / (2.0 * EARTH), p.z); }
vec3 pale(vec3 c) { return mix(c, vec3(dot(c, vec3(0.3, 0.5, 0.2))), 0.6); }

void main() {
  vec2 at = (floor(gl_FragCoord.xy) * often + nudge) / full;
  vec4 view = fromClip * vec4(at * 2.0 - 1.0, 1.0, 1.0);
  vec3 ray = normalize((fromView * vec4(view.xyz / view.w, 0.0)).xyz);
  float pixel = 2.0 * fromClip[1][1] / full.y;
  float luck = fract(texelFetch(grain, ivec2(gl_FragCoord.xy) & 63, 0).r + turn * 0.6180339887);
  float luck2 = fract(texelFetch(grain, (ivec2(gl_FragCoord.xy) + ivec2(29, 13)) & 63, 0).r + turn * 0.7548776662);
  vec3 centre = vec3(0.0, EARTH, 0.0);
  float cosine = dot(ray, sunTowards);

  // Where the ray is in which layer, and the light at the bottom and at the top of each, there where the ray meets it.
  float froms[MOST], tos[MOST], start = 1e9, end = -1.0; vec3 sunLow[MOST], sunHigh[MOST], skyLow[MOST], skyHigh[MOST], fromBelow[MOST];
  for (int n = 0; n < layers; n++) {
    slab(ray, boxes[n], froms[n], tos[n]);
    if (tos[n] <= froms[n]) { froms[n] = 1e9; tos[n] = -1.0; continue; }
    tos[n] = min(tos[n], 240000.0); start = min(start, froms[n]); end = max(end, tos[n]);
    vec3 up = normalize(ray * mix(froms[n], tos[n], 0.3) + eye + centre), low, high;
    sunLow[n] = GetSunAndSkyScalarIrradiance(up * (EARTH + boxes[n].y) * 0.001, sunTowards, low); sunHigh[n] = GetSunAndSkyScalarIrradiance(up * (EARTH + boxes[n].z) * 0.001, sunTowards, high);
    skyLow[n] = low * fades[n].z / 6.2831853; skyHigh[n] = high * fades[n].z / 6.2831853; // onto a level surface
    fromBelow[n] = albedo * (sunLow[n] * max(0.0, sunTowards.y) * 0.6 + skyLow[n]) * 0.318;
  }
  light = vec4(0.0); where = vec4(400.0, 0.0, 0.0, 0.0);
  float through = 1.0, far = 0.0, sum = 0.0; vec3 glow = vec3(0.0);
  if (end > start) {
    float tones[8]; float spread = 1.0;
    for (int n = 0; n < 8; n++) { tones[n] = phase(cosine, spread); spread *= 0.52; }

    int within = -1; float over = 1.0;
    for (int n = 0; n < layers; n++) if (froms[n] == 0.0) { vec3 q = airAt(n, vec3(0.0, eye.y, 0.0)); vec2 e = shellAt(n, q); e.x -= lessAt(n, q); float s, c; if (depthAt(n, q, e, 0.1, true, s, c) > 0.0) { within = n; over = shadeOver(n, vec3(0.0, eye.y, 0.0)); } }
    float t = start + luck * (within < 0 ? max(12.0, start * 0.004) : 2.5), before = start, cloud = -1.0;
    for (int i = 0; i < STEPS; i++) {
      if (t > end) break;
      vec3 p = bowed(eye + ray * t), q; vec2 e = vec2(-1e9, 0.0);
      float wide = t * pixel, least = max(3.0, t * 0.0035) * (1.0 + float(i) * 0.012), jump = 1e9; int n = -1;
      // Which layer the place is in, or how far away the next one is.
      for (int k = 0; k < layers; k++) {
        if (t < froms[k]) { jump = min(jump, froms[k] - t + luck * max(12.0, t * 0.004) * forms[k].x); continue; }
        if (t > tos[k]) continue;
        vec3 here = airAt(k, p); vec2 s = shellAt(k, here); float reach = REACH * forms[k].x * forms[k].y;
        s.x -= fades[k].x;
        if (s.x > -reach) s.x -= lessAt(k, here) - fades[k].x;
        if (s.x < -reach) jump = min(jump, (-s.x - reach) * 0.85 + 25.0 * forms[k].x);
        else if (s.x > e.x) { e = s; q = here; n = k; }
      }
      if (n < 0) { before = t; t += max(least, jump); within = -1; continue; }
      float soft, crease, d = depthAt(n, q, e, wide, true, soft, crease);
      if (d <= 0.0) { before = t; t += max(least, min(jump, -d * 0.45)); within = -1; continue; }
      if (within != n) {
        // Back to where the cloud begins, so that every ray goes in from its very surface.
        float a = max(before, froms[n]), b = t;
        for (int k = 0; k < 3; k++) {
          float m = 0.5 * (a + b); vec3 g = airAt(n, bowed(eye + ray * m)); vec2 ge = shellAt(n, g); ge.x -= lessAt(n, g);
          float gs, gc; if (depthAt(n, g, ge, wide, true, gs, gc) > 0.0) b = m; else a = m;
        }
        within = n; over = shadeOver(n, bowed(eye + ray * b)); t = b + luck * max(least, soft * 0.35); continue;
      }
      // Inside there are thinner places too, which one sees go by.
      float dense = denseAt(n, d, soft) * mix(1.0, clamp(0.75 + 0.75 * crease, 0.3, 1.3), smoothstep(10.0, 70.0, d / forms[n].x));
      float step = min(max(least, soft * 0.35) * (1.0 + 2.0 * (1.0 - through)), 2.5 + 0.1 * t); // short ones before the lens, or thin mist would be grain

      // Towards the sun: a few places near by in full detail, and then what the volume knows.
      if (through > 0.12 || cloud < 0.0) {
      float way = 0.0, reach = max(1.0, wide * 0.12) * forms[n].x; cloud = 0.0;
      for (int k = 0; k < LIGHTS; k++) {
        float next = way + reach * (LIGHTS == 5 ? 11.0 : 18.0) * exp2(float(k) * 1.1), middle = 0.5 * (way + next);
        vec3 s = q + sunTowards * middle; vec2 se = shellAt(n, s); se.x -= fades[n].x;
        if (se.x > -REACH * forms[n].x) { float ss, sc, sd = depthAt(n, s, se, max(wide, 1.6 + middle * 0.1), k < 2, ss, sc), blur = 0.4 * (next - way); cloud += looks[n].x * smoothstep(-blur, ss + blur, sd) * (next - way); }
        way = next;
      }
      cloud += lampAt(n, q + sunTowards * way).r;
      }
      vec4 known = lampAt(n, q);
      float a = 1.0, b = 1.0, first = 0.0, deep = 0.0, inside = mix(1.0, 0.7, exp(-d * 0.06)) * mix(0.66, 1.06, smoothstep(-0.7, 0.3, crease));
      for (int k = 0; k < 8; k++) { float l = a * tones[k] * exp(-b * cloud); if (k < 3) first += l * (k == 0 ? 1.0 : inside); else deep += l * inside; a *= 0.76; b *= 0.52; }
      deep += 0.022 * looks[n].y * inside / (1.0 + 0.03 * cloud);
      float rise = clamp((p.y - boxes[n].y) / (boxes[n].z - boxes[n].y), 0.0, 1.0), open = exp(-max(d, 0.0) * 0.012) * mix(0.5, 1.1, smoothstep(-0.75, 0.3, crease));
      vec3 sunHere = mix(sunLow[n], sunHigh[n], rise);
      vec3 source = over * (sunHere * first + pale(sunHere) * deep)
        + mix(skyLow[n], skyHigh[n], rise) * 0.318 * known.g * open
        + fromBelow[n] * known.b * open;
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
  float stop = through < 0.5 ? min(far, 60000.0) : 60000.0;
  float b = ray.y * (EARTH + eye.y), line = b * b - eye.y * (2.0 * EARTH + eye.y);
  if (b < 0.0 && line > 0.0) stop = min(stop, -b - sqrt(line));
  float shade = 0.0, weight = 0.0;
  for (int i = 0; i < SHAFTS; i++) {
    float s = (float(i) + luck2) / float(SHAFTS), t = stop * s * s, w = s * exp(-t / 22000.0);
    shade += w * (1.0 - shadeAt(bowed(eye + ray * t))); weight += w;
  }
  where.g = shade / max(weight, 1e-4);
  if (sum > 0.0) {
    // Far away the air has hidden the clouds before the tables lose their exactness.
    float cover = clamp((1.0 - through) / 0.988, 0.0, 1.0), haze = 1.0 - smoothstep(110000.0, 215000.0, far); glow *= haze; cover *= haze; 
    vec3 thinned, air = GetSkyRadianceToPoint((eye + centre) * METER_TO_LENGTH_UNIT, (eye + ray * far + centre) * METER_TO_LENGTH_UNIT, 0.0, sunTowards, thinned);
    light = vec4(glow * thinned + air * cover * mix(vec3(1.0), murk, where.g), cover); where.r = far * 0.001;
  }
}`, { ...air.given, ...shared }, { ...air.defines, MOST, STEPS: quality.steps, LIGHTS: quality.lights, SHAFTS: quality.shafts })

// Puts the few pixels of this frame into the picture that has gathered so far, there where the clouds have moved to.
export const makeSettle = shared => new Pass('Settle', `
uniform sampler2D light, where, before, beforeWhere;
uniform mat4 fromClip, fromView, clipBefore; uniform vec3 eye; uniform vec4 boxes[${MOST}], moves[${MOST}]; uniform int layers; uniform vec2 full, few, nudge; uniform float often, fresh;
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
  // The camera and the wind have moved on since the frame before, and every layer has a wind of its own.
  vec3 spotAt = eye + ray * spot.r * 1000.0, moved = moves[0].xyz; float high = spotAt.y + dot(spotAt.xz, spotAt.xz) / 12742000.0, nearest = 1e9;
  for (int n = 0; n < layers; n++) { float off = max(max(boxes[n].y - high, high - boxes[n].z), 0.0); if (off < nearest) { nearest = off; moved = moves[n].xyz; } }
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
}`, shared, { KEEP: '14.0', MOST })
