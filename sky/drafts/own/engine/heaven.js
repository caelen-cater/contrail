// What is behind the heaps: the sun or the moon, the stars, and ice clouds, which are so thin and so high that sheets
// at two heights are enough for them.
export const HEAVEN = `
uniform vec4 uIce;                       // how much of it, its height, and how far it has drifted
uniform float uNight; uniform vec3 uMoonSun;
float iceAt(vec3 at, vec2 drift, float px) {
  // All of these repeat after 24,000 km of wind, so that the drift may start again from nought there.
  vec2 spot = mat2(0.96, -0.28, 0.28, 0.96) * (at.xz - drift);
  vec4 wide = textureLod(uForms, spot / 160e3 + 0.13, max(0.0, log2(px / 156.0))), veil = textureLod(uForms, spot / 48e3, max(0.0, log2(px / 47.0)));
  float threads = textureLod(uForms, spot / 32e3 + 0.41, max(0.0, log2(px / 31.0))).a;
  float here = smoothstep(0.70 - 0.5 * uIce.x, 1.05 - 0.5 * uIce.x, wide.r * 0.9 + 0.12), thick = smoothstep(0.32, 1.0, veil.b);
  return here * (thick * thick * 0.4 + (0.05 + thick) * threads * 0.9);
}
vec4 iceTo(vec3 ray) {
  float mu = dot(ray, uUp);
  if (uIce.x <= 0.0 || mu < 0.0 || uHeight * 1e3 > uIce.y) return vec4(0.0, 0.0, 0.0, 1.0);
  float thick = 0.0; vec3 middle = uEye;
  for (int i = 0; i < 2; i++) {
    float t = reach(uHeight, mu, uIce.y * 1e-3 + float(i) * 0.45, true) * 1e3;
    vec3 at = uEye + ray * t;
    thick += iceAt(at, uIce.zw * (1.0 + float(i) * 0.08) + float(i) * 900.0, t * uPlace.z / max(dot(ray, upAt(at)), 0.1)) * 0.20;
    middle = at;
  }
  float turn = dot(ray, uKey), left = exp(-thick * min(1.0 / max(dot(ray, upAt(middle)), 0.12), 6.0) * 0.8);
  float phase = 0.0795775 * (0.75 * 0.2775 / pow(1.7225 - 1.7 * turn, 1.5) + 0.75);
  vec3 light = sunAt(middle) * phase * 1.5 + skyAt(middle, vec3(0.0, 1.0, 0.0)) * 0.12 + skyAt(middle, vec3(0.0, -1.0, 0.0)) * 0.12;
  return vec4(light * (1.0 - left) * leftOf(middle), left);
}
// Stars keep their places in cells of a cube around us, and their size on the display: a point, however large the picture.
vec3 starsTo(vec3 ray) {
  vec3 a = abs(ray); int side = a.x > a.y && a.x > a.z ? 0 : a.y > a.z ? 1 : 2;
  vec3 r = side == 0 ? ray.yzx : side == 1 ? ray.zxy : ray;
  const float CELLS = 72.0;
  vec2 at = (r.xy / abs(r.z) * 0.5 + 0.5) * CELLS, cell = floor(at);
  uvec3 v = uvec3(ivec3(cell, side + (r.z > 0.0 ? 3 : 0)) + 5) * uvec3(1664525u, 22695477u, 1013904223u);
  v.x ^= v.y >> 7u; v.y += v.z * v.x; v.z ^= v.x >> 11u; v.x += v.y * v.z; v.y ^= v.x >> 9u; v.z += v.x * v.y; v ^= v >> 16u;
  vec3 luck = vec3(v & 0xffffu) / 65535.0;
  vec2 spot = cell + 0.15 + 0.7 * luck.xy;
  vec3 to = normalize(vec3((spot / CELLS * 2.0 - 1.0), sign(r.z)));
  float off = length(cross(to, normalize(r))) / uPlace.z, big = pow(luck.z, 40.0);
  vec3 tint = mix(vec3(1.0, 0.82, 0.62), vec3(0.72, 0.84, 1.0), fract(luck.x * 17.0));
  return tint * (0.03 * luck.z * luck.z + 1.3 * big) * step(0.45, fract(luck.y * 37.0)) * exp(-off * off * 1.3);
}
// The moon: a grey ball with dark seas, lit from the side of uMoonSun.
vec3 moonTo(vec3 ray, float off, vec3 far, vec3 back) {
  const float SIZE = 0.0115;           // twice its size, as it seems to be
  if (off > SIZE * 1.2) return back;
  vec3 side = normalize(cross(vec3(0.0, 1.0, 0.0), uKey)), up = cross(uKey, side);
  vec2 at = vec2(dot(ray, side), dot(ray, up)) / SIZE;
  float r = length(at), rim = 1.0 - smoothstep(1.0 - 2.2 * uPlace.z / SIZE, 1.0, r), z = sqrt(max(0.0, 1.0 - r * r));
  vec3 normal = vec3(at, z);
  float lit = smoothstep(-0.03, 0.32, dot(normal, uMoonSun));
  float seas = smoothstep(0.42, 0.62, textureLod(uForms, at * 0.13 / (0.6 + 0.4 * z) + 0.31, 2.0).r), craters = textureLod(uForms, at * 0.6 + 0.7, 1.0).g;
  return mix(back, back + far * vec3(1.0, 0.96, 0.88) * lit * mix(1.0, 0.52, seas) * (0.75 + 0.5 * craters) * 2.6, rim);
}
vec3 heavenTo(vec3 ray, vec3 back) {
  float turn = dot(ray, uKey), off = acos(clamp(turn, -1.0, 1.0));
  vec3 far = through(uHeight, dot(ray, uUp));
  if (uNight < 0.5) back += (1.0 - smoothstep(0.00445, 0.00505, off)) * far * uKeyLight * 60.0;
  else back = moonTo(ray, off, far, back + starsTo(ray) * far * uNight * smoothstep(0.012, 0.03, off));
  vec4 ice = iceTo(ray);
  return back * ice.a + ice.rgb;
}
`
