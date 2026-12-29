// The sea: waves that are sums of many small ones and repeat without a seam, the sky and the sun in them, foam at the shore.
import { WHOLE, into, program, texture, whole } from '../../gl.js'

const TILES = [2311, 523, 101, 23]

// Each texel adds up waves whose lengths fit the tile. Besides the slope, its square is kept, so that when far waves
// melt into one pixel the sea stays as rough as it was (after Bruneton, Neyret, Holzschuch, 2010, and LEAN mapping).
const WAVES = `in vec2 uv; layout(location = 0) out vec4 o;
uniform vec4 list[48]; uniform float height;
void main() {
  vec2 s = vec2(0.); float h = 0., crest = 0.;
  for (int i = 0; i < 48; i++) {
    vec4 w = list[i]; float a = 6.2831853 * dot(uv, w.xy) + w.w, k = length(w.xy);
    float c = cos(a), q = sin(a); s += w.z * w.xy / k * c; h += w.z * q; crest += w.z * q;
  }
  o = vec4(s, dot(s, s), smoothstep(2.6, 3.6, crest / height));
}`

export const WATER = `
/** Slope of the sea at a place, the slopes that are too small to see from here as a spread, and foam on the crests. */
void sea(vec2 p, vec4 strong, out vec2 slope, out vec2 spread, out float foam) {
  slope = vec2(0.); spread = vec2(0.); foam = 0.; vec2 push = textureLod(grain, p / 4200., 4.6).rg - .5; // small tiles lie a little crooked, so that nobody sees that they repeat
  for (int i = 0; i < 4; i++) {
    float turn = float(i) * .7, c = cos(turn), s = sin(turn), k = strong[i]; mat2 m = mat2(c, s, -s, c); vec4 a = texture(waves, vec3(m * p / waveSize[i] + push * (i == 3 ? 1.6 : i == 2 ? .4 : .1), float(i)));
    slope += k * a.xy * m; spread += k * k * .5 * max(a.z - dot(a.xy, a.xy), 0.); if (i == 2) foam = a.w * k * k;
  }
}
/** Sunlight on water is made of single flashes: each patch of water sends one now and then. How many of them share a pixel says how evenly it shines. */
float glitter(vec2 p, float size, float dense) {
  float level = log2(max(size * 1.4, .06)), low = floor(level), f = level - low, sum = 0.;
  for (int i = 0; i < 2; i++) {
    float cell = exp2(low + float(i)); vec2 c = floor(p / cell); uint h = dice2(ivec2(c) + ivec2(int(low) + i) * 7919); float a = unit(h), b = unit(again(h)), wave = .5 + .5 * cos(6.2832 * (seaTime * (.7 + 1.1 * a) + b));
    float flash = pow(max(wave, 0.), 14.) / .1445, even = 1. / (1. + dense * cell * cell); sum += (i == 0 ? 1. - f : f) * mix(1., flash, even);
  }
  return sum;
}
uniform vec4 calmAt; // the harbour: no wave breaks there
vec3 water(vec3 at, vec3 v, float out_, float size, float across, float lived) {
  out_ = max(out_, 0.); vec2 p = at.xz; float open = smoothstep(0., 2600., out_), calm = smoothstep(0., 200., out_);
  // Gusts, and the lanes that a wind draws on the sea for miles: rough ones and smooth ones side by side
  vec2 lane = vec2(dot(p, vec2(.8645, .5026)), dot(p, vec2(-.5026, .8645))); vec4 wide_ = texture(grain, p / 11000. + .13);
  float gust = texture(grain, p / 5300. + seaTime * vec2(.0006, .0003)).r * .34 + texture(grain, p / 1500. + seaTime * vec2(.0023, .0011)).g * .2 + texture(grain, lane / vec2(17000., 1900.) + (wide_.rg - .5) * .5).b * .26 + texture(grain, lane / vec2(5200., 430.) + seaTime * vec2(.0009, 0.)).r * .2, wind = mix(.42, 1., calm) * mix(.60, 1.24, smoothstep(.34, .66, gust));
  vec2 slope, spread; float caps; float still = mix(1., .4, smoothstep(4., 12., size)); // from high up, waves of one tile would show that it repeats: they become roughness
  sea(p, vec4(open, (.25 + .75 * open) * still, mix(.35, .95, open), 1.) * wind, slope, spread, caps); spread += .0014 * wind + 2e-5 + .0022 * (1. - still * still) * open * wind * wind;
  vec3 n = normalize(vec3(-slope.x, 1., -slope.y)), e = -v; float facing = max(dot(n, e), .02), sigma = sqrt((spread.x + spread.y) * .5);
  // What a rough sea mirrors: less than a smooth one when seen flat, and a higher part of the sky
  float mirror = .02 + .98 * pow(max(1. - facing, 0.), 5. * exp(-2.69 * sigma)) / (1. + 22.7 * pow(sigma, 1.5));
  vec3 r = reflect(v, n); r.y = abs(r.y) + sigma * .9 * (1. - clamp(e.y, 0., 1.)); r = normalize(r);
  vec3 sky = mirrored(r, sigma), sun = sunAt(at) + (sunTo.y < -.02 ? moonAt(at) : vec3(0.)), to = sunTo.y < -.02 ? moonTo : sunTo; float dark = shadeAt(at);
  vec3 half_ = normalize(to + e); vec2 want = -half_.xz / max(half_.y, .02) - slope, dev = max(spread, 1e-5);
  float chance = exp(-.5 * (want.x * want.x / dev.x + want.y * want.y / dev.y)) / (6.2832 * sqrt(dev.x * dev.y)), f = .02 + .98 * pow(max(1. - max(dot(half_, e), 0.), 0.), 5.);
  vec3 glint = sun * dark * f * chance / (4. * pow(max(half_.y, .02), 4.) * max(e.y, sigma * .35 + .02)); if (chance > .001) glint *= glitter(p, across, chance * .35);
  // Light that went into the water and came back, and foam
  float deep = 1. - exp(-out_ / 95.); vec3 light_ = (sun * max(to.y, 0.) * dark + skyAt(at, vec3(0., 1., 0.))) / PI;
  // From sand through green to the blue of deep water, the farther out the more, but never in one even line
  float shelf = out_ * mix(.45, 1.9, smoothstep(.32, .68, wide_.g)) + 500. * (wide_.b - .5);
  vec3 tint = mix(mix(vec3(.0125, .0430, .0420), vec3(.0068, .0265, .0345), smoothstep(150., 900., shelf)), vec3(.0036, .0142, .0262), smoothstep(700., 3600., shelf));
  vec3 body = mix(vec3(.050, .086, .070), tint * mix(.74, 1.34, smoothstep(.3, .7, wide_.r)), deep) * light_ * .9;
  vec4 g = texture(grain, p / 31.), g2 = texture(grain, p / 7.3); float reach = out_ + 9. * (texture(grain, p / 140.).g - .5) + 2. * (g.r - .5);
  float train = reach / 13. + seaTime * .21, crest = fract(train), breaker = smoothstep(.0, .12, crest) * smoothstep(.55, .12, crest) * smoothstep(34., 9., reach) * smoothstep(-1., 2., out_), swash = smoothstep(3.2 + 1.6 * sin(seaTime * .9 + p.x * .05), .4, reach);
  if (out_ < 60.) { // only the open sea breaks on the shore, not the still water of a bay
    float w; int l = mapFor(p, 2, w); vec2 off = vec2(textureLod(facts, onMap(l, p + vec2(150., 0.)), 0.).x - textureLod(facts, onMap(l, p - vec2(150., 0.)), 0.).x, textureLod(facts, onMap(l, p + vec2(0., 150.)), 0.).x - textureLod(facts, onMap(l, p - vec2(0., 150.)), 0.).x);
    float bold = smoothstep(500., 1500., -textureLod(facts, onMap(3, p - normalize(off + 1e-4) * 1500.), 0.).x) * smoothstep(calmAt.z * .8, calmAt.z, distance(p, calmAt.xy)); breaker *= .06 + .94 * bold; swash *= .25 + .75 * bold;
  }
  float lace = smoothstep(.62, .42, g2.g + .4 * (g.g - .5)), foam = mix(max(breaker * lace, swash * (.55 + .45 * lace)), (breaker * .5 + swash) * .5, smoothstep(2.5, 8., size)) * (1. - smoothstep(.05, .3, lived));
  foam = clamp(foam + caps * open * open * smoothstep(.3, .6, g2.r), 0., 1.);
  return mix(body * (1. - mirror) + sky * mirror + glint, vec3(.6) * light_, foam);
}
`

