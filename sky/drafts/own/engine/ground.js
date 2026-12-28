export const GROUND = `
vec3 groundAt(vec3 at, vec3 ray, float far) {
  vec3 up = upAt(at);
  float land = 0.5 + 0.25 * sin(at.x * 2.1e-4) * sin(at.z * 1.7e-4 + 1.0) + 0.25 * sin(at.x * 0.9e-3 + at.z * 0.4e-3);
  vec3 colour = mix(vec3(0.05, 0.075, 0.03), vec3(0.14, 0.13, 0.06), land);
  return colour / PI * (sunAt(at) * max(dot(up, uKey), 0.0) * shadeAt(at) + skyAt(at, up) * 0.7);
}
`
