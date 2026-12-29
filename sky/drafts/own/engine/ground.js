// The floor of the scene: coast, fields, woods and water, just enough of a world to have clouds over it. Another part
// of the picture may take its place, as long as it answers groundAt().
import { LUCK } from './gl.js'

const SWIRL = LUCK + `
vec2 toss2(ivec2 at) { return toss(ivec3(at, 5)).xy; }
float swirl2(vec2 at, ivec2 cells, int seed) {
  at *= vec2(cells);
  ivec2 cell = ivec2(floor(at)); vec2 f = fract(at), w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n[4];
  for (int i = 0; i < 4; i++) { ivec2 c = ivec2(i & 1, i >> 1); float a = toss2(((cell + c) % cells + cells) % cells + seed * 173).x * 6.2831853; n[i] = dot(vec2(cos(a), sin(a)), f - vec2(c)); }
  return mix(mix(n[0], n[1], w.x), mix(n[2], n[3], w.x), w.y) * 1.4;
}
float hills(vec2 at, int cells, int seed, int octaves) {
  float sum = 0.0, part = 0.5;
  for (int i = 0; i < octaves; i++) { sum += swirl2(at, ivec2(cells), seed + i) * part; part *= 0.5; cells *= 2; }
  return sum;
}
`
// Red and green: one field after another, each with its own tone. Blue: hedges and lanes between them. Alpha: woods.
const LAND = SWIRL + `
in vec2 vAt; out vec4 ink;
void main() {
  vec2 bent = vAt + vec2(hills(vAt, 4, 40, 3), hills(vAt, 4, 50, 3)) * 0.035;
  const int WIDE = 9;
  vec2 at = bent * float(WIDE); ivec2 cell = ivec2(floor(at)); vec2 f = fract(at);
  float near = 9.0, next = 9.0; ivec2 mine = ivec2(0);
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) {
    ivec2 c = ivec2(x, y), id = (cell + c + WIDE) % WIDE; vec2 to = vec2(c) + 0.15 + 0.7 * toss2(id + 7) - f; float d = dot(to, to);
    if (d < near) { next = near; near = d; mine = id; } else next = min(next, d);
  }
  // Inside every parish the fields lie along one direction, in strips of uneven width.
  vec2 roll = toss2(mine + 91); float a = roll.x * 3.14159; mat2 turn = mat2(cos(a), sin(a), -sin(a), cos(a));
  vec2 in2 = turn * f * vec2(2.2 + roll.y * 2.0, 5.0 + roll.y * 4.0); ivec2 strip = ivec2(floor(in2)); vec2 e = fract(in2);
  if (toss2(strip + mine * 17 + 3).x > 0.55) { in2.x += 0.5; in2.y *= 0.5; strip = ivec2(floor(in2)) + 40; e = fract(in2); }
  vec2 tone = toss2(strip + mine * 31);
  vec2 rim = min(e, 1.0 - e) / vec2(3.2, 7.0);
  float hedge = (1.0 - smoothstep(0.004, 0.012, min(rim.x, rim.y))) * step(0.35, toss2(strip + 5).y);
  float wood = smoothstep(0.05, 0.075, hills(vAt, 6, 60, 6) - 0.03);
  ink = vec4(tone, hedge, wood);
}`
// What the threads of ice are drawn from: small heads of two sorts, and where the wind up there turns.
const SEEDS = SWIRL + `
in vec2 vAt; out vec4 ink;
float seedling(ivec3 cells, int seed) { return clamp(0.2 + 0.8 * (swirl2(vAt, ivec2(cells.x), seed) + swirl2(vAt, ivec2(cells.y), seed + 1) * 0.8 + swirl2(vAt, ivec2(cells.z), seed + 2) * 0.6), 0.0, 1.0); }
void main() { ink = vec4(seedling(ivec3(23, 47, 96), 79), seedling(ivec3(120, 210, 330), 119), hills(vAt, 3, 70, 2) + 0.5, 1.0); }`
/** Red: heights, from far coastlines to small bays. Green: the same with other luck, for rivers. Blue and alpha: veils and threads of ice cloud. */
const FORMS = SWIRL + `
uniform sampler2D uSeeds; in vec2 vAt; out vec4 ink;
void main() {
  // Ice falls out of small heads, and the wind draws it into threads to one side.
  vec2 at = vAt, sum = vec2(0.0), all = vec2(0.0);
  for (int i = 0; i < 72; i++) {
    vec3 here = textureLod(uSeeds, at, 0.0).rgb;
    vec2 w = exp(-float(i) * vec2(0.075, 0.032)); float turn = (here.b - 0.5) * 1.9;
    sum += w * here.rg; all += w;
    at += vec2(cos(turn), sin(turn)) * 0.0020;
  }
  sum /= all;
  ink = vec4(hills(vAt, 3, 1, 9) + 0.5, hills(vAt, 4, 21, 8) + 0.5, clamp(sum.x * 1.5, 0.0, 1.0), clamp((sum.y - 0.12) * 3.2, 0.0, 1.0));
}`