export class Water {
  constructor(gl, n = 256) {
    this.gl = gl
    this.program = program(gl, WHOLE, WAVES, 'waves')
    this.one = texture(gl, { width: n, deep: 4, format: 'rgba16f', levels: true, repeat: true, sharp: 4 })
    // Waves of a fresh breeze: from the swell of 300 m down to ripples of 20 cm
    const wind = [0.86, 0.5], roll = (() => { let s = 77; return () => { s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b1 | 0; return ((s ^ (s >>> 12)) >>> 0) / 4294967296 } })()
    this.lists = TILES.map((tile, t) => {
      const list = [], low = [6, 6, 6, 6][t], high = [24, 28, 32, 80][t]
      while (list.length < 48) {
        const k = low * (high / low) ** roll(), a = (roll() + roll() + roll() - 1.5) * (t > 1 ? 2.5 : 1.9) + Math.atan2(wind[1], wind[0]) - t * 0.7, x = Math.round(Math.cos(a) * k), y = Math.round(Math.sin(a) * k)
        if (!x && !y) continue
        const long = tile / Math.hypot(x, y), g = 9.81 * 6.2831853 / long
        list.push([x, y, 0, roll() * 6.2831853, Math.sqrt(g + 7.3e-5 * (6.2831853 / long) ** 3), long])
      }
      const steep = [0.0005, 0.0045, 0.0105, 0.0145][t] // the variance of slope that this tile brings
      const strong = list.map(() => Math.sqrt(-Math.log(roll() * 0.98 + 0.01))), all = strong.reduce((sum, a) => sum + a * a / 2, 0); list.forEach((w, i) => { w[2] = strong[i] * Math.sqrt(steep / all) })
      list.height = Math.sqrt(steep)
      return list
    })
    this.size = TILES
  }
  /** `live`: two of the four in every frame, the other two in the next. */
  ready(time, live = false) {
    const { gl } = this, data = new Float32Array(48 * 4)
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND)
    this.program.use()
    this.turn = live ? 1 - (this.turn ?? 1) : 1
    for (let t = live ? this.turn : 0; t < 4; t += live ? 2 : 1) {
      this.lists[t].forEach((w, i) => { data[i * 4] = w[0]; data[i * 4 + 1] = w[1]; data[i * 4 + 2] = w[2]; data[i * 4 + 3] = (w[3] - w[4] * time) % 6.2831853 })
      into(gl, this.one, t)
      gl.uniform4fv(this.program.at('list'), data); gl.uniform1f(this.program.at('height'), this.lists[t].height); whole(gl)
    }
    this.one.mips()
  }
  values(time) { return { waves: this.one, waveSize: this.size, seaTime: time } }
}
