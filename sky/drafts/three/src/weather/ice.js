// Thin clouds high up: sheets of ice (cirrus in hooks and threads, a veil with a halo) and the grey veil of an altostratus.
// The pattern is drawn once as a picture that repeats: threads of falling crystals, combed and bent by the wind.
// r: hooks, tufts from which crystals fall and trail behind, g: long fibres, b: the waves of a veil, a: where there is any.
import { makeTarget, Pass } from '../card.js'

export function makeIce(gl, size = 1024) {
  const target = makeTarget(gl, { width: size, height: size, format: 'rgba8', mips: true, wrap: 'repeat', keen: true })
  const pass = new Pass('Ice', `
    layout(location = 0) out vec4 ice;
    float hash(ivec2 p) { uvec2 q = uvec2(p) * uvec2(1597334673u, 3812015801u); uint n = (q.x ^ q.y) * 1597334673u; n ^= n >> 15; n *= 2246822519u; n ^= n >> 13; return float(n >> 8) / 16777216.0; }
    float value(vec2 p, ivec2 n) {
      p *= vec2(n); vec2 i = floor(p), f = p - i; f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); ivec2 a = ivec2(i);
      #define AT(x, y) hash(((a + ivec2(x, y)) % n + n) % n + n * 31)
      return mix(mix(AT(0, 0), AT(1, 0), f.x), mix(AT(0, 1), AT(1, 1), f.x), f.y);
    }
    float hills(vec2 p, ivec2 n, int many, float keep) { float s = 0.0, w = 1.0, all = 0.0; for (int i = 0; i < many; i++) { s += w * value(p, n); all += w; w *= keep; n *= 2; p += 0.37; } return s / all; }
    // Where crystals are made: small tufts in rows, each of finer ones.
    float tuft(vec2 p) {
      float rows = hills(p + 0.11, ivec2(5, 6), 3, 0.5), one = value(p, ivec2(31, 58)), two = value(p + 0.17, ivec2(70, 170)), fine = value(p + 0.3, ivec2(150, 420));
      return smoothstep(0.5, 0.66, rows) * smoothstep(0.62, 0.9, one) * (0.2 + 0.8 * two) * (0.3 + 1.1 * fine * fine);
    }
    void main() {
      vec2 bend = vec2(hills(uv + 0.13, ivec2(3), 4, 0.5), hills(uv + 0.71, ivec2(3), 4, 0.5)) - 0.5;
      vec2 at = uv + bend * vec2(0.05, 0.05);
      // They fall into slower air and stay behind, at first straight down, then drawn out more and more.
      float hooks = 0.0;
      for (int i = 0; i < 96; i++) {
        float s = (float(i) + 0.5) / 96.0, back = 0.26 * s * (0.10 + 0.90 * s), aside = 0.045 * s * exp(-2.5 * s) + 0.012 * s + 0.008 * sin(s * 4.0 + bend.x * 16.0) * s;
        hooks += tuft(at + vec2(-back, aside)) * pow(1.0 - s, 1.5) * (0.25 + 1.3 * s) * (i < 8 ? 1.5 : 1.0);
      }
      hooks = 1.0 - exp(-hooks * 0.42);
      float threads = 0.0, w = 0.5; ivec2 n = ivec2(3, 30); vec2 p = at + bend * vec2(0.03, 0.05);
      for (int i = 0; i < 4; i++) { threads += w * hills(p, n, 3, 0.55); n *= 2; w *= 0.62; p += bend * 0.012; }
      float where = hills(uv + bend * 0.14 + 0.31, ivec2(4, 5), 5, 0.52);
      float fibres = pow(smoothstep(0.42, 0.98, threads), 1.5);
      vec2 q = at + bend * 0.02; float waves = 0.5 + 0.5 * sin(6.2831853 * (q.x * 34.0 + 3.0 * sin(6.2831853 * q.y * 2.0) + 7.0 * bend.y));
      float veil = 0.6 * hills(at + 0.5, ivec2(5, 9), 5, 0.55) + 0.32 * threads + 0.08 * waves * smoothstep(0.5, 0.75, value(uv + bend * 0.1, ivec2(9)));
      ice = vec4(hooks, fibres, veil, where);
    }`)
  pass.draw(gl, target); target.texture.mips(); pass.dispose(gl)
  return target.texture
}