export const GROUND = `
uniform sampler2D uLand, uForms; uniform vec3 uPlace;
// The light volume is coarse, and a field in the sun shows its corners: five looks beside each other make them round.
float shadowOn(vec3 at) {
  float wide = 0.62 / (uField.x * float(textureSize(uLit, 0).x));
  return (shadeAt(at) * 1.4 + shadeAt(at + vec3(wide, 0.0, wide * 0.35)) + shadeAt(at + vec3(-wide, 0.0, -wide * 0.35)) + shadeAt(at + vec3(-wide * 0.35, 0.0, wide)) + shadeAt(at + vec3(wide * 0.35, 0.0, -wide))) / 5.4;
}
vec3 groundAt(vec3 at, vec3 ray, float far) {
  vec3 up = upAt(at), sun = sunAt(at), sky = skyAt(at, up);
  float slant = max(-dot(ray, up), 0.02), px = far * uPlace.z / sqrt(slant), shade = shadowOn(at), over = max(dot(up, uKey), 0.0);
  vec2 spot = at.xz + uPlace.xy;
  float fine = log2(px / 90.0), wide = log2(px / 460.0), field = log2(px / 9.0);
  vec4 shapes = textureLod(uForms, spot / 471e3, max(0.0, wide)), small = textureLod(uForms, spot.yx / 92e3 + 0.37, max(0.0, fine));
  float height = (shapes.r - 0.5) + (small.r - 0.5) * 0.16 + 0.03;
  // Water, then sand, then land.
  float land = smoothstep(-0.0006, 0.0006 + px * 2e-6, height), beach = (1.0 - smoothstep(0.001, 0.004, height)) * land;
  float river = abs(small.g - 0.5 + (shapes.g - 0.5) * 0.3), stream = (1.0 - smoothstep(0.0014, 0.0030 + px * 2e-5, river)) * smoothstep(0.0, 0.01, height);
  land *= 1.0 - stream;
  vec4 parcel = textureLod(uLand, spot / 9216.0, max(0.0, field)), other = textureLod(uLand, spot.yx / 23750.0 + 0.2, max(0.0, field - 1.3));
  float dry = clamp(parcel.r * 0.7 + (shapes.g - 0.4) * 1.2 + (other.g - 0.5) * 0.3, 0.0, 1.0);
  vec3 grass = mix(vec3(0.060, 0.092, 0.030), vec3(0.108, 0.140, 0.052), parcel.g), corn = mix(vec3(0.205, 0.175, 0.090), vec3(0.135, 0.100, 0.064), parcel.g);
  vec3 colour = mix(grass, corn, smoothstep(0.45, 0.85, dry));
  colour = mix(colour, vec3(0.028, 0.045, 0.020), max(parcel.b * 0.55, max(parcel.a, other.a * 0.8)));
  // Crowns of trees and furrows, for whoever comes this low.
  vec4 near = textureLod(uForms, spot / 1900.0, max(0.0, log2(px / 1.86))), closer = textureLod(uForms, spot.yx / 437.0, max(0.0, log2(px / 0.43)));
  float trees = max(parcel.a, other.a * 0.8), rough2 = (near.r - 0.5) * 1.6 + (closer.g - 0.5) * 1.3;
  colour *= 1.0 + rough2 * mix(0.35, 1.3, trees);
  colour = mix(colour, vec3(0.26, 0.225, 0.16) * (1.0 + rough2 * 0.3), beach);
  vec3 light = colour / PI * (sun * over * shade + sky);
  if (land < 0.999) {
    vec3 half3 = normalize(uKey - ray), back = reflect(ray, up);
    back = normalize(back + up * max(0.12, 0.0));
    float n = max(dot(half3, up), 1e-3), facing = max(-dot(ray, up), 0.03), mirror = 0.02 + 0.98 * pow(1.0 - max(dot(-ray, half3), 0.0), 5.0), rough = 0.028 + min(px * 1e-5, 0.02);
    float slope = (1.0 / (n * n) - 1.0) / rough, spread = exp(-slope) / (PI * rough * n * n * n * n);
    float glance = 0.02 + 0.98 * pow(1.0 - facing, 5.0) / (1.0 + 8.0 * rough * 6.0);
    vec3 deep = mix(vec3(0.004, 0.012, 0.019), vec3(0.016, 0.040, 0.038), smoothstep(-0.02, 0.0, height));
    vec3 water = deep / PI * (sun * over * shade + sky) + domeTo(back) * glance + sun * shade * mirror * spread / (4.0 * max(facing, 0.05)) * smoothstep(0.0, 0.02, over);
    light = mix(water, light, land);
  }
  return light;
}
`
export function ground({ texture, program, into, cover, mips, drop }) {
  const how = { kind: 'rgba8', width: 1024, height: 1024, wrap: 'repeat', mips: true }, uLand = texture(how), uForms = texture(how), uSeeds = texture({ ...how, mips: false })
  const tasks = [[uSeeds, SEEDS, 'seeds'], [uLand, LAND, 'land'], [uForms, FORMS, 'forms']].map(([picture, text, name]) => { const make = program(name, text); return () => { into(picture); make.use({ uSeeds }); cover() } })
  tasks.push(() => { mips(uLand); mips(uForms); drop(uSeeds) })
  return { tasks, pictures: { uLand, uForms } }
}
