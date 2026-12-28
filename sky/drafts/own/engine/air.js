// The air, as in Sébastien Hillaire, "A Scalable and Production Ready Sky and Atmosphere Rendering Technique" (2020),
// written anew from the paper. Four small pictures say everything about it:
//   through   how much of a light gets through to a height, for every angle of that light
//   many      the light that has been scattered more than once
//   dome      the whole sky as the camera sees it, down to the ground
//   near      what the air adds on the way to a point in front of the camera, 32 distances beside each other
// and a fifth, `around`, how much light comes from the sky and the ground out of six directions at eight heights.
// Lengths in here are kilometres, because the squares of metres would not fit into these numbers.

const EARTH = `
const float PI = 3.14159265, RG = 6371.0, RT = 6471.0;
const float ROW = 32.0;
uniform float uHaze;
void medium(float h, out vec3 thin, out float thick, out vec3 lost) {
  h = max(h, 0.0);
  thick = exp(-h / 1.2) * uHaze * 3.996e-3;
  thin = exp(-h / 8.0) * vec3(5.802e-3, 13.558e-3, 33.1e-3);
  lost = thin + thick * 1.11 + vec3(0.65e-3, 1.881e-3, 0.085e-3) * max(0.0, 1.0 - abs(h - 25.0) / 15.0);
}
// The nearest way out of a shell of radius RG + to, from the height h along a ray with the cosine mu; -1 if it never meets it.
float reach(float h, float mu, float to, bool far) {
  float b = (RG + h) * mu, c = (h - to) * (2.0 * RG + h + to), d = b * b - c;
  if (d < 0.0) return -1.0;
  float q = b > 0.0 ? -b - sqrt(d) : -b + sqrt(d), other = q == 0.0 ? 0.0 : c / q;
  float low = min(q, other), high = max(q, other);
  return far || low < 0.0 ? high : low;
}
float climb(float h, float mu, float t) { float q = t * t + 2.0 * (RG + h) * mu * t, r = RG + h; return h + q / (sqrt(r * r + q) + r); }
float edgeOf(float h) { h = max(h, 0.0); return -sqrt(h * (2.0 * RG + h)) / (RG + h); }
vec2 throughAt(float h, float mu) {
  h = clamp(h, 0.0, RT - RG);
  float H = sqrt(RT * RT - RG * RG), rho = sqrt(h * (2.0 * RG + h)), least = RT - RG - h, most = rho + H;
  float way = reach(h, max(mu, edgeOf(h)), RT - RG, true);
  return vec2((way - least) / (most - least), rho / H) * vec2(255.0 / 256.0, 63.0 / 64.0) + vec2(0.5 / 256.0, 0.5 / 64.0);
}
`
const LIGHT = `
uniform sampler2D uThrough, uMany;
vec3 through(float h, float mu) { return textureLod(uThrough, throughAt(h, mu), 0.0).rgb; }
// The light of a body with the size of the sun: it does not go out at once behind the horizon.
vec3 lightAt(float h, float mu) { return through(h, mu) * smoothstep(-0.0047, 0.0047, mu - edgeOf(h)); }
vec3 many(float h, float mu) { return textureLod(uMany, vec2(mu * 0.5 + 0.5, sqrt(clamp(h / 100.0, 0.0, 1.0))) * (31.0 / 32.0) + 0.5 / 32.0, 0.0).rgb; }
float phaseThin(float c) { return 0.0596831 * (1.0 + c * c); }
float phaseThick(float c) { const float g = 0.8; return 0.1193662 * (1.0 - g * g) * (1.0 + c * c) / ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * c, 1.5)); }
// What the air sends towards the eye between the height h and the distance far, per unit of the light.
vec3 glowTo(float h, float mu, float sun, float turn, float from, float far, int steps, inout vec3 left) {
  vec3 sum = vec3(0.0);
  float thinly = phaseThin(turn), thickly = phaseThick(turn), last = from;
  for (int i = 0; i < steps; i++) {
    float share = (float(i) + 1.0) / float(steps), next = from + (far - from) * share * share, t = mix(last, next, 0.5), width = next - last;
    last = next;
    float at = climb(h, mu, t), light = ((RG + h) * sun + t * turn) / (RG + at);
    vec3 thin, lost; float thick;
    medium(at, thin, thick, lost);
    vec3 here = lightAt(at, light) * (thin * thinly + thick * thickly) + many(at, light) * (thin + thick);
    vec3 stay = exp(-lost * width);
    sum += left * here * (1.0 - stay) / max(lost, 1e-7);
    left *= stay;
  }
  return sum;
}
`
const THROUGH = EARTH + `
in vec2 vAt; out vec4 ink;
void main() {
  vec2 at = (vAt - vec2(0.5 / 256.0, 0.5 / 64.0)) / vec2(255.0 / 256.0, 63.0 / 64.0);
  float H = sqrt(RT * RT - RG * RG), rho = H * at.y, r = sqrt(rho * rho + RG * RG), h = rho * rho / (r + RG);
  float least = RT - RG - h, d = least + at.x * (rho + H - least), mu = d == 0.0 ? 1.0 : clamp((H * H - rho * rho - d * d) / (2.0 * r * d), -1.0, 1.0);
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 48; i++) { vec3 thin, lost; float thick; medium(climb(h, mu, (float(i) + 0.5) / 48.0 * d), thin, thick, lost); sum += lost; }
  ink = vec4(exp(-sum * d / 48.0), 1.0);
}`
const MANY = EARTH + LIGHT + `
in vec2 vAt; out vec4 ink;
void main() {
  vec2 at = clamp((vAt - 0.5 / 32.0) / (31.0 / 32.0), 0.0, 1.0);
  float sun = at.x * 2.0 - 1.0, h = at.y * at.y * 100.0;
  h = max(h, 0.002);
  vec3 light = vec3(0.0), share = vec3(0.0);
  for (int i = 0; i < 64; i++) {
    float mu = (float(i >> 3) + 0.5) / 4.0 - 1.0, phi = (float(i & 7) + 0.5) * PI / 4.0, turn = mu * sun + sqrt((1.0 - mu * mu) * (1.0 - sun * sun)) * cos(phi);
    float floorAt = mu < edgeOf(h) ? reach(h, mu, 0.0, false) : -1.0, far = floorAt > 0.0 ? floorAt : reach(h, mu, RT - RG, true), last = 0.0;
    vec3 left = vec3(1.0);
    for (int k = 0; k < 20; k++) {
      float s = (float(k) + 1.0) / 20.0, next = far * s * s, t = mix(last, next, 0.5), width = next - last;
      last = next;
      float here = climb(h, mu, t), angle = ((RG + h) * sun + t * turn) / (RG + here);
      vec3 thin, lost; float thick;
      medium(here, thin, thick, lost);
      vec3 stay = exp(-lost * width), took = left * (1.0 - stay) / max(lost, 1e-7) * (thin + thick);
      light += took * lightAt(here, angle) / (4.0 * PI);
      share += took;
      left *= stay;
    }
    if (floorAt > 0.0) { float angle = ((RG + h) * sun + far * turn) / RG; light += left * lightAt(0.0, angle) * max(angle, 0.0) * 0.2 / PI; }
  }
  ink = vec4(light / 64.0 / (1.0 - share / 64.0), 1.0);
}`
// The sky is stored finest at the horizon and around the light.
const DOME = `
vec2 domeAt(float h, float mu, float across) {
  float edge = acos(edgeOf(h)), angle = acos(clamp(mu, -1.0, 1.0));
  float v = angle < edge ? 0.5 - 0.5 * sqrt(1.0 - angle / edge) : 0.5 + 0.5 * sqrt((angle - edge) / (PI - edge));
  return vec2(sqrt(0.5 - 0.5 * across), v) * vec2(191.0 / 192.0, 127.0 / 128.0) + vec2(0.5 / 192.0, 0.5 / 128.0);
}`
const DOME_MAKE = EARTH + LIGHT + `
uniform float uHeight, uSunUp; uniform vec3 uKeyLight;
in vec2 vAt; out vec4 ink;
void main() {
  vec2 at = clamp((vAt - vec2(0.5 / 192.0, 0.5 / 128.0)) / vec2(191.0 / 192.0, 127.0 / 128.0), 0.0, 1.0);
  float edge = acos(edgeOf(uHeight)), v = at.y * 2.0 - 1.0, angle = v < 0.0 ? edge * (1.0 - v * v) : edge + (PI - edge) * v * v, mu = cos(angle);
  float across = 1.0 - 2.0 * at.x * at.x, turn = mu * uSunUp + sqrt(max(0.0, (1.0 - mu * mu) * (1.0 - uSunUp * uSunUp))) * across;
  float far = v < 0.0 ? reach(uHeight, mu, RT - RG, true) : reach(uHeight, mu, 0.0, false);
  if (far < 0.0) far = sqrt(uHeight * (2.0 * RG + uHeight));
  vec3 left = vec3(1.0);
  ink = vec4(glowTo(uHeight, mu, uSunUp, turn, 0.0, far, 48, left) * uKeyLight, 1.0);
}`
const NEAR_MAKE = EARTH + LIGHT + `
uniform float uHeight, uSunUp, uFar; uniform vec3 uKeyLight, uKey, uUp; uniform mat3 uLook;
in vec2 vAt; out vec4 ink;
void main() {
  float x = vAt.x * ROW, slice = floor(x), t = (slice + 1.0) / ROW;
  vec3 ray = normalize(uLook * vec3(((vec2(x - slice, vAt.y) - 0.5) * ROW / (ROW - 1.0)) * 2.0, 1.0));
  t = uFar * t * t;
  float mu = dot(ray, uUp);
  if (mu < edgeOf(uHeight)) t = min(t, reach(uHeight, mu, 0.0, false));
  vec3 left = vec3(1.0), glow = glowTo(uHeight, mu, uSunUp, dot(ray, uKey), 0.0, t, 5 + int(slice), left);
  ink = vec4(glow * uKeyLight, dot(left, vec3(1.0 / 3.0)));
}`
const AROUND_MAKE = EARTH + LIGHT + `
uniform vec3 uKeyLight; uniform float uSunUp, uBelow;
in vec2 vAt; out vec4 ink;
void main() {
  int side = int(vAt.y * 6.0);
  float share = (floor(vAt.x * 8.0)) / 7.0, h = 0.03 + 13.0 * share * share, sums = 0.0;
  // The sun stands in the plane of x and y: directions are up, down, towards it, away from it, and to both sides.
  vec3 normal = side == 0 ? vec3(0, 1, 0) : side == 1 ? vec3(0, -1, 0) : side == 2 ? vec3(1, 0, 0) : side == 3 ? vec3(-1, 0, 0) : vec3(0, 0, side == 4 ? 1 : -1);
  vec3 sun = vec3(sqrt(max(0.0, 1.0 - uSunUp * uSunUp)), uSunUp, 0.0), sum = vec3(0.0);
  for (int i = 0; i < 96; i++) {
    float mu = 1.0 - (float(i) + 0.5) / 48.0, phi = float(i) * 2.39996;
    vec3 ray = vec3(sqrt(1.0 - mu * mu) * vec2(cos(phi), sin(phi)), mu).xzy;
    float weight = max(0.0, dot(ray, normal));
    if (weight == 0.0) continue;
    bool down = mu < edgeOf(h);
    float far = down ? reach(h, mu, 0.0, false) : reach(h, mu, RT - RG, true), turn = min(dot(ray, sun), 0.97);
    vec3 left = vec3(1.0), glow = glowTo(h, mu, uSunUp, turn, 0.0, far, 14, left);
    if (down) glow += left * uBelow / PI * (lightAt(0.0, uSunUp) * max(uSunUp, 0.0) + many(0.0, uSunUp) * 4.0);
    sum += glow * weight;
  }
  ink = vec4(sum * uKeyLight * 4.0 * PI / 96.0, 1.0);
}`

