import { airDefines, airShader, airUniforms, EARTH } from './air.js'
import { groundShader } from './ground.js'
import { Pass } from './pass.js'

// Sky, sun, ground and clouds together, in light. The clouds come as light already in front, and how much they cover.
export const makePicture = (tables, clouds) => new Pass('Picture', `
${airShader}
${groundShader}
uniform sampler2D cloudsLight; uniform mat4 fromClip, fromView; uniform vec3 eye, sunTowards; uniform vec2 size; uniform float night;
layout(location = 0) out vec4 light;
void main() {
  vec4 view = fromClip * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  vec3 ray = normalize((fromView * vec4(view.xyz / view.w, 0.0)).xyz);
  vec3 centre = vec3(0.0, ${EARTH}.0, 0.0);
  float b = dot(eye + centre, ray), c = dot(eye, eye) + 2.0 * eye.y * ${EARTH}.0, d = b * b - c;
  vec3 through; vec3 back;
  float hit = d > 0.0 && b < 0.0 ? -b - sqrt(d) : -1.0;
  vec3 from = (eye + centre) * METER_TO_LENGTH_UNIT;
  if (hit > 0.0) {
    vec3 at = eye + ray * hit, normal = normalize(at + centre);
    float pixel = hit * fwidth(uv.y) * fromClip[1][1] * 2.0 / max(0.03, -dot(ray, normal));
    vec4 ground = groundAt(at.xz, hit * 2.0 * fromClip[1][1] / size.y / max(0.05, -dot(ray, normal)));
    vec3 sky, sun = GetSunAndSkyIrradiance((at + centre) * METER_TO_LENGTH_UNIT, normal, sunTowards, sky);
    back = mix(ground.rgb * RECIPROCAL_PI * (sun + sky), vec3(0.012, 0.022, 0.03) * RECIPROCAL_PI * (sun * 0.4 + sky), ground.a);
    float shine = pow(max(0.0, dot(reflect(ray, normal), sunTowards)), 60.0);
    vec3 bounce = reflect(ray, normal), t2;
    float fresnel = 0.02 + 0.98 * pow(1.0 - max(0.0, dot(bounce, normal)), 5.0);
    back += ground.a * (min(fresnel, 0.6) * sky * RECIPROCAL_PI + shine * sun * 0.35);
    vec3 air = GetSkyRadianceToPoint(from, (at + centre) * METER_TO_LENGTH_UNIT, 0.0, sunTowards, through);
    back = back * through + air;
  } else {
    back = GetSkyRadiance(from, ray, 0.0, sunTowards, through);
    float angle = acos(clamp(dot(ray, sunTowards), -1.0, 1.0)), edge = 2.0 * fromClip[1][1] / size.y;
    back += through * GetSolarRadiance() * smoothstep(0.004675 + edge * 0.5, 0.004675 - edge * 0.5, angle);
  }
  vec4 clouds = texture(cloudsLight, uv);
  light = vec4(back * (1.0 - clouds.a) + clouds.rgb, 1.0);
}`.replaceAll('RECIPROCAL_PI', '0.3183098861837907'), {
  ...airUniforms(tables), cloudsLight: { value: null }, fromClip: { value: null }, fromView: { value: null }, eye: { value: null }, sunTowards: { value: null }, size: { value: null }, night: { value: 0 },
}, airDefines)

// The film: exposure, the curve of the tones, and a grain too fine to see, against bands.
export const makeFilm = () => new Pass('Film', `
uniform sampler2D light; uniform float exposure; uniform vec3 shift;
layout(location = 0) out vec4 colour;
// Straight in the shadows and the middle, with a long shoulder, so that a white cloud keeps its forms.
vec3 curve(vec3 x) { const float start = 0.5, most = 1.0; vec3 over = max(x - start, 0.0) / (most - start); return mix(x, start + (most - start) * over / (1.0 + over), step(start, x)); }
void main() {
  vec3 c = texture(light, uv).rgb * exposure * vec3(0.87, 1.0, 1.1);
  float bright = dot(c, vec3(0.2126, 0.7152, 0.0722)), shown = curve(vec3(bright)).x;
  vec3 kept = c * shown / max(bright, 1e-5), each = curve(c);
  c = mix(kept, each, 0.7);
  c = mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  colour = vec4(clamp(c, 0.0, 1.0) + (grain - 0.5) / 255.0, 1.0);
}`, { light: { value: null }, exposure: { value: 1 }, shift: { value: null } })
