// Draws the aircraft: white paint under a clear coat that mirrors the sky, bare metal at the lips of the engines, dark
// glass, and three streaks on the fin. Lines, windows and doors are worked out for every pixel, so they stay thin close
// by and melt away far off instead of flickering. The sun's shadow of the aircraft on itself comes from a depth picture
// of it; how much of the sky each corner sees is found once, at the start.
import { program, target, texture } from '../gl.js'
import { add, cross, dot, less, long, mix, multiply, smooth, times, turned, unit } from '../math.js'
import { build, FLOATS, SKIN, NOSE, LIGHTS, ENGINE } from './shape.js'

const REACH = 37                                        // how much the depth picture holds, in metres each way
const SEEN = 40, SMALL = 384                            // from how many directions the sky is looked for, and in pictures of what size
const WIDE = 256                                        // corners in a row of the picture that keeps the result
const TEAL = ['#2dd4bf', '#0d9488', '#115e59'], GROUND = '#0b2026'
const linear = hex => [1, 3, 5].map(i => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 })

const PLACE = `
layout(location = 0) in vec3 place; layout(location = 1) in vec3 normal; layout(location = 2) in vec3 paint;
uniform float flex;
// the wings give way to the air a little
vec3 bent(vec3 p) { float x = max(abs(p.x) - 3., 0.) / 26.; p.y += flex * x * x; return p; }
`
const DEPTH = `${PLACE}
uniform mat4 lens;
void main() { gl_Position = lens * vec4(bent(place), 1.); }`
const NOTHING = `
out vec4 seen; void main() { seen = vec4(1.); }`

// one point for every corner: does it see the sky in this direction?
const LOOK = `${PLACE}
uniform mat4 lens; uniform vec3 towards; uniform vec2 grid; uniform highp sampler2D depth;
flat out vec4 share;
void main() {
  vec3 at = (lens * vec4(bent(place) + normal * .12 + towards * .25, 1.)).xyz * .5 + .5;
  float open_ = texture(depth, at.xy).x > at.z ? 1. : 0., c = max(dot(normal, towards), 0.);
  share = vec4(open_ * c, c, open_ * c * step(0., towards.y), c * step(0., towards.y));
  int i = gl_VertexID; gl_PointSize = 1.;
  gl_Position = vec4((vec2(i % ${WIDE}, i / ${WIDE}) + .5) / grid * 2. - 1., 0., 1.);
}`
const KEEP = `
flat in vec4 share; out vec4 ink; void main() { ink = share; }`

const BODY = `${PLACE}
uniform mat4 lens, sunLens; uniform mat3 turn; uniform vec3 stand; uniform highp sampler2D open_;
out vec3 at, way, facing, shadow, rest; flat out int skin; out vec2 mark; out float free;
void main() {
  vec3 p = bent(place); at = turn * p + stand; way = normal; facing = turn * normal; rest = place; skin = int(paint.x + .5); mark = paint.yz;
  shadow = (sunLens * vec4(p + normal * .07, 1.)).xyz * .5 + .5;
  vec4 o = texelFetch(open_, ivec2(gl_VertexID % ${WIDE}, gl_VertexID / ${WIDE}), 0); free = o.x / max(o.y, 1e-3);
  gl_Position = lens * vec4(at, 1.);
}`

