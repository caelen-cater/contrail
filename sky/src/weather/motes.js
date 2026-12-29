// Small things in the air, each at a place of its own: snow, rain, drizzle, the droplets of a cloud and ice crystals.
// They fill boxes of air round the camera that repeat without a seam, so a few thousand are enough, and what leaves on
// one side comes in on the other where it is too faint to see. Every one is drawn the way a lens sees it: as long as the
// way it goes while the picture is taken, soft when it is close to the glass, and never thinner than a pixel, only
// fainter. Behind them hang veils of the same weather, too far away for single drops, that drift by in the same wind.
import { program, WHOLE } from '../gl.js'
import { turned, wrap } from '../math.js'
import { DRAWN, INTO } from '../flights/grain.js'

const HOUR = 3600                                       // what each drop does by itself fits into an hour, so that nothing jumps when the clock starts again
const FAR = 262144                                      // metres that the veils travel before they begin again

/**
 * Kinds of weather. Boxes are [metres, how many, how many real ones each stands for]; `size` and `most` are radii in
 * metres; `fall` metres a second. `soft` is how wide a point is smeared by a lens that looks far away, `body` how much
 * light it holds back, `still` how much shorter than others it is looked at, `flash` for crystals that throw the sun, `veil` how many metres one sees through it.
 */
export const KINDS = {
  snow: { boxes: [[5, 2600, 1.4], [11, 15000, 2.4], [27, 26000, 5], [70, 24000, 11]], size: 0.0024, most: 0.0078, fall: 1.05, vary: 0.6, sway: 0.09, soft: 0.006, body: 0.95, flash: 0, veil: 3600, still: 0.3, close: [0.6, 2.4], lift: 1.7 },
  rain: { boxes: [[4, 3000, 6], [10, 12000, 13], [28, 20000, 30], [70, 16000, 70]], size: 0.0007, most: 0.0018, fall: 7.4, vary: 2.4, sway: 0.004, soft: 0.0024, body: 0.7, flash: 0, veil: 5200, still: 1, close: [0.8, 3.2], lift: 1.05 },
  drizzle: { boxes: [[2.5, 4000, 6], [7, 16000, 16], [18, 20000, 45]], size: 0.00028, most: 0.0006, fall: 1.7, vary: 0.9, sway: 0.03, soft: 0.002, body: 0.75, flash: 0, veil: 2400, still: 0.6 },
  mist: { boxes: [[2.5, 1500, 1], [8, 5000, 2]], size: 0.0002, most: 0.0008, fall: 0.12, vary: 0.2, sway: 0.05, soft: 0.004, body: 0.8, flash: 0, veil: 0 },
  crystals: { boxes: [[8, 2500, 1], [40, 9000, 2], [150, 12000, 5]], size: 0.0005, most: 0.0016, fall: 0.3, vary: 0.25, sway: 0.06, soft: 0.002, body: 0, flash: 1, veil: 0, still: 0.05 },
}

