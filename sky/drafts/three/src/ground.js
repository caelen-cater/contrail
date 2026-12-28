// A stand-in for the world below: a coast, fields, woods and the sea, just enough to give the air something to lie over.
export const groundShader = `
float hash21(vec2 p) { uvec2 q = uvec2(ivec2(p)) * uvec2(1597334673u, 3812015801u); uint n = (q.x ^ q.y) * 1597334673u; return float(n >> 8) / 16777216.0; }
vec2 hash22(vec2 p) { uvec2 q = uvec2(ivec2(p)) * uvec2(1597334673u, 3812015801u); uint n = q.x ^ q.y; q = n * uvec2(1597334673u, 3812015801u); return vec2(q >> 8u) / 16777216.0; }
float value2(vec2 p) {
  vec2 i = floor(p), f = p - i; f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1, 0)), f.x), mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), f.x), f.y);
}
// Hills of noise, as many as are larger than a pixel: 'finest' is how often the first may be halved.
float hills(vec2 p, float finest) {
  float sum = 0.0, weight = 0.5; mat2 turn = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 9; i++) { float show = clamp(finest, 0.0, 1.0); sum += weight * (show > 0.0 ? mix(0.5, value2(p), show) : 0.5); p = turn * p; weight *= 0.52; finest -= 1.0; }
  return sum;
}
// The colour of the ground at a place, where 'wide' is the width of a pixel there in metres; w: 1 where there is sea.
vec4 groundAt(vec2 at, float wide) {
  float land = (hills(at / 46000.0 + vec2(3.1, 7.7), log2(46000.0 / wide)) - 0.5) * 34000.0 + at.x * 0.5 - at.y * 0.16 + 3000.0;
  float shore = clamp(land / max(wide * 1.4, 30.0) + 0.5, 0.0, 1.0);
  vec3 sea = mix(vec3(0.004, 0.017, 0.028), vec3(0.018, 0.06, 0.062), exp(min(land, 0.0) / 1300.0));
  if (shore <= 0.0) return vec4(sea, 1.0);
  float lay = hills(at / 5200.0 + 11.0, log2(5200.0 / wide));
  vec2 bent = at + (vec2(lay, hills(at / 5200.0 + 57.0, log2(5200.0 / wide))) - 0.5) * 1500.0;
  vec3 colour = vec3(0.066, 0.078, 0.034);
  float fields = smoothstep(260.0, 90.0, wide);
  if (fields > 0.0) {
    vec2 cell = bent / vec2(430.0, 300.0), i = floor(cell); float first = 9.0, second = 9.0; vec2 who = i;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 g = i + vec2(x, y), d = abs(cell - g - 0.12 - 0.76 * hash22(g)); float far = max(d.x, d.y);
      if (far < first) { second = first; first = far; who = g; } else if (far < second) second = far;
    }
    vec2 h = hash22(who + 17.0);
    vec3 crop = h.x < 0.38 ? vec3(0.045, 0.078, 0.022) : h.x < 0.66 ? vec3(0.075, 0.092, 0.034) : h.x < 0.86 ? vec3(0.145, 0.118, 0.052) : vec3(0.092, 0.068, 0.044);
    crop *= 0.78 + 0.44 * h.y;
    crop = mix(vec3(0.02, 0.033, 0.013), crop, smoothstep(0.0, 0.05 + 1.4 * wide / 300.0, second - first + 0.25 * wide / 300.0));
    colour = mix(colour, crop, fields);
  }
  float wood = smoothstep(0.52, 0.55, hills(at / 6100.0 + 41.0, log2(6100.0 / wide)));
  colour = mix(colour, vec3(0.016, 0.029, 0.012), wood * 0.9);
  colour *= 0.7 + 0.6 * lay;
  colour = mix(vec3(0.3, 0.26, 0.18), colour, smoothstep(30.0, 190.0 + wide, land));
  return vec4(mix(sea, colour, shore), 1.0 - shore);
}
`