const PAINT = air => `
in vec3 at, way, facing, shadow, rest; flat in int skin; in vec2 mark; in float free;
out vec4 ink;
uniform highp sampler2DShadow shade; uniform vec3 towards, streak[3], ground, over; uniform mat3 turn;
uniform float cabin, seed, spin, brightest, lamps; // lamps: how bright the aircraft's own lights are to this exposure
 uniform vec3 beam;
${air}
float across(float d, float w) { return clamp(.5 - d / w, 0., 1.); }                     // the share of a pixel w wide inside an edge
float line(float d, float thick, float w) { float t = max(thick, w); return clamp(.5 + (.5 * t - abs(d)) / w, 0., 1.) * thick / t; }
float pane(vec2 p, vec2 half_, float round_) { vec2 q = abs(p) - half_ + round_; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - round_; }
// a row of windows seen through a pixel w wide: how much of it is glass
float row(float x, float step_, float size, float w) {
  float a = (x - .5 * w) / step_, b = (x + .5 * w) / step_, s = size / step_;
  return (floor(b) * s + min(fract(b), s) - floor(a) * s - min(fract(a), s)) / (b - a);
}
float capsule(vec2 p, float half_, float r) { p.x = max(abs(p.x) - half_, 0.); return length(p) - r; }
float lot(float n) { return fract(sin(n * 12.9898 + seed) * 43758.547); }
float ggx(float n, float a) { float d = n * n * (a * a - 1.) + 1.; return a * a / (3.1416 * d * d); }
void main() {
  vec3 to = normalize(at), n = normalize(facing), own = normalize(way);
  if (dot(n, to) > 0.) { n = -n; own = -own; }
  // at the very rim a pixel can lie beside its triangle, where what runs across it goes too far
  float clear_ = clamp(free, 0., 1.);
  vec3 base = vec3(.74, .75, .76), f0 = vec3(.04), glow = vec3(0.); float rough = .16, coat = 1., metal = 0., matt = .5;
  float w = max(length(fwidth(rest)) * .75, 1e-4), side = sign(rest.x);

  if (skin == ${SKIN.body}) {
    float s = rest.z - (${NOSE}.), y = rest.y;
    // sheets that were painted on different days
    vec2 sheet = vec2(s / 2.12, atan(rest.x, y) * 2.4); float edge_ = clamp(.02 / w, 0., 1.);
    base *= 1. + (lot(dot(floor(sheet), vec2(1., 57.)) + 3. * side) - .5) * .035 * edge_;
    if (mark.x < 90.) {
      float wall = across(abs(y - .62) - .175, w * .8) * smoothstep(.5, .8, abs(own.x));
      // windows: a row on each side, with gaps where the doors are
      float gaps = 1.; vec4 doors = vec4(6.1, 18.6, 37.4, 48.6);
      for (int i = 0; i < 4; i++) {
        vec2 p = vec2(s - doors[i], y - .28); float d = pane(p, vec2(.54, .98), .16);
        gaps *= 1. - across(abs(p.x) - .92, w);
        float edge = line(d, .028, w); base *= 1. - .5 * edge * smoothstep(.3, .6, abs(own.x));
        float eye_ = across(pane(p - vec2(0., .42), vec2(.09, .13), .06), w); base = mix(base, vec3(.02), eye_ * .9);
        base *= 1. - .25 * line(p.y + .2, .02, w) * across(abs(p.x - .36) - .1, w);
      }
      float inside = across(abs(s - 27.6) - 20.2, w) * gaps, glass = row(s + .1, .533, .235, w) * wall * inside;
      base = mix(base, vec3(.018, .022, .028), glass * .94); rough = mix(rough, .06, glass);
      float who = lot(floor(s / .533) + side * 77.); glow += cabin * glass * mix(vec3(1., .72, .42), vec3(1., .86, .68), who) * step(.22, who) * (.45 + .55 * lot(who * 91.));
      // the flight deck: panes between posts, round the nose
      vec2 q = vec2(abs(rest.x), s - 4.3); float turn_ = atan(q.x, -q.y), low = .36 + .10 * smoothstep(.9, 1.9, turn_), high_ = mix(1.17, .93, smoothstep(.9, 1.75, turn_));
      float deck = across(max(max(low - y, y - high_), turn_ - 1.72 - .5 * (y - low)), w) * step(own.z, .4);
      float posts = max(max(line(turn_ * 1.9, .07, w), line((turn_ - .62) * 2.1, .07, w)), line((turn_ - 1.2) * 2.3, .07, w));
      deck *= 1. - posts; base = mix(base, vec3(.012, .015, .02), deck); rough = mix(rough, .05, deck); glow += deck * cabin * vec3(.012, .016, .02);
      // seams of the skin, the lower ones of the holds, the cargo doors
      float seams = 0.; for (int i = 0; i < 5; i++) seams = max(seams, line(s - (9.6 + 8.35 * float(i)), .012, w));
      seams = max(seams, line(y + 1.0, .012, w) * step(8., s) * step(s, 47.)); base *= 1. - .22 * seams;
      vec2 hold = vec2(abs(s - 27.) - 14.2, y + 1.62); base *= 1. - .35 * line(pane(hold, vec2(1.4, .84), .12), .022, w) * step(0., rest.x);
      base *= 1. - .3 * line(length(vec2(s - 5.1, y + .95)) - .1, .03, w);
    }
  } else if (skin == ${SKIN.wing}) {
    base = vec3(.6, .62, .645); float l = mark.x, c = abs(mark.y); bool tail = c > 9.; if (tail) { c = abs(c - 20.); }
    float top = tail ? step(0., mark.y - 20.) : step(0., mark.y), chord = tail ? mix(6.6, 2.2, l / 9.9) : l < 9.8 ? mix(13.4, 7.7, l / 9.8) : mix(7.7, 3., (l - 9.8) / 17.6);
    float cw = w, d = c * chord;
    float nose_ = 1. - smoothstep(.03 * chord - w, .03 * chord + w, d); metal = nose_; base = mix(base, vec3(.78, .79, .8), nose_); f0 = mix(f0, vec3(.72, .73, .74), nose_); rough = mix(.2, .2, nose_);
    float lines = 0.;
    if (tail) { lines = max(line((c - .7) * chord, .03, cw) * step(1.2, l), line(l - 9.2, .02, cw) * step(.7, c)); }
    else {
      float back = l < 9.8 ? .76 : .74; lines = line((c - back) * chord, .035, cw) * step(3., l) * step(l, 26.6);
      lines = max(lines, line((c - .14) * chord, .02, cw) * step(4., l) * step(l, 28.) * top);
      lines = max(lines, line((c - .62) * chord, .02, cw) * step(4.4, l) * step(l, 20.6) * top);
      for (int i = 0; i < 4; i++) { float x = i == 0 ? 9.9 : i == 1 ? 20.8 : i == 2 ? 26.6 : 12.4; lines = max(lines, line(l - x, .035, cw) * step(back, c)); }
      for (int i = 0; i < 5; i++) lines = max(lines, line(l - (9.9 + 2.68 * float(i)), .02, cw) * step(.62, c) * step(c, back) * top);
      if (l > 27.8) { float up_ = smoothstep(27.8, 29.6, l); base = mix(base, vec3(.74, .75, .76), up_); }
    }
    base *= 1. - .42 * lines;
  } else if (skin == ${SKIN.fin}) {
    vec2 p = vec2(rest.z - 26.55, rest.y - 6.7); p = vec2(p.x + p.y, p.y - p.x) * .70711;
    const float S = .0335;
    vec3 c = ground; float one = across(capsule(p - vec2(-12. , 40.) * S * vec2(-1., 1.), 27. * S, 13. * S), w), two = across(capsule(p, 59. * S, 13. * S), w), three = across(capsule(p - vec2(12., -40.) * S, 27. * S, 13. * S), w);
    base = mix(mix(mix(vec3(.74, .75, .76), streak[0], one), streak[1], two), streak[2], three);
    base *= 1. - .3 * line(rest.z - mix(29.2, 31.2, (rest.y - 2.) / 10.), .03, w);
    glow += night * base * .012 * smoothstep(12., 3., rest.y);
  } else if (skin == ${SKIN.cowl}) {
    if (mark.x < -3.) { float seams = max(line(mark.x + 7.95, .02, w), line(mark.x + 5.35, .02, w)); base *= 1. - .3 * seams; }
  } else if (skin == ${SKIN.metal}) { metal = 1.; base = vec3(0.); f0 = vec3(.86, .87, .88); rough = .13; coat = 0.;
  } else if (skin == ${SKIN.dark}) { base = vec3(.05); rough = .5; coat = 0.;
  } else if (skin == ${SKIN.fan}) {
    vec2 p = vec2(abs(rest.x) - ${ENGINE[0]}, rest.y - (${ENGINE[1]})); float a = atan(p.y, p.x), r = length(p);
    float blades = .5 + .5 * sin(a * 22. + r * 2.6 + spin); base = vec3(.17, .175, .18) * mix(.62, 1.2, blades * clamp(.06 / w, 0., 1.)); f0 = vec3(.42, .43, .45); rough = .34; coat = 0.; base *= mix(.35, 1., smoothstep(1.43, 1.2, r));
  } else if (skin == ${SKIN.spinner}) {
    vec2 p = vec2(abs(rest.x) - ${ENGINE[0]}, rest.y - (${ENGINE[1]})); base = vec3(.07); rough = .3;
    float a = (atan(p.y, p.x) + spin) / 6.2831853, r = length(p); base = mix(base, vec3(.75), across(abs(fract(a + r * 2.1) - .5) * r * 6. - .22, w * 2.) * across(r - .3, w));
  } else if (skin == ${SKIN.hot}) { metal = 1.; base = vec3(0.); f0 = mix(vec3(.42, .38, .34), vec3(.34, .25, .19), smoothstep(-3.6, -2.4, rest.z)); rough = .32; coat = 0.;
    glow += vec3(1., .22, .03) * .006 * smoothstep(.62, .2, length(vec2(abs(rest.x) - ${ENGINE[0]}, rest.y - (${ENGINE[1]})))) * night; }

  // the sheets between the frames are never quite flat, and what they mirror shows it
  vec3 ripple = vec3(sin(rest.z * 5.9 + sin(rest.y * 2.1) * 1.4), sin(rest.y * 4.3 + rest.z * .7), sin(rest.z * 3.1 + rest.x * 5.3)) * .0035;
  vec3 m = normalize(n + turn * ripple * (skin == ${SKIN.body} || skin == ${SKIN.cowl} || skin == ${SKIN.wing} ? clamp(.12 / w, 0., 1.) : 0.));
  vec3 here = eye + at, sun = keyAt(here) * shadeAt(here); float nl = dot(n, towards);
  float lit = 0.;
  if (nl > 0.) { for (int i = 0; i < 9; i++) lit += texture(shade, vec3(shadow.xy + vec2(i % 3 - 1, i / 3 - 1) * .8 / float(textureSize(shade, 0).x), shadow.z - .0007)); lit *= smoothstep(0., .14, nl) / 9.; }
  // what the slope of the skin does inside one pixel makes its mirror broader, not brighter
  vec3 du = dFdx(m), dv = dFdy(m); float blur = min(.7, .6 * (dot(du, du) + dot(dv, dv))); rough = sqrt(rough * rough + blur);
  float a = rough * rough, nv = max(dot(m, -to), .02); vec3 h = normalize(towards - to); float nh = max(dot(m, h), 0.), hv = max(dot(h, -to), 0.);
  vec3 F = f0 + (1. - f0) * pow(max(1. - hv, 0.), 5.), Fe = f0 + (max(vec3(1. - rough), f0) - f0) * pow(max(1. - nv, 0.), 5.);
  float vis = .25 / mix(nv, 1., .5 + .5 * a) ;
  vec3 back = reflect(to, m); float hidden = clear_ * clear_;
  vec3 mirrored = mix(skyTo(here, back), whiteAt(here, back), clamp(rough * 1.6, 0., 1.));
  vec3 soft = whiteAt(here, n);
  vec3 c = base * (1. - metal) * (sun * max(nl, 0.) * lit / 3.1416 + soft * clear_);
  c += sun * max(nl, 0.) * lit * min(ggx(nh, max(a, .012)) * vis, mix(60., .8, clamp(blur * 6., 0., 1.)) * smoothstep(.0, .3, nv)) * F + mirrored * Fe * mix(hidden, 1., .25) * smoothstep(-.02, .1, dot(m, -to));
  // the beacons throw red on the skin near them, the strobes white on the ends of the wings
  vec3 up_ = vec3(0., 3.2, .5) - rest, down_ = vec3(0., -3.7, -1.5) - rest;
  c += base * vec3(1., .05, .02) * beam.x * (max(dot(normalize(up_), own), 0.) / dot(up_, up_) + max(dot(normalize(down_), own), 0.) / dot(down_, down_));
  vec3 tip = vec3(28.7, 2.9, 9.7) - vec3(abs(rest.x), rest.yz); c += base * beam.y * max(dot(normalize(tip), vec3(abs(own.x), own.yz)), 0.) / (dot(tip, tip) + .05);
  ink = vec4(min(seen(c + glow * lamps, here), vec3(brightest)), 1.);
}`