const DROP = air => `
uniform mat4 view, projection; uniform vec3 carried, passed, mean, moves, towards; uniform vec2 grid;
uniform float room, clock, size, most, vary, sway, soft, body, flash, shutter, pixel, seed, bold, lift; uniform vec2 close; // lift: how much brighter it is shown than it is, or snow before a bright sky looks like dirt; close: where it begins and is all there
${air}
out vec2 off; flat out float half_; flat out vec4 colour; flat out float far;
uvec4 pcg(uvec4 v) {
  v = v * 1664525u + 1013904223u; v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z;
  v ^= v >> 16u; v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z; return v;
}
vec4 lots(int i, int k) { return vec4(pcg(uvec4(uint(i), uint(k), uint(seed), uint(room * 10.)))) / 4294967295.; }
float hg(float c, float g) { return (1. - g * g) / (12.566 * pow(max(1e-4, 1. + g * g - 2. * g * c), 1.5)); }
void main() {
  int i = gl_InstanceID, k = gl_VertexID;
  vec4 a = lots(i, 1), b = lots(i, 2), c = lots(i, 3);
  float large = a.w * a.w, r = mix(size, most, large);
  // big ones fall faster, and the wind takes each a little differently
  vec3 own = vec3((b.x - .5) * vary * .5, (.4 - large) * vary, (b.y - .5) * vary * .5); own = round(own * ${HOUR}. / room) * room / ${HOUR}.;
  float w = floor(${HOUR}. * (.18 + .5 * b.z)) * 6.2831853 / ${HOUR}., swing = w * clock + c.x * 6.2831853;
  vec3 swayed = vec3(sin(swing), .25 * sin(2. * swing + 1.), cos(swing * 1. + c.y * 3.)) * sway * (.5 + c.z);
  vec3 way = mean + own + vec3(cos(swing), 0., -sin(swing)) * sway * (.5 + c.z) * w - moves;
  vec3 p = mod(a.xyz * room + carried + own * clock + swayed - passed, room) - .5 * room;
  vec3 at = (view * vec4(p, 0.)).xyz, run = (view * vec4(way * shutter * .5, 0.)).xyz;
  gl_Position = vec4(2., 2., 2., 1.); colour = vec4(0.); off = vec2(0.); half_ = 0.; far = 0.;
  if (at.z > -.12) return;
  far = -at.z;
  vec3 from = at - run, to = at + run; from.z = min(from.z, -.1); to.z = min(to.z, -.1);
  vec2 lens = vec2(projection[0][0], projection[1][1]), s0 = from.xy / -from.z * lens * grid * .5, s1 = to.xy / -to.z * lens * grid * .5;
  float wide = sqrt(r * r + soft * soft), one = max(wide / far / pixel, .75), long_ = length(s1 - s0) * .5;
  vec2 along = long_ > .01 ? (s1 - s0) / (2. * long_) : vec2(1., 0.);
  half_ = max(long_ / one, .02);
  off = vec2(k == 1 || k == 4 || k == 5 ? 1. : -1., k == 2 || k == 3 || k == 5 ? 1. : -1.) * vec2(half_ + 2.1, 2.1);
  vec2 spot = (s0 + s1) * .5 + (along * off.x + vec2(-along.y, along.x) * off.y) * one;
  // as much light as the drop itself would hold back or throw, spread over all that is drawn of it
  float real = r / far / pixel, share = 1.7725 * real * real / (2. * half_ * one * one);
  share *= smoothstep(.5, .36, max(abs(p.x), max(abs(p.y), abs(p.z))) / room) * smoothstep(close.x, close.y, far) * bold;
  if (share * max(body, flash) < .002 || any(greaterThan(abs(s0 + s1) / grid, vec2(1.) + (half_ + 3.) * one * 2. / grid))) return; // nobody sees it: most of them end here, before the dear questions
  gl_Position = vec4(spot / grid * 2., 0., 1.);
  vec3 there = eye + p, to_ = normalize(p); float cosine = dot(to_, towards);
  vec3 sun = keyAt(there) * shadeAt(there), glow = .55 * whiteAt(there, vec3(0., 1., 0.)) + .45 * whiteAt(there, vec3(0., -1., 0.));
  float solid = min(share * body, .9);
  colour = vec4((glow + sun * (.05 + .35 * hg(cosine, .7))) * lift * solid, solid);
  if (flash > 0.) {
    // plates of ice that lie nearly level and rock: each flashes when it stands right, most often 22 degrees from the sun and right below it
    float rock = floor(${HOUR}. * (.25 + .9 * c.w)) * 6.2831853 / ${HOUR}., t = pow(max(0., sin(rock * clock + b.w * 6.2831853)), 70.);
    float angle = acos(clamp(cosine, -1., 1.)) * 57.29578, ring = exp(-pow(abs(angle - 22.4) / 1.6, 2.)) * step(21.2, angle), pillar = exp(-pow(length(cross(vec3(to_.x, 0., to_.z), vec3(towards.x, 0., towards.z))) / .09, 2.)) * step(0., dot(to_.xz, towards.xz));
    colour = vec4(sun * flash * t * share * (3. + 60. * ring + 26. * pillar + 30. * exp(-angle / 9.)), 0.);
  }
}`
const DRAW = `
in vec2 off; flat in float half_; flat in vec4 colour; flat in float far; out vec4 ink;
uniform sampler2D farthest; uniform vec2 grid;
float normalBelow(float x) { return .5 + .5 * tanh(1.2 * x); }
void main() {
  if (textureLod(farthest, gl_FragCoord.xy / grid, 0.).r * 1000. < far) discard;
  float k = (normalBelow(off.x + half_) - normalBelow(off.x - half_)) * exp(-off.y * off.y);
  vec4 c = colour * min(k, 1.); ink = vec4(c.rgb, 1. - c.a);
}`

