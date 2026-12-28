// The sea: waves that are sums of many small ones and repeat without a seam, the sky and the sun in them, foam at the shore.
import { WHOLE, into, program, texture, whole } from './gl.js'

const TILES = [2311, 337, 61, 11.3], N = 256

// Each texel adds up waves whose lengths fit the tile. Besides the slope, its square is kept, so that when far waves
// melt into one pixel the sea stays as rough as it was (after Bruneton, Neyret, Holzschuch, 2010, and LEAN mapping).
const WAVES = `in vec2 spot; layout(location = 0) out vec4 o; layout(location = 1) out vec4 two;
uniform vec4 list[48]; uniform float time;
void main() {
  vec2 s = vec2(0.); float h = 0., crest = 0.;
  for (int i = 0; i < 48; i++) {
    vec4 w = list[i]; float a = 6.2831853 * dot(spot, w.xy) + w.w, k = length(w.xy);
    float c = cos(a), q = sin(a); s += w.z * w.xy / k * c; h += w.z * q; crest += w.z * q;
  }
  o = vec4(s, h, crest); two = vec4(s.x * s.x, s.y * s.y, s.x * s.y, 0.);
}`

export const WATER = `
/** Slope of the sea at a place, and the slopes that are too small to see from here, as a spread. */
void sea(vec2 p, float size, float wind, out vec2 slope, out vec3 spread, out float crest) {
  slope = vec2(0.); spread = vec3(0.); crest = 0.;
  for (int i = 0; i < 4; i++) {
    float turn = float(i) * .7, c = cos(turn), s = sin(turn); mat2 m = mat2(c, s, -s, c); vec2 at = m * p / waveSize[i];
    vec4 a = texture(waves, vec3(at, float(i))), b = texture(wavesTwo, vec3(at, float(i)));
    vec3 v = max(b.xyz - vec3(a.x * a.x, a.y * a.y, a.x * a.y), vec3(0., 0., -1.)); vec2 t = a.xy * m;
    slope += t; crest += a.w; spread += vec3(c * c * v.x + s * s * v.y + 2. * c * s * v.z, s * s * v.x + c * c * v.y - 2. * c * s * v.z, 0.);
  }
  slope *= wind; spread *= wind * wind;
}
vec3 water(vec3 at, vec3 v, float out_, vec2 foot, float size) {
  out_ = max(out_, 0.); vec2 p = at.xz; float calm = smoothstep(0., 260., out_);
  float gust = texture(grain, p / 5300. + seaTime * vec2(.0006, .0003)).r * .6 + texture(grain, p / 1500. + seaTime * vec2(.0023, .0011)).g * .4;
  float wind = mix(.35, 1., calm) * mix(.55, 1.35, smoothstep(.3, .72, gust));
  vec2 slope; vec3 spread; float crest; sea(p, size, wind, slope, spread, crest);
  spread.xy += .0016 * wind + 2e-5;
  vec3 n = normalize(vec3(-slope.x, 1., -slope.y)), e = -v; float facing = max(dot(n, e), .02), sigma = sqrt((spread.x + spread.y) * .5);
  // What a rough sea mirrors: less than a smooth one when seen flat, and a higher part of the sky
  float mirror = .02 + .98 * pow(1. - facing, 5. * exp(-2.69 * sigma)) / (1. + 22.7 * pow(sigma, 1.5));
  vec3 r = reflect(v, n); r.y = abs(r.y) + sigma * .9 * (1. - clamp(e.y, 0., 1.)); r = normalize(r);
  vec3 sky = skyIn(r), sun = sunAt(at) + (sunTo.y < -.02 ? moonAt(at) : vec3(0.));
  vec3 to = sunTo.y < -.02 ? moonTo : sunTo; float dark = shadeAt(at);
  vec3 half_ = normalize(to + e); vec2 want = -half_.xz / max(half_.y, .02) - slope; vec2 dev = max(spread.xy, 1e-5);
  float p_ = exp(-.5 * (want.x * want.x / dev.x + want.y * want.y / dev.y)) / (6.2832 * sqrt(dev.x * dev.y));
  float f = .02 + .98 * pow(1. - max(dot(half_, e), 0.), 5.);
  vec3 glint = sun * dark * f * p_ / (4. * pow(half_.y, 4.) * max(e.y, sigma * .35 + .02));
  // Light that went into the water and came back
  float deep = 1. - exp(-out_ / 95.); vec3 light_ = (sun * max(to.y, 0.) * dark + skyAt(at, vec3(0., 1., 0.))) / PI;
  vec3 body = mix(vec3(.052, .088, .072), vec3(.0045, .0165, .024), deep) * light_ * .9;
  vec3 c = body * (1. - mirror) + sky * mirror + glint;
  return c;
}
`

export class Water {
  constructor(gl) {
    this.gl = gl; this.frames = {}
    this.program = program(gl, WHOLE, WAVES, 'waves')
    const make = () => texture(gl, { width: N, deep: 4, format: 'rgba16f', levels: true, repeat: true, sharp: 4 })
    this.one = make(); this.two = make()
    // Waves of a fresh breeze: from the swell of 300 m down to ripples of 20 cm
    const wind = [0.86, 0.5], roll = (() => { let s = 77; return () => { s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b1 | 0; return ((s ^ (s >>> 12)) >>> 0) / 4294967296 } })()
    this.lists = TILES.map((tile, t) => {
      const list = [], low = [5, 4, 4, 3][t], high = [26, 30, 32, 44][t]
      while (list.length < 48) {
        const k = low * (high / low) ** roll(), a = (roll() + roll() + roll() - 1.5) * 1.5 + Math.atan2(wind[1], wind[0]) - t * 0.7, x = Math.round(Math.cos(a) * k), y = Math.round(Math.sin(a) * k)
        if (!x && !y) continue
        const long = tile / Math.hypot(x, y), g = 9.81 * 6.2831853 / long
        list.push([x, y, 0, roll() * 6.2831853, Math.sqrt(g + 7.3e-5 * (6.2831853 / long) ** 3), long])
      }
      const steep = [0.0011, 0.0062, 0.011, 0.0145][t] // the variance of slope that this tile brings
      for (const w of list) w[2] = Math.sqrt(steep * 2 / 48)
      return list
    })
    this.size = TILES
  }
  ready(time) {
    const { gl } = this, data = new Float32Array(48 * 4)
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND)
    this.program.use()
    for (let t = 0; t < 4; t++) {
      this.lists[t].forEach((w, i) => { data[i * 4] = w[0]; data[i * 4 + 1] = w[1]; data[i * 4 + 2] = w[2]; data[i * 4 + 3] = (w[3] - w[4] * time) % 6.2831853 })
      into(gl, this.frames, [this.one, this.two], t)
      gl.uniform4fv(this.program.at('list'), data); whole(gl)
    }
    into(gl, this.frames, [this.one])
    this.one.mips(); this.two.mips()
  }
  values(time) { return { waves: this.one, wavesTwo: this.two, waveSize: this.size, seaTime: time } }
}