export const SHEETS = 3
/**
 * `sheetsTo(ray, light, moon…)` for the picture. A sheet has a height, a thickness and a share of each pattern. What it does to
 * the light is what thin clouds do: some of it goes through, some is thrown forward, the farther aside the more often it was
 * thrown, so the sun grows a glow, then a blurred disc, and is gone. Ice throws a ring round it at 22 degrees.
 * Asks for: earthMeets(ray, height) the distance to a height, thinAt(place, out sun, out sky) the light there.
 */
export const ICE = `
uniform sampler2D ice; uniform int sheets;
uniform vec4 sheetHow[${SHEETS}];   // height, thickness, how much of it is even, how much ice there is in it (1) or water (0)
uniform vec4 sheetOf[${SHEETS}];    // shares of hooks, fibres and waves, and how much of the sky it covers
uniform vec4 sheetAt[${SHEETS}];    // where the wind has carried it, in shares of the pattern, and the turn of the wind (cosine, sine)
const float PATTERN = 46000.0;
float hazy(float g, float c) { float g2 = g * g; return (1.0 - g2) / (12.566371 * pow(max(1.0 + g2 - 2.0 * g * c, 1e-5), 1.5)); }
vec3 ringOf(float angle) { // the halo, red inside
  vec3 off = vec3(angle) - vec3(21.75, 22.05, 22.45); vec3 rim = smoothstep(vec3(-0.35), vec3(0.25), off);
  return rim * exp(-max(off, 0.0) * vec3(0.55)) * vec3(0.95, 0.9, 0.85) + 0.12 * rim * exp(-max(off, 0.0) * 0.12);
}
float sheetThick(int n, vec2 at, float slope, float wide) {
  vec2 p = mat2(sheetAt[n].z, -sheetAt[n].w, sheetAt[n].w, sheetAt[n].z) * at / PATTERN + sheetAt[n].xy;
  vec4 a = texture(ice, p), far = texture(ice, p * 0.23 + 0.37), b = texture(ice, p * vec2(2.7, 4.3) + 0.21); // threads of threads
  float where = smoothstep(0.78 - 0.55 * sheetOf[n].w, 1.02 - 0.55 * sheetOf[n].w, 0.62 * a.a + 0.55 * far.a);
  float fine = 0.45 + 1.1 * b.g + 0.35 * b.r;
  float shape = sheetOf[n].x * a.r * (0.35 + 0.65 * where) * mix(1.0, fine, 0.55) * 1.6 + sheetOf[n].y * a.g * where * fine * 1.7 + sheetOf[n].z * smoothstep(0.2, 0.8, a.b + 0.25 * (b.b - 0.5)) * where;
  return sheetHow[n].y * mix(shape, 1.0, sheetHow[n].z * (0.45 + 0.75 * a.b));
}
// What a thin sheet of this thickness makes of the light of a body at this angle: how much goes straight through, and what is thrown towards the eye.
vec3 thrown(float thick, float water, float cosine, float flank, out float straight) {
  straight = exp(-thick);
  float often = thick / max(1e-3, 1.0 - straight), all = 1.0 / (1.0 + 0.11 * thick) - straight, g = mix(0.86, 0.90, water);
  float wide = 0.45 * hazy(pow(g, often * 0.6), cosine) + 0.35 * hazy(pow(g, often), cosine) + 0.2 * hazy(pow(g, often * 1.8), cosine);
  float angle = acos(clamp(cosine, -1.0, 1.0)) * 57.29578, once = straight * thick / max(all, 1e-3) * (1.0 - water);
  vec3 ring = ringOf(angle);
  // Plates that float level make a brighter patch on either side of the sun.
  ring *= 1.0 + 2.2 * exp(-flank * flank * 900.0);
  return all * (vec3(wide) + once * 0.075 * ring + vec3(0.02) * (1.0 - exp(-thick * 0.4)));
}
`
