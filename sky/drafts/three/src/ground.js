// A stand-in for the world below: coast, fields and woods, just enough to give the air something to lie over.
export const groundShader = `
float hash21(vec2 p) { uvec2 q = uvec2(ivec2(p)) * uvec2(1597334673u, 3812015801u); uint n = (q.x ^ q.y) * 1597334673u; return float(n >> 8) / 16777216.0; }
vec2 hash22(vec2 p) { uvec2 q = uvec2(ivec2(p)) * uvec2(1597334673u, 3812015801u); uint n = q.x ^ q.y; q = n * uvec2(1597334673u, 3812015801u); return vec2(q >> 8u) / 16777216.0; }
float value2(vec2 p) {
  vec2 i = floor(p), f = p - i; f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1, 0)), f.x), mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), f.x), f.y);
}
float hills(vec2 p, float finest) {
  float sum = 0.0, weight = 0.5; mat2 turn = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 9; i++) { float show = clamp(finest, 0.0, 1.0); if (show <= 0.0) break; sum += weight * (mix(0.5, value2(p), show)); p = turn * p; weight *= 0.5; finest -= 1.0; }
  return sum;
}
// The colour of the ground at a place, where 'wide' is the width of a pixel there in metres.
vec4 groundAt(vec2 at, float wide) {
  float land = hills(at / 90000.0 + vec2(3.13, 7.7), log2(90000.0 / wide)) - 0.485 - at.x / 900000.0;
  float shore = clamp(land * 90000.0 / max(wide * 0.7, 250.0) * 0.1, -1.0, 1.0) * 0.5 + 0.5;
  vec2 cell = at / 420.0, i = floor(cell), best = vec2(9.0), who = vec2(0.0);
  float fields = clamp(1.5 - wide / 420.0, 0.0, 1.0);
  vec3 field = vec3(0.062, 0.078, 0.032);
  if (fields > 0.0) {
    mat2 lay = mat2(0.94, 0.34, -0.34, 0.94);
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 g = i + vec2(x, y), d = lay * (cell - g - 0.15 - 0.7 * hash22(g));
      float far = max(abs(d.x) * 1.25, abs(d.y));
      if (far < best.x) { best = vec2(far, best.x); who = g; } else if (far < best.y) best.y = far;
    }
    vec2 h = hash22(who + 17.0);
    vec3 crop = h.x < 0.35 ? vec3(0.05, 0.085, 0.026) : h.x < 0.62 ? vec3(0.085, 0.1, 0.04) : h.x < 0.85 ? vec3(0.15, 0.125, 0.06) : vec3(0.1, 0.075, 0.05);
    crop *= 0.8 + 0.4 * h.y;
    float hedge = smoothstep(0.0, 0.06 + wide / 420.0, best.y - best.x);
    crop = mix(vec3(0.02, 0.034, 0.014), crop, 0.35 + 0.65 * hedge);
    field = mix(field, crop, fields);
  }
  float wood = smoothstep(0.5, 0.54, hills(at / 7000.0 + 41.0, log2(7000.0 / wide)));
  vec3 colour = mix(field, vec3(0.018, 0.032, 0.013), wood * 0.85);
  colour *= 0.75 + 0.5 * hills(at / 900.0, log2(900.0 / wide));
  vec3 sand = vec3(0.23, 0.2, 0.14);
  colour = mix(colour, sand, smoothstep(0.75, 0.55, shore) * smoothstep(400.0, 60.0, wide) * 0.8);
  return vec4(colour, 1.0 - shore);
}
`
