// Thin clouds: sheets of ice high up (cirrus in hooks and in threads, a veil with a halo) and the grey glass of an altostratus.
// Their pattern is drawn once, as a picture that repeats: crystals that fall out of small tufts and stay behind in slower air.
// Red: hooks, green: long threads, blue: the uneven thickness of a veil, alpha: where there is any.
import { flat, into, program, texture, whole, WHOLE } from '../gl.js'
import { OPEN_END } from '../air.js'
import { lot, mix } from '../math.js'

const NOISE = `
    float hash(ivec2 p) { uvec2 q = uvec2(p) * uvec2(1597334673u, 3812015801u); uint n = (q.x ^ q.y) * 1597334673u; n ^= n >> 15; n *= 2246822519u; n ^= n >> 13; return float(n >> 8) / 16777216.0; }
    float value(vec2 p, ivec2 n) {
      p *= vec2(n); vec2 i = floor(p), f = p - i; f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); ivec2 a = ivec2(i);
      #define AT(x, y) hash(((a + ivec2(x, y)) % n + n) % n + n * 31)
      return mix(mix(AT(0, 0), AT(1, 0), f.x), mix(AT(0, 1), AT(1, 1), f.x), f.y);
    }
    float hills(vec2 p, ivec2 n, int many, float keep) { float s = 0.0, w = 1.0, all = 0.0; for (int i = 0; i < many; i++) { s += w * value(p, n); all += w; w *= keep; n *= 2; p += 0.37; } return s / all; }`

export function makeIce(gl, size = 1024) {
  const picture = texture(gl, { width: size, format: 'rgba8', levels: true, repeat: true, sharp: 8 }), seeds = texture(gl, { width: size, format: 'rgba8', repeat: true })
  // What is to be drawn out. Red: fine tufts, green: broad patches, blue: which way the wind up there lies, alpha: where many of them stand together.
  const sow = program(gl, WHOLE, `
    in vec2 uv; layout(location = 0) out vec4 ink; ${NOISE}
    void main() {
      ink = vec4(0.45 * value(uv, ivec2(150, 170)) + 0.35 * value(uv + 0.4, ivec2(310, 340)) + 0.2 * value(uv + 0.2, ivec2(70, 80)), hills(uv + 0.31, ivec2(9, 11), 3, 0.55),
        0.73 * hills(uv + 0.13, ivec2(3, 4), 3, 0.55) + 0.27 * hills(uv + 0.57, ivec2(9, 8), 2, 0.5), hills(uv + vec2(0.7, 0.2), ivec2(4, 5), 4, 0.5));
    }`, 'seeds of ice')
  // Crystals fall into slower air and stay behind: every place shows what came down along its thread. The threads follow the
  // wind, which turns and swings, so no two bundles of them stay side by side for long.
  const pass = program(gl, WHOLE, `
    in vec2 uv; uniform sampler2D seeds; layout(location = 0) out vec4 ink; ${OPEN_END} ${NOISE}
    vec4 drawn(float stride, float bend, bool tail) { // tufts and patches, drawn out, against how much they differ
      vec2 sum = vec2(0.0), p = uv; float all = 0.0;
      for (int i = 0; i < 64 + more_; i++) {
        float s = (float(i) + 0.5) / 64.0, w = tail ? exp(-2.6 * s) * min(1.0, s / 0.06) : exp(-2.0 * (2.0 * s - 1.0) * (2.0 * s - 1.0)); vec4 seed = textureLod(seeds, p, 0.0);
        sum += w * seed.rg; all += w; float a = bend * 3.3 * (seed.b - 0.5); p -= stride * vec2(cos(a), sin(a));
      }
      return vec4(sum / all - vec2(0.499, 0.529), 0.0, 0.0) / (tail ? vec4(0.0413, 0.118, 1.0, 1.0) : vec4(0.0304, 0.105, 1.0, 1.0));
    }
    void main() {
      vec2 bend = vec2(hills(uv + 0.13, ivec2(3), 4, 0.5), hills(uv + 0.71, ivec2(3), 4, 0.5)) - 0.5, at = uv + bend * 0.05; float group = textureLod(seeds, uv, 0.0).a;
      vec4 short_ = drawn(0.0019, 1.0, true), long_ = drawn(0.0030, 0.72, false);
      float hooks = smoothstep(-0.3, 2.4, short_.y) * (0.22 + 0.78 * pow(clamp(short_.x * 0.30 + 0.34, 0.0, 1.5), 1.4)) * (0.15 + 0.85 * smoothstep(0.40, 0.66, group));
      float threads = 0.75 * smoothstep(-0.7, 2.2, long_.y + 2.5 * (group - 0.5)) * (0.25 + 0.75 * pow(clamp(long_.x * 0.28 + 0.32, 0.0, 1.4), 1.4));
      float where = hills(uv + bend * 0.14 + 0.31, ivec2(4, 5), 5, 0.52);
      vec2 q = at + bend * 0.02; float waves = 0.5 + 0.5 * sin(6.2831853 * (q.x * 34.0 + 3.0 * sin(6.2831853 * q.y * 2.0) + 7.0 * bend.y));
      float veil = 0.6 * hills(at + 0.5, ivec2(5, 9), 5, 0.55) + 0.32 * clamp(0.5 + 0.14 * long_.x, 0.0, 1.0) + 0.08 * waves * smoothstep(0.5, 0.75, value(uv + bend * 0.1, ivec2(9)));
      ink = vec4(hooks, threads, veil, where);
    }`, 'ice')
  return { picture, make() {
    flat(gl); into(gl, seeds); sow.use(); whole(gl); sow.forget()
    into(gl, picture); pass.use().set({ seeds }); whole(gl); picture.mips(); pass.forget(); seeds.drop()
  } }
}