// Weather too far off for single drops: sheets of it at several distances, denser and thinner, that fall and drift
const VEIL = air => `
in vec2 uv; out vec4 ink;
uniform sampler2D farthest; uniform sampler3D grain, grain1, grain2, grain3; uniform vec3 corner[4]; uniform vec3 carried, mean, moves, towards; uniform float reach, amount, shutter, clock, begin, grows; uniform int rounds;
${air}
const mat3 INTO = mat3(${INTO.join(', ')});
void main() {
  vec3 way = mix(mix(corner[0], corner[1], uv.x), mix(corner[2], corner[3], uv.x), uv.y); float long_ = length(way); way /= long_;
  float far = textureLod(farthest, uv, 0.).r * 1000.;
  vec3 v = normalize(mean), s = normalize(cross(v, vec3(.31, .17, .93))), n = cross(v, s);
  // the same light for all of them: they hang close together
  vec3 there = eye + way * min(far * .5, 250.), glow = .55 * whiteAt(there, vec3(0., 1., 0.)) + .45 * whiteAt(there, vec3(0., -1., 0.));
  float c = dot(way, towards); glow += keyAt(there) * shadeAt(there) * (.02 + .25 * (1. - .36) / (12.566 * pow(1.36 - 1.2 * c, 1.5)));
  float left = 1., was = begin; vec3 got = vec3(0.);
  for (int i = 0; i < rounds; i++) {
    float to = min(was * grows, far); if (to <= was) break;
    float t = (was + to) * .5, wide = t * .9 + 20.; vec3 p = eye + way * t - carried;
    // drawn out in the direction it falls, and carried with it
    vec3 q = vec3(dot(p, v) * .22, dot(p, s), dot(p, n)) / wide / 3.2 + float(i) * vec3(.37, .11, .59);
    vec3 g = textureLod(grain1, INTO * q, 2.).xyz, h = textureLod(grain, INTO * (vec3(dot(p, v) * .3, dot(p, s), dot(p, n)) / 700.) + .3, 2.).xyz;
    float f = textureLod(grain, INTO * (vec3(dot(p, v) * .05, dot(p, s), dot(p, n)) / wide * 1.1 + float(i) * vec3(.7, .3, .2)), 1.).x;
    float dens = amount / reach * 3. * max(0., .33 + (g.x - .5) * .5 + (h.z - .5) * 1.2 + (f - .5) * .35), kept = exp(-dens * (to - was));
    got += left * (1. - kept) * glow; left *= kept; was = to;
  }
  ink = vec4(got, left);
}`