// Lights, and the aircraft itself when it is too far away for a shape: soft points of a pixel or more
const POINT = `
uniform mat4 lens; uniform vec3 spot[8]; uniform vec4 bright[8]; uniform vec2 grid; uniform float pixel;
flat out vec3 colour; out vec2 off; flat out vec2 size;
void main() {
  int i = gl_VertexID / 6, k = gl_VertexID % 6; off = vec2(k == 1 || k == 4 || k == 5 ? 1. : -1., k == 2 || k == 3 || k == 5 ? 1. : -1.);
  vec3 p = spot[i]; float far = length(p), one = pixel * far, core = max(bright[i].w, one * .62);
  // w holds how big the light is; what is smaller than a pixel is drawn a pixel wide and that much fainter
  colour = bright[i].rgb * (bright[i].w * bright[i].w) / (core * core); size = vec2(core, core * 9.);
  vec4 at = lens * vec4(p - normalize(p) * .4, 1.); at.xy += off * size.y / pixel / far * 2. / grid * at.w;
  if (dot(bright[i].rgb, vec3(1.)) <= 0.) at = vec4(2., 2., 2., 1.);
  gl_Position = at;
}`
const SHINE = `
flat in vec3 colour; in vec2 off; flat in vec2 size; out vec4 seen; uniform float halo;
void main() {
  float r = length(off) * size.y / size.x; if (r > 9.) discard;
  // a sharp middle and the faint glare that every lens and every eye has
  seen = vec4(colour * (exp(-r * r) + halo * .012 / (1. + r * r) * smoothstep(9., 5., r)), 0.);
}`