export const SHEETS = 3
/**
 * Kinds of sheet. high: metres, thick: how much light it takes on the way through (optical depth), even: how much of that is
 * everywhere, ice: 1 for crystals, 0 for drops, hooks, threads, waves: what it is made of, cover: how much of the sky it is in.
 */
export const KINDS_OF_ICE = {
  hooks: { high: 9400, thick: 0.9, even: 0, ice: 1, hooks: 1, threads: 0.16, waves: 0, cover: 0.55 },
  threads: { high: 8800, thick: 0.75, even: 0.02, ice: 1, hooks: 0.12, threads: 1, waves: 0, cover: 0.7 },
  veil: { high: 8200, thick: 0.42, even: 0.8, ice: 1, hooks: 0, threads: 0.35, waves: 0.4, cover: 1 },
  glass: { high: 3600, thick: 4.4, even: 0.75, ice: 0, hooks: 0, threads: 0.3, waves: 0.8, cover: 1 },
}
const PATTERN = 46000

/** The sheets of a weather as the shaders want them, from the lowest to the highest. `wayOf` says how far the air of one has come. */
export function layIce(sheets, wayOf, moved) {
  const how = new Float32Array(4 * SHEETS), made = new Float32Array(4 * SHEETS), at = new Float32Array(4 * SHEETS), go = new Float32Array(4 * SHEETS), all = [...sheets].sort((a, b) => a.high - b.high).slice(0, SHEETS)
  all.forEach((sheet, n) => {
    // Every day its threads lie another way, and another piece of the pattern is overhead.
    const luck = k => lot(k + 7 * n, (sheet.seed ?? 11) * 53 + 5), [x, z] = wayOf(sheet), turn = sheet.turn ?? luck(1) * Math.PI, c = Math.cos(turn), s = Math.sin(turn), wrap = v => v - Math.floor(v / 100) * 100   // a hundred patterns are also a whole number of the finer and coarser ones
    how.set([sheet.high, sheet.thick * (sheet.share ?? 1), sheet.even, sheet.ice], 4 * n); made.set([sheet.hooks, sheet.threads, sheet.waves, sheet.cover * (sheet.cover < 1 ? mix(0.75, 1.15, luck(2)) : 1)], 4 * n)
    at.set([wrap(100 * luck(3) - (x * c + z * s) / PATTERN), wrap(100 * luck(4) - (z * c - x * s) / PATTERN), c, s], 4 * n); go.set([...moved(sheet), 0], 4 * n)
  })
  return { sheets: all.length, sheetHow: how, sheetMade: made, sheetAt: at, sheetMoved: go }
}

/**
 * `sheetTo(n, …)`: the light of a sheet in a direction, with the air before it, and how much it hides. What it does to the
 * light is what thin clouds do: some goes straight through, the rest is thrown forward, the farther aside the more often it
 * was thrown. So the sun grows a glow, then becomes a blurred disc, and then is gone. Ice throws a ring round it at 22 degrees.
 */