// Flying through a cloud: the wisps next to the lens, which a cloud's own picture is too coarse for
const THROUGH = air => `
in vec2 uv; out vec4 ink;
uniform sampler2D farthest; uniform sampler3D grain, grain1, grain2, grain3; uniform vec3 corner[4]; uniform vec3 passed, ahead, towards; uniform float amount, rush, dense;
${air}
const mat3 INTO = mat3(${INTO.join(', ')});
vec4 grainAt(vec3 q, float size, float stride) {
  vec3 p = INTO * q / size; float level = log2(max(stride / size * 128., 1.)), x = rush / size, h = max(level - 1., 0.);
  if (x < ${DRAWN[1]}) return mix(textureLod(grain, p, level), textureLod(grain1, p, h), x / ${DRAWN[1]});
  if (x < ${DRAWN[2]}) return mix(textureLod(grain1, p, h), textureLod(grain2, p, h), (x - ${DRAWN[1]}) / ${(DRAWN[2] - DRAWN[1]).toFixed(3)});
  return mix(textureLod(grain2, p, h), textureLod(grain3, p, h), min(1., (x - ${DRAWN[2]}) / ${(DRAWN[3] - DRAWN[2]).toFixed(3)}));
}
void main() {
  vec3 way = mix(mix(corner[0], corner[1], uv.x), mix(corner[2], corner[3], uv.x), uv.y); float long_ = length(way); way /= long_;
  float far = textureLod(farthest, uv, 0.).r * 1000.;
  vec3 v = ahead, s = normalize(cross(v, abs(v.y) > .9 ? vec3(1., 0., 0.) : vec3(0., 1., 0.))), n = cross(s, v);
  vec3 above = whiteAt(eye, vec3(0., 1., 0.)), below = whiteAt(eye, vec3(0., -1., 0.)), sun = keyAt(eye) * shadeAt(eye);
  float c = dot(way, towards), one = .6 * (1. - .64) / (12.566 * pow(1.64 - 1.6 * c, 1.5)) + .032;
  float left = 1., was = .6; vec3 got = vec3(0.);
  for (int i = 0; i < 18; i++) {
    float to = min(was * 1.34, far); if (to <= was || left < .01) break;
    float t = (was + to) * .5; vec3 p = passed + way * t, q = vec3(dot(p, v), dot(p, s), dot(p, n));
    vec4 big = grainAt(q, 420., to - was), g = grainAt(q + 5. * (big.xyz - .5), 74., to - was), f = grainAt(q, 19., to - was);
    float here = amount * 1.9 - 1.25 + (big.z - .5) * 2.3 + (g.x - .5) * 1.1 + (g.w - .5) * .3 + (f.x - .5) * .4 * smoothstep(60., 8., t);
    float dens = dense * smoothstep(0., 1.3, here), kept = exp(-dens * (to - was));
    // darker where there is more of it on the way to the sun
    vec3 lp = p + towards * 22., lq = vec3(dot(lp, v), dot(lp, s), dot(lp, n));
    float shade = dense * 30. * smoothstep(0., 1.3, amount * 1.9 - 1.25 + (grainAt(lq, 420., 20.).z - .5) * 2.3 + (grainAt(lq, 74., 20.).x - .5) * 1.1);
    vec3 glow = sun * (one * exp(-shade) + .15 * exp(-.9 * shade) + .11 * exp(-.2 * shade)) + mix(below, above, .5 + .4 * way.y + .12) * mix(1.1, .8, clamp(here, 0., 1.));
    got += left * (1. - kept) * glow; left *= kept; was = to;
  }
  ink = vec4(got, left);
}`

