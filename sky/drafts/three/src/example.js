import { Pass } from './card.js'

// How something else is drawn into the sky, here a white ball at a place, `round` metres wide: ?ball=0,1500,-5000,200 shows it.
// It gets the sun, the light of the sky, the shade of clouds and the air in front from the sky, and hides behind clouds.
export const makeBall = (sky, [x, y, z, round]) => new Pass('Ball', `
${sky.parts.shader}
uniform mat4 fromClip, fromView; uniform vec3 middle; uniform float round;
layout(location = 0) out vec4 light;
void main() {
  vec4 view = fromClip * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  vec3 ray = normalize((fromView * vec4(view.xyz / view.w, 0.0)).xyz), from = vec3(stand.x, eye.y, stand.z) - middle;
  float b = dot(from, ray), d = b * b - dot(from, from) + round * round;
  if (d < 0.0 || b > 0.0) discard;
  vec3 normal = (from + ray * (-b - sqrt(d))) / round, at = middle + normal * round;
  vec3 lit = 0.8 * (sunAt(at) * max(0.0, dot(normal, sunTowards)) * shadeAt3(at) + skyAt(at, normal)) / PI;
  vec4 air = airTo(at);
  light = vec4(lit * air.a + air.rgb, 1.0) * (1.0 - cloudsBefore(uv, at));
}`, { ...sky.parts.given, middle: [x, y, z], round }, sky.parts.defines)