export const ICE = `
uniform sampler2D ice; uniform int sheets; uniform float keyIsMoon;
uniform vec4 sheetHow[${SHEETS}];   // height, thickness, how much of it is even, whether it is ice
uniform vec4 sheetMade[${SHEETS}];  // shares of hooks, threads and waves, and how much of the sky it is in
uniform vec4 sheetAt[${SHEETS}];    // where the wind has carried it, in shares of the pattern, and which way its threads lie
float hazy(float g, float c) { float g2 = g * g; return (1.0 - g2) / (12.566371 * pow(max(1.0 + g2 - 2.0 * g * c, 1e-5), 1.5)); }
vec3 ringOf(float angle) { // the halo, red inside
  vec3 off = vec3(angle) - vec3(21.75, 22.05, 22.45); vec3 rim = smoothstep(vec3(-0.35), vec3(0.25), off);
  return rim * exp(-max(off, 0.0) * vec3(0.55)) * vec3(0.95, 0.9, 0.85) + 0.12 * rim * exp(-max(off, 0.0) * 0.12);
}
float thickOf(int n, vec2 at, float size) {
  vec2 p = mat2(sheetAt[n].z, -sheetAt[n].w, sheetAt[n].w, sheetAt[n].z) * at / ${PATTERN}.0 + sheetAt[n].xy; float level = log2(max(size, 1.0) / ${(PATTERN / 1024).toFixed(1)});
  vec4 a = textureLod(ice, p, max(level, 0.0)), far = textureLod(ice, p * 0.23 + 0.37, max(level - 2.1, 0.0)), b = textureLod(ice, mat2(2.51, 1.33, -1.33, 2.51) * p + 0.21, max(level + 1.5, 0.0)); // threads of threads, which lie a little across
  float where = smoothstep(0.78 - 0.55 * sheetMade[n].w, 1.02 - 0.55 * sheetMade[n].w, 0.62 * a.a + 0.55 * far.a), fine = 0.70 + 1.1 * b.g + 0.6 * b.r;
  float shape = sheetMade[n].x * a.r * (0.10 + 0.90 * where) * mix(1.0, fine, 0.55) * 1.6 + sheetMade[n].y * a.g * where * fine * 1.7 + sheetMade[n].z * smoothstep(0.2, 0.8, a.b + 0.25 * (b.b - 0.5)) * where;
  return sheetHow[n].y * mix(shape, 1.0, sheetHow[n].z * (0.45 + 0.75 * a.b));
}
vec4 sheetTo(int n, vec3 ray, float mu, float cosine, float pixel, float shade, out float far) {
  float h = eyeUp.w * 1e-3, high = sheetHow[n].x * 1e-3; bool above = h > high; far = 0.0;
  if (!above && mu < edgeOf(h)) return vec4(0.0);
  float t = meets(h, mu, high, !above); if (t <= 0.0) return vec4(0.0); far = t * 1e3;
  vec3 at = eye + ray * far, up = upAt(at); float slant = dot(ray, up), slope = max(abs(slant), 0.07), sunUp = dot(keyTo, up);
  // Nobody flies through it like through paper: seen from its own height it would be a stack of level lines, so it is not there for who comes near.
  float thick = thickOf(n, at.xz, far * pixel / pow(slope, above ? 1.1 : 0.8)) / slope * smoothstep(300.0, 3300.0, abs(eyeUp.w - sheetHow[n].x)) * (1.0 - smoothstep(3e5, 8e5, far)); if (thick < 0.002) return vec4(0.0);
  float straight = exp(-thick), over = 1.0 / (1.0 + 0.11 * thick), often = thick / max(1e-3, 1.0 - straight), water = 1.0 - sheetHow[n].w; // straight: what goes through as if nothing were there, over: all that comes out below
  vec3 sun = keyAt(at) * (1.0 - 0.5 * keyIsMoon), glow, left, air = airTo(at, left); // by moonlight no more than a breath before the stars
  if (slant * sunUp > 0.0) {
    // Crystals throw much of the light hardly aside at all, the rest widely; drops do something between.
    float angle = acos(clamp(cosine, -1.0, 1.0)) * 57.29578, flank = slant - sunUp, once = straight * thick / max(over - straight, 1e-3) * sheetHow[n].w;
    vec3 lobes = mix(vec3(0.96, 0.80, 0.40), vec3(0.95, 0.88, 0.70), water), much = mix(vec3(0.22, 0.38, 0.40), vec3(0.30, 0.45, 0.25), water);
    float wide = much.x * hazy(pow(lobes.x, often), cosine) + much.y * hazy(pow(lobes.y, often), cosine) + much.z * hazy(pow(lobes.z, often), cosine);
    // Plates of ice that float level make a brighter patch on either side of the sun.
    glow = sun * (over - straight) * (vec3(wide) + once * 0.16 * ringOf(angle) * (1.0 + 2.4 * exp(-flank * flank * 1400.0)) + 0.02 * (1.0 - exp(-0.4 * thick)));
  } else glow = sun * ((1.0 - over) * abs(sunUp) * 0.318 + (1.0 - straight) * over * hazy(0.1, cosine) * 0.4);
  glow += (skyAt(at, up) + skyAt(at, -up)) * 0.159 * (1.0 - straight) * mix(1.0, over, 0.6);
  return vec4(glow * left + shaded(air, left, shade) * (1.0 - straight), 1.0 - straight);
}
`
