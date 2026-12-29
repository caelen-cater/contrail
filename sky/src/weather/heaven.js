// What is behind all weather: the sun, the moon with its face and its phase, and the stars.
export const HEAVEN = `
uniform vec3 moonSun; uniform float starTurn; // which way the moon is lit, as seen from here, and how far the stars have turned
uint stir(uvec3 v) { uint h = v.x * 0x9E3779B1u ^ v.y * 0x85EBCA77u ^ v.z * 0xC2B2AE3Du; h ^= h >> 16u; h *= 0x85EBCA6Bu; h ^= h >> 13u; h *= 0xC2B2AE35u; return h ^ (h >> 16u); }
vec3 toss(ivec3 at) { uint h = stir(uvec3(at + 64)); return vec3(h & 1023u, (h >> 10u) & 1023u, (h >> 20u) & 1023u) / 1023.0; }
float soft2(vec2 p, int seed) { ivec2 i = ivec2(floor(p)); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(toss(ivec3(i, seed)).x, toss(ivec3(i + ivec2(1, 0), seed)).x, f.x), mix(toss(ivec3(i + ivec2(0, 1), seed)).x, toss(ivec3(i + 1, seed)).x, f.x), f.y); }
// Stars keep their places in cells of a cube around us, and their size on the display: a point, however large the picture.
vec3 starsTo(vec3 ray, float pixel) {
  float c = cos(starTurn), s = sin(starTurn); ray = vec3(ray.x, ray.y * 0.62 + ray.z * 0.785, ray.z * 0.62 - ray.y * 0.785); ray.xz = mat2(c, s, -s, c) * ray.xz;
  vec3 a = abs(ray); int side = a.x > a.y && a.x > a.z ? 0 : a.y > a.z ? 1 : 2; vec3 r = side == 0 ? ray.yzx : side == 1 ? ray.zxy : ray, sum = vec3(0.0);
  for (int layer = 0; layer < 2; layer++) {
    float cells = layer == 0 ? 22.0 : 90.0; vec2 at = (r.xy / abs(r.z) * 0.5 + 0.5) * cells, cell = floor(at); ivec3 id = ivec3(cell, side + (r.z > 0.0 ? 3 : 0) + layer * 9);
    vec3 luck = toss(id), more = toss(id + 77); vec2 spot = cell + 0.15 + 0.7 * luck.xy; vec3 to = normalize(vec3(spot / cells * 2.0 - 1.0, sign(r.z)));
    float off = length(cross(to, normalize(r))) / pixel, power = layer == 0 ? 0.05 + 2.4 * pow(luck.z, 9.0) : 0.16 * pow(luck.z, 5.0);
    sum += mix(vec3(1.0, 0.82, 0.62), vec3(0.72, 0.84, 1.0), more.x) * power * step(0.35, more.y) * exp(-off * off * 1.1);
  }
  return sum;
}
/** The sun, the moon and the stars in a direction from the eye. \`pixel\` is how wide one is, in radians. */
vec3 heavenTo(vec3 ray, float pixel) {
  vec3 far = through(eyeUp.w * 1e-3, dot(ray, eyeUp.xyz)), sum = vec3(0.0);
  float sun = length(ray - sunTo); sum += (1.0 - smoothstep(0.00465 - pixel, 0.00465 + pixel, sun)) * far * sunLight * exposure * 40.0;
  if (night > 0.0) sum += starsTo(ray, pixel) * far * 0.9 * min(exposure / 60.0, 1.6) * night * smoothstep(0.006, 0.02, length(ray - moonTo));
  // The moon is drawn twice as wide as it is, because that is how large it seems.
  const float SIZE = 0.0095; float moon = length(ray - moonTo);
  if (moonLight.g > 0.0 && moon < SIZE * 1.3) {
    vec3 side = normalize(cross(vec3(0.0, 1.0, 0.0), moonTo)), up = cross(moonTo, side); vec2 at = vec2(dot(ray, side), dot(ray, up)) / SIZE; float r = length(at), z = sqrt(max(0.0, 1.0 - r * r));
    float rim = 1.0 - smoothstep(1.0 - 1.5 * pixel / SIZE, 1.0 + 0.5 * pixel / SIZE, r), lit = smoothstep(-0.03, 0.32, dot(vec3(at, -z), moonSun));
    float seas = smoothstep(0.42, 0.66, soft2(at * 2.1 + 7.0, 3) * 0.65 + soft2(at * 5.3, 4) * 0.35), craters = soft2(at * 17.0, 5);
    sum += far * mix(vec3(0.55), vec3(1.0, 0.96, 0.88), lit) * (0.012 + lit) * mix(1.0, 0.5, seas) * (0.8 + 0.4 * craters) * rim * min(exposure * 0.03, 2.2);
  }
  return sum;
}
`