export function makeMotes(gl, { air, grain }) {
  const drops = program(gl, DROP(air.source), DRAW, 'drops'), veil = program(gl, WHOLE, VEIL(air.source), 'veils of rain'), through = program(gl, WHOLE, THROUGH(air.source), 'inside a cloud'), empty = gl.createVertexArray()
  const cubes = { grain: grain[0], grain1: grain[1], grain2: grain[2], grain3: grain[3] }
  const basis = frame => {
    const v = frame.view, wide = 1 / frame.projection[0], tall = 1 / frame.projection[5], r = [v[0], v[4], v[8]], u = [v[1], v[5], v[9]], f = [-v[2], -v[6], -v[10]], corner = (x, y) => f.map((n, i) => n + r[i] * wide * x + u[i] * tall * y)
    return [...corner(-1, -1), ...corner(1, -1), ...corner(-1, 1), ...corner(1, 1)]
  }
  const over = scene => { gl.bindFramebuffer(gl.FRAMEBUFFER, scene.frame); gl.viewport(0, 0, scene.width, scene.height); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.depthMask(false); gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFuncSeparate(gl.ONE, gl.SRC_ALPHA, gl.ZERO, gl.ONE) }
  const done = () => { gl.disable(gl.BLEND); gl.depthMask(true) }
  return {
    /**
     * Weather: { kind, amount (0 to 1), wind: [x, y, z] in m/s, carried, steady, bold }, drawn over the finished scene. If
     * the wind changes, `carried` has to say how many metres it has gone since time 0, because wind times time would tear at
     * the drops, and `steady` which wind the veils hang in: that one has to stay as it is while they can be seen.
     */
    fall(frame, { kind, amount = 1, wind = [0, 0, 0], carried, steady = wind, share = 1, bold = 1, veiled = false }, scene) {
      const it = KINDS[kind], { fall } = it, mean = [wind[0], wind[1] - fall, wind[2]], eye = frame.camera.position, clock = wrap(frame.time, HOUR), gone = (carried ?? wind.map(v => v * frame.time)).map((v, i) => i === 1 ? v - fall * frame.time : v), moves = frame.camera.moves ?? [0, 0, 0]
      const shutter = frame.shutter ?? 1 / 50
      const shared = { ...air.values(frame), eye, towards: frame.key.towards, moves, shutter, clock, farthest: scene.far, grid: frame.size, pixel: 2 / frame.projection[5] / frame.size[1] }
      // the veils have no seam to close: where they begin again, every few hours, they thin out for a moment
      const way = gone.map(v => wrap(v + FAR / 2, FAR)), seam = Math.min(1, ...way.map((v, i) => Math.min(v, FAR - v) / (4 * Math.abs(mean[i]) + 1e-3)))
      over(scene)
      if (it.veil && amount > 0) veil.use().set({ ...shared, ...cubes, corner: basis(frame), mean: [steady[0], steady[1] - fall, steady[2]], carried: way, reach: it.veil, amount: amount * seam, ...(veiled ? { begin: 60, grows: 2.3, rounds: 4 } : { begin: 30, grows: 1.75, rounds: 7 }) }).whole()
      gl.bindVertexArray(empty)
      for (const [room, many, stands] of [...it.boxes].reverse()) {
        drops.use().set({ ...shared, view: turned(frame.view), projection: frame.projection, room, carried: gone.map(v => wrap(v, room)), passed: eye.map(v => wrap(v, room)), mean, shutter: shutter * (it.still ?? 1), size: it.size, most: it.most, vary: it.vary, sway: it.sway, soft: it.soft, body: it.body, flash: it.flash, lift: it.lift ?? 1, close: it.close ?? (it.flash ? [1.5, 6] : [0.12, 0.5]), seed: frame.seed, bold: bold * stands })
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, Math.round(many * share * amount))
      }
      gl.bindVertexArray(null); done()
    },
    /** The inside of a cloud: `amount` 0 (clear) to 1 (nothing but white), `thick` the share of light lost in a metre. */
    through(frame, { amount, thick = 0.09, wind = [0, 0, 0] }, scene) {
      const moves = (frame.camera.moves ?? [0, 0, 0]).map((v, i) => v - wind[i]), speed = Math.hypot(...moves), eye = frame.camera.position
      over(scene)
      through.use().set({
        ...air.values(frame), ...cubes, corner: basis(frame), eye, passed: eye.map((v, i) => wrap(v - wind[i] * frame.time, 1e6)), ahead: speed > 0.5 ? moves.map(v => v / speed) : [0, 0, -1], rush: speed * (frame.shutter ?? 1 / 30),
        towards: frame.key.towards, farthest: scene.far, amount, dense: thick,
      }).whole()
      done()
    },
    forget() { drops.forget(); veil.forget(); through.forget(); gl.deleteVertexArray(empty) },
  }
}