/** Lamps are as bright by day as by night, but no film is opened so far that they would be all it shows. */
const ownLight = frame => Math.min(frame.camera.exposure, 23)

/** `shadow`: the side of the depth picture in pixels. */
export function makeAircraft(gl, { air, details = [1, 0.4, 0.15], shadow: side = 2048 }) {
  const depth = program(gl, DEPTH, NOTHING, 'shadow of the aircraft'), look = program(gl, LOOK, KEEP, 'what the aircraft sees'), body = program(gl, BODY, PAINT(air.source), 'aircraft'), shine = program(gl, POINT, SHINE, 'lights of the aircraft')
  const map = (size, compare) => {
    const it = { size, frame: gl.createFramebuffer(), depth: texture(gl, { width: size, format: 'depth', near: !compare, compare }) }
    gl.bindFramebuffer(gl.FRAMEBUFFER, it.frame); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, it.depth.texture, 0)
    gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE)
    return it
  }
  const shadow = map(side, true), small = map(SMALL, false)
  const shapes = [], shapeOf = function* (detail) {
    const { corners, faces } = yield* build(detail), it = { count: faces.length, points: corners.length / FLOATS, list: gl.createVertexArray() }
    gl.bindVertexArray(it.list)
    gl.bindBuffer(gl.ARRAY_BUFFER, it.a = gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, corners, gl.STATIC_DRAW)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, it.b = gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, faces, gl.STATIC_DRAW)
    for (let i = 0; i < 3; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 3, gl.FLOAT, false, FLOATS * 4, i * 12) }
    gl.bindVertexArray(null)
    return it
  }
  /** The whole aircraft seen from very far away in one direction, in its own places. */
  const flat = towards => {
    const f = unit(towards), r = unit(cross(Math.abs(f[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0], f)), u = cross(f, r), c = [0, 0, 2.5], k = 1 / REACH
    return [r[0] * k, u[0] * k, -f[0] * k, 0, r[1] * k, u[1] * k, -f[1] * k, 0, r[2] * k, u[2] * k, -f[2] * k, 0, -dot(r, c) * k, -dot(u, c) * k, dot(f, c) * k, 1]
  }
  const drawDepth = (into, lens, flex, shape) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, into.frame); gl.viewport(0, 0, into.size, into.size)
    gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.clear(gl.DEPTH_BUFFER_BIT)
    depth.use().set({ lens, flex }); gl.bindVertexArray(shape.list); gl.drawElements(gl.TRIANGLES, shape.count, gl.UNSIGNED_INT, 0); gl.bindVertexArray(null)
  }
  /** Builds the aircraft and works out how much of the sky each corner sees, as soon as the shaders are there. */
  const make = function* () {
    for (const detail of details) { shapes.push(yield* shapeOf(detail)) }
    for (const shape of shapes) {
      const grid = [WIDE, Math.ceil(shape.points / WIDE)], sum = target(gl, ['rgba16f'], { near: true }).size(...grid)
      sum.bind(); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT)
      for (let i = 0; i < SEEN; i++) {
        const y = 1 - (i + 0.5) / SEEN * 2, a = i * 2.3999632, s = Math.sqrt(1 - y * y), towards = [Math.cos(a) * s, y, Math.sin(a) * s], lens = flat(towards)
        drawDepth(small, lens, 0, shapes[Math.min(1, shapes.length - 1)])
        sum.bind(); gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE)
        look.use().set({ lens, towards, grid, depth: small.depth, flex: 0 }); gl.bindVertexArray(shape.list); gl.drawArrays(gl.POINTS, 0, shape.points); gl.bindVertexArray(null)
      }
      gl.disable(gl.BLEND)
      shape.open = sum.textures[0]; yield
    }
    gl.deleteFramebuffer(small.frame); small.depth.drop(); look.forget()
  }

  /** Where an aircraft is and how it lies in the air: it gives way a little, never in the same rhythm. */
  const lie = (flight, time) => {
    const { position, forward, turning = 0, speed = 236, seed = 1 } = flight, t = time + seed * 31.7
    const bank = Math.atan(turning * speed * speed / 9.81) + 0.006 * Math.sin(t * 0.61) + 0.004 * Math.sin(t * 1.07 + 2), pitch = 0.032 + 0.0025 * Math.sin(t * 0.47 + 1)
    const a = unit(forward), r0 = unit(cross(a, [0, 1, 0])), u0 = cross(r0, a)
    const ahead = add(times(a, Math.cos(pitch)), u0, Math.sin(pitch)), u1 = cross(r0, ahead)
    const right = add(times(r0, Math.cos(bank)), u1, -Math.sin(bank)), over = cross(right, ahead)
    return { turn: [...right, ...over, ...times(ahead, -1)], flex: 0.12 * Math.sin(t * 2.3) * (0.6 + 0.4 * Math.sin(t * 0.37)) + 0.05 * Math.sin(t * 5.1), position }
  }
  const place = (turn, p) => [0, 1, 2].map(i => turn[i] * p[0] + turn[i + 3] * p[1] + turn[i + 6] * p[2])
  const flashes = (time, seed) => {
    const t = (time + seed * 0.37) % 1.25, u = (time + seed * 0.37 + 0.6) % 1.1, pulse = (x, at, wide) => Math.exp(-(((x - at) / wide) ** 2))
    return { strobe: pulse(t, 0.1, 0.028) + pulse(t, 0.26, 0.028), beacon: pulse(u, 0.4, 0.07) }
  }

  return {
    lie, flashes, make,
    /** How the aircraft's own lights fall on its trail at this moment. */
    glow(frame, flight) {
      const { turn } = lie(flight, frame.time), { strobe, beacon } = flashes(frame.time, flight.seed ?? 1), stand = less(flight.position, frame.camera.position), k = frame.night
      return { places: [LIGHTS.port, LIGHTS.starboard, LIGHTS.below].map(p => add(stand, place(turn, p))), lights: [[60, 61, 64], [60, 61, 64], [16, 1.2, 0.6]].map((c, i) => c.map(v => v * k * (i < 2 ? strobe : beacon) * ownLight(frame))) }
    },
    /** Draws the aircraft of these flights into what is bound, with depth. The caller's viewport is put back. */
    draw(frame, flights, into) {
      const lens = multiply(frame.projection, turned(frame.view)), pixel = 2 / frame.projection[5] / frame.size[1], eye = frame.camera.position
      const lit = frame.key, values = air.values(frame)
      for (const flight of flights) {
        if (flight.unseen) continue
        const stand = less(flight.position, eye), far = long(stand), tall = 61 / (far * pixel)
        if (tall < 3) continue
        const { turn, flex } = lie(flight, frame.time), shape = shapes[tall > 260 ? 0 : tall > 60 ? Math.min(1, shapes.length - 1) : shapes.length - 1]
        const own = [0, 1, 2].map(i => turn[i * 3] * lit.towards[0] + turn[i * 3 + 1] * lit.towards[1] + turn[i * 3 + 2] * lit.towards[2]), sunLens = flat(own)
        drawDepth(shadow, sunLens, flex, shape)
        into(); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.CULL_FACE)
        gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
        const { strobe, beacon } = flashes(frame.time, flight.seed ?? 1), dark = frame.night, over = turn.slice(3, 6)
        body.use().set({
          ...values, lens, sunLens, turn, stand, flex, open_: shape.open, shade: shadow.depth, eye, towards: lit.towards, over,
          streak: TEAL.flatMap(linear), ground: linear(GROUND), night: dark, cabin: 0.05 * dark, seed: flight.seed ?? 1, spin: (frame.time * 40) % (2 * Math.PI), brightest: 40, lamps: ownLight(frame), beam: [beacon * 0.5 * mix(4, 1, dark), strobe * 0.35 * mix(4, 1, dark), 0].map(v => v * ownLight(frame)),
        })
        gl.bindVertexArray(shape.list); gl.drawElements(gl.TRIANGLES, shape.count, gl.UNSIGNED_INT, 0); gl.bindVertexArray(null)
      }
      gl.disable(gl.BLEND); into()
    },
    /** Lights, and aircraft that are only points. Light is added to what is bound; the depth of that hides what is behind the wings. */
    shine(frame, flights) {
      const lens = multiply(frame.projection, turned(frame.view)), pixel = 2 / frame.projection[5] / frame.size[1], eye = frame.camera.position, spots = [], bright = []
      const lit = frame.key
      for (const flight of flights) {
        if (flight.unseen) continue
        const stand = less(flight.position, eye), far = long(stand), tall = 61 / (far * pixel), { turn } = lie(flight, frame.time), { strobe, beacon } = flashes(frame.time, flight.seed ?? 1), n = frame.night
        const put = (p, colour, size) => { spots.push(...add(stand, place(turn, p))); bright.push(...colour, size) }, to = unit(times(stand, -1)), own = [0, 1, 2].map(i => turn[i * 3] * to[0] + turn[i * 3 + 1] * to[1] + turn[i * 3 + 2] * to[2])
        // seen from the side that each of them shines to: port to the left and ahead, starboard to the right, white behind
        const ahead = -own[2], port = smooth(-0.4, -0.25, ahead) * smooth(0.06, -0.06, own[0]), star = smooth(-0.4, -0.25, ahead) * smooth(-0.06, 0.06, own[0]), behind = smooth(0.2, 0.45, -ahead), k = mix(1.2, 0.9, n) * ownLight(frame)
        put(LIGHTS.port, [3 * port * k, 0.12 * port * k, 0.06 * port * k], 0.16); put(LIGHTS.starboard, [0.1 * star * k, 2.4 * star * k, 0.7 * star * k], 0.16); put(LIGHTS.tail, [2 * behind * k, 1.9 * behind * k, 1.7 * behind * k], 0.12)
        const o = ownLight(frame), s = strobe * mix(60, 34, n) * o, b = beacon * mix(16, 9, n) * o
        put(LIGHTS.port, [s, s, s * 1.04], 0.15); put(LIGHTS.starboard, [s, s, s * 1.04], 0.15); put(LIGHTS.above, [b, b * 0.06, b * 0.03], 0.16); put(LIGHTS.below, [b, b * 0.06, b * 0.03], 0.16)
        // far away the whole aircraft is a point as bright as its skin is on average
        const away = smooth(6, 3, tall), white = lit.light.map(v => v * frame.camera.exposure * (0.16 + 0.1 * Math.max(0, dot(lit.towards, to))) * away * 0.9)
        put([0, 0, 0], white, 5.2)
      }
      gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE); gl.enable(gl.DEPTH_TEST); gl.depthMask(false)
      for (let i = 0; i < bright.length / 4; i += 8) {
        const n = Math.min(8, bright.length / 4 - i), pad = (list, size) => [...list, ...new Array(8 * size - list.length).fill(0)]
        shine.use().set({ lens, spot: pad(spots.slice(i * 3, (i + n) * 3), 3), bright: pad(bright.slice(i * 4, (i + n) * 4), 4), grid: frame.size, pixel, halo: 1 }); gl.drawArrays(gl.TRIANGLES, 0, 6 * n)
      }
      gl.disable(gl.BLEND); gl.depthMask(true); gl.disable(gl.DEPTH_TEST)
    },
    forget() { for (const s of shapes) { gl.deleteVertexArray(s.list); gl.deleteBuffer(s.a); gl.deleteBuffer(s.b); s.open.drop() } shadow.depth.drop(); gl.deleteFramebuffer(shadow.frame); depth.forget(); body.forget(); shine.forget() },
  }
}