/** What any other shader needs to ask the air. Points are in metres of the scene. */
export const AIR = EARTH + LIGHT + DOME + `
uniform sampler2D uDome, uNear, uAround;
uniform vec3 uEye, uUp, uKey, uKeyLight; uniform float uHeight, uFar; uniform mat4 uNow;
float heightOf(vec3 at) { float q = dot(at, at) + 2.0e3 * RG * at.y, h = q / (2.0e3 * RG); return q / (2.0e3 * RG + h); }
vec3 upAt(vec3 at) { return normalize(at + vec3(0.0, 1.0e3 * RG, 0.0)); }
vec3 sunAt(vec3 at) { return uKeyLight * lightAt(heightOf(at) * 1e-3, dot(upAt(at), uKey)); }
vec3 domeTo(vec3 ray) {
  float mu = dot(ray, uUp);
  vec3 flatRay = ray - uUp * mu, flatKey = uKey - uUp * dot(uKey, uUp);
  float across = dot(flatRay, flatKey) / max(1e-5, length(flatRay) * length(flatKey));
  return textureLod(uDome, domeAt(uHeight, mu, clamp(across, -1.0, 1.0)), 0.0).rgb;
}
vec3 aroundAt(float h, float side) { return textureLod(uAround, vec2(sqrt(clamp(h / 13e3, 0.0, 1.0)) * 7.0 / 8.0 + 0.5 / 8.0, (side + 0.5) / 6.0), 0.0).rgb; }
vec3 skyAt(vec3 at, vec3 normal) {
  float h = heightOf(at);
  vec3 up = upAt(at), ahead = normalize(uKey - up * dot(uKey, up) + vec3(1e-5, 0.0, 0.0)), side = cross(ahead, up);
  float y = dot(normal, up), x = dot(normal, ahead), z = dot(normal, side);
  return y * y * aroundAt(h, y > 0.0 ? 0.0 : 1.0) + x * x * aroundAt(h, x > 0.0 ? 2.0 : 3.0) + z * z * aroundAt(h, 4.0);
}
vec4 airTo(vec3 at) {
  vec4 clip = uNow * vec4(at, 1.0);
  float t = sqrt(clamp(length(at - uEye) * 1e-3 / uFar, 0.0, 1.0)) * ROW - 1.0, low = floor(max(t, 0.0));
  vec2 xy = (clip.xy / max(clip.w, 1e-3) * 0.5 + 0.5) * (ROW - 1.0) / ROW + 0.5 / ROW;
  xy = clamp(xy, 0.5 / ROW, 1.0 - 0.5 / ROW);
  vec4 a = textureLod(uNear, vec2((xy.x + low) / ROW, xy.y), 0.0), b = textureLod(uNear, vec2((xy.x + min(low + 1.0, ROW - 1.0)) / ROW, xy.y), 0.0);
  if (t < 0.0) return mix(vec4(0.0, 0.0, 0.0, 1.0), a, t + 1.0);
  return mix(a, b, t - low);
}
// What is left of three colours on the way to a point.
vec3 leftOf(vec3 at) {
  vec3 ray = at - uEye;
  float far = length(ray), high = heightOf(at) * 1e-3;
  ray /= max(far, 1e-3);
  float here = dot(ray, uUp), there = dot(ray, upAt(at));
  vec3 more = here > 0.0 ? through(uHeight, here) : through(high, -there), less = here > 0.0 ? through(high, there) : through(uHeight, -here);
  return clamp(more / max(less, 1e-6), 0.0, 1.0);
}
`

export function air(kit) {
  const { texture, program, into, cover } = kit
  const make = { through: program('through', THROUGH), many: program('many', MANY), dome: program('dome', DOME_MAKE), near: program('near', NEAR_MAKE), around: program('around', AROUND_MAKE) }
  const kind = 'rgba16f'
  const uThrough = texture({ kind, width: 256, height: 64 }), uMany = texture({ kind, width: 32, height: 32 })
  const uDome = texture({ kind, width: 192, height: 128 }), uNear = texture({ kind, width: 1024, height: 32 }), uAround = texture({ kind, width: 8, height: 6 })
  let haze
  const paint = (to, what, ...values) => { into(to); what.use(...values); cover() }
  return {
    pictures: { uThrough, uMany, uDome, uNear, uAround },
    /** Everything that follows from where the camera and the light are. Cheap enough for every frame. */
    draw(values) {
      if (values.uHaze !== haze) {
        haze = values.uHaze
        paint(uThrough, make.through, values)
        paint(uMany, make.many, values, { uThrough })
      }
      const all = { ...values, uThrough, uMany }
      paint(uDome, make.dome, all)
      paint(uNear, make.near, all)
      paint(uAround, make.around, all)
    },
  }
}
