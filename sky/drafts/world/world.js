// The world below: land, sea and a small harbour town, for any engine that draws with WebGL 2.
//
//   const world = new World(gl, { air, step, seed })   air: { source, values(frame) }, see README.md
//   await world.ready
//   world.draw(frame, target)
import { Ground } from './draw/ground.js'
import { WATER, Water } from './draw/water.js'
import { MAPS } from './draw/common.js'
import { WHOLE, into, matrix, program, texture, whole } from './draw/gl.js'
import { DICE, EARTH, FIELDS, MAP } from './draw/common.js'

const LEAN = `in vec2 spot; out vec4 o; uniform highp sampler2DArray heights; uniform float cell; uniform int level;
float h(ivec2 p) { return texelFetch(heights, ivec3(clamp(p, ivec2(0), textureSize(heights, 0).xy - 1), level), 0).r; }
void main() { ivec2 p = ivec2(gl_FragCoord.xy); o = vec4(h(p + ivec2(1, 0)) - h(p - ivec2(1, 0)), h(p + ivec2(0, 1)) - h(p - ivec2(0, 1)), 0., 1.) / (2. * cell); }`

// How high above the ground the shadow of the land reaches: below 0 the sun is there, and the number says how clearly
const SHADE = `in vec2 spot; out vec4 o; ${MAP} uniform vec3 sunTo; uniform int level;
void main() {
  vec2 p = mapAt[level].xy + (gl_FragCoord.xy / vec2(textureSize(shadeSize, 0)) * mapAt[level].w - .5) * mapAt[level].z; float h = heightOn(level, p), most = -1e3, flat_ = length(sunTo.xz); vec2 d = sunTo.xz / flat_; float rise = max(sunTo.y, .004) / flat_;
  float t = mapAt[level].z * 1.5;
  for (int i = 0; i < 48; i++) { vec2 at = p + d * t; float w; int l = mapFor(at, level, w); float up = heightOn(l, at) + t * t / 12742e3 * -1. - h - t * rise; most = max(most, up); t = t * 1.11 + mapAt[level].z * .8; if (t * rise > 1900.) break; }
  o = vec4(most, 0., 0., 1.);
}`

export class World {
  constructor(gl, { air, step = 3, seed = 7, make = null } = {}) {
    Object.assign(this, { gl, air, step, seed, frames: {} })
    for (const name of ['EXT_color_buffer_float', 'EXT_color_buffer_half_float', 'OES_texture_float_linear', 'EXT_float_blend']) gl.getExtension(name)
    this.water = new Water(gl)
    this.ground = new Ground(gl, air.source, WATER)
    this.leanProgram = program(gl, WHOLE, LEAN, 'lean')
    this.shadeProgram = program(gl, WHOLE, SHADE.replace('uniform int level;', 'uniform int level; uniform highp sampler2D shadeSize;'), 'shade')
    this.took = {}
    this.ready = this.build(make)
  }

  async build(make) {
    const { gl } = this, start = performance.now()
    const land = this.land = await (make ? make(this.seed) : inWorker(this.seed)), n = land.maps[0].n
    this.took.make = performance.now() - start
    this.mapAt = new Float32Array(land.maps.flatMap(m => [m.x0, m.z0, m.cell, m.n]))
    this.heights = texture(gl, { width: n, deep: MAPS, format: 'r32f', near: true })
    this.facts = texture(gl, { width: n, deep: MAPS, format: 'rgba16f' })
    this.slopes = texture(gl, { width: n, deep: MAPS, format: 'rg16f', levels: true, sharp: 8 })
    this.shades = texture(gl, { width: 512, deep: MAPS, format: 'r16f' })
    this.shadeSize = { target: gl.TEXTURE_2D, ...texture(gl, { width: 512, height: 512, format: 'r8' }) }
    let longest = 0
    for (const [i, m] of land.maps.entries()) {
      const at = performance.now(), mixed = new Float32Array(n * n * 4)
      for (let k = 0; k < n * n; k++) { mixed[k * 4] = Math.max(-3e4, Math.min(3e4, m.water[k])); mixed[k * 4 + 1] = m.paved[k]; mixed[k * 4 + 2] = m.lived[k]; mixed[k * 4 + 3] = m.lit[k] }
      this.heights.layer(i, m.height); this.facts.layer(i, mixed)
      into(gl, this.frames, this.slopes, i); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND)
      this.leanProgram.use().set({ heights: this.heights, cell: m.cell }); gl.uniform1i(this.leanProgram.at('level'), i); whole(gl)
      longest = Math.max(longest, performance.now() - at)
      if (!make) await new Promise(done => setTimeout(done, 0))
    }
    this.slopes.mips()
    this.grain = grain(gl); this.crowns = crowns(gl, this.frames)
    this.took.longest = longest; this.took.whole = performance.now() - start
  }

  shadow(frame) {
    const { gl } = this, s = frame.sun.towards
    if (this.shadeFor && Math.hypot(s[0] - this.shadeFor[0], s[1] - this.shadeFor[1], s[2] - this.shadeFor[2]) < 0.0008) return
    this.shadeFor = [...s]
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND)
    for (let i = 0; i < MAPS; i++) { into(gl, this.frames, this.shades, i); this.shadeProgram.use().set({ heights: this.heights, mapAt: this.mapAt, sunTo: s, shadeSize: this.shadeSize }); gl.uniform1i(this.shadeProgram.at('level'), i); whole(gl) }
  }

  /** Height of the ground, as the picture has it. */
  heightAt(x, z) {
    for (const m of this.land.maps) {
      const u = (x - m.x0) / m.cell, v = (z - m.z0) / m.cell
      if (u < m.n * 0.1 || v < m.n * 0.1 || u > m.n * 0.9 || v > m.n * 0.9) continue
      const i = Math.floor(u), j = Math.floor(v), s = u - i, t = v - j, k = j * m.n + i, h = m.height
      return (h[k] * (1 - s) + h[k + 1] * s) * (1 - t) + (h[k + m.n] * (1 - s) + h[k + m.n + 1] * s) * t
    }
    return 0
  }

  prepare(frame) { this.water.ready(frame.time); this.shadow(frame) }

  draw(frame) {
    const { gl } = this, turn = matrix.times(frame.projection, matrix.turnOnly(frame.view)), eye = frame.camera.position
    const planes = planesOf(turn), lift = Math.max(eye[1] - this.heightAt(eye[0], eye[2]), 0)
    const tiles = this.ground.choose(frame, planes, [1.4, 1.8, 2.4, 3][this.step], lift)
    const shared = { ...this.air.values(frame), turn, lift, eye, mapAt: this.mapAt, heights: this.heights, facts: this.facts, slopes: this.slopes, shades: this.shades, grain: this.grain, crowns: this.crowns, lampLight: frame.night * 0.0035 * frame.camera.exposure }
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND); gl.enable(gl.CULL_FACE)
    this.ground.draw({ ...shared, ...this.water.values(frame.time), taps: [1, 2, 4, 6][this.step] }, tiles)
    gl.disable(gl.CULL_FACE)
    this.counted = { tiles: tiles.length / 4 }
  }
}

function planesOf(m) {
  const row = i => [m[i], m[4 + i], m[8 + i], m[12 + i]], w = row(3), out = []
  for (const i of [0, 1]) for (const s of [1, -1]) { const r = row(i); out.push([w[0] + s * r[0], w[1] + s * r[1], w[2] + s * r[2]]) }
  return out
}

/** Soft noise in four channels, for soil, grass and everything that must not be one flat colour. */
function grain(gl) {
  const n = 512, data = new Uint8Array(n * n * 4), h = (i, j, s) => { let v = Math.imul(i + s * 131, 374761393) ^ Math.imul(j + s * 17, 668265263); v = Math.imul(v ^ (v >>> 13), 1274126177); return ((v ^ (v >>> 16)) >>> 0) / 4294967296 }
  for (let c = 0; c < 4; c++) {
    const sum = new Float32Array(n * n); let whole_ = 0
    for (let o = [4, 8, 16, 6][c], size = 1; o <= 256; o *= 2, size *= 0.56) {
      whole_ += size
      for (let y = 0; y < n; y++) { const v = y / n * o, j = Math.floor(v), t = v - j, b = t * t * (3 - 2 * t); for (let x = 0; x < n; x++) { const u = x / n * o, i = Math.floor(u), s = u - i, a = s * s * (3 - 2 * s), i2 = (i + 1) % o, j2 = (j + 1) % o; sum[y * n + x] += size * ((h(i, j, o + c) * (1 - a) + h(i2, j, o + c) * a) * (1 - b) + (h(i, j2, o + c) * (1 - a) + h(i2, j2, o + c) * a) * b) } }
    }
    for (let k = 0; k < n * n; k++) data[k * 4 + c] = Math.max(0, Math.min(255, ((sum[k] / whole_ - 0.5) * 1.7 + 0.5) * 255))
  }
  const t = texture(gl, { width: n, format: 'rgba8', data, levels: true, repeat: true, sharp: 4 })
  t.mips()
  return t
}

/** The roof of a wood from above: crowns beside crowns. Slopes in x and y, height, and a number for each tree. */
function crowns(gl, frames) {
  const t = texture(gl, { width: 1024, format: 'rgba8', levels: true, repeat: true, sharp: 4 }), CELLS = 20
  const p = program(gl, WHOLE, `in vec2 spot; out vec4 o; ${DICE}
  vec2 tree(vec2 p) { // height, number
    ivec2 c = ivec2(floor(p)); float best = 0., name = 0.;
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      ivec2 q = c + ivec2(i, j), m = (q % ${CELLS} + ${CELLS}) % ${CELLS}; uint h = dice2(m); vec2 at = vec2(q) + .5 + .8 * (vec2(unit(h), unit(again(h))) - .5);
      float size = .55 + .35 * unit(again(h + 5u)), a = atan(p.y - at.y, p.x - at.x), d = length(p - at) / size; d *= 1. + .10 * sin(a * 5. + unit(h) * 6.3) + .07 * sin(a * 11. + unit(h) * 20.);
      float v = sqrt(max(1. - d * d, 0.)) * (.7 + .3 * unit(again(h + 9u))); if (v > best) { best = v; name = unit(again(h + 2u)); }
    }
    return vec2(best, name);
  }
  float leaves(vec2 p) { float s = 0.; for (int o = 0; o < 3; o++) { float f = ${CELLS}. * float(5 << o); vec2 q = p / ${CELLS}. * f, i = floor(q), r = q - i; r = r * r * (3. - 2. * r); ivec2 a = ivec2(i), m = ivec2(int(f)); 
    s += (mix(mix(unit(dice2(a % m)), unit(dice2((a + ivec2(1, 0)) % m)), r.x), mix(unit(dice2((a + ivec2(0, 1)) % m)), unit(dice2((a + 1) % m)), r.x), r.y) - .5) / float(1 << o); } return s; }
  float high(vec2 p) { return tree(p).x + .16 * leaves(p); }
  void main() { vec2 p = spot * ${CELLS}.; float e = ${CELLS}. / 1024.; vec2 t = tree(p); float h = high(p);
    vec2 s = vec2(high(p + vec2(e, 0.)) - high(p - vec2(e, 0.)), high(p + vec2(0., e)) - high(p - vec2(0., e))) / (2. * e); o = vec4(clamp(-s * .28 + .5, 0., 1.), clamp(h, 0., 1.), t.y); }`, 'crowns')
  into(gl, frames, t); gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); p.use(); whole(gl)
  t.mips()
  return t
}

function inWorker(seed) {
  return new Promise((done, fail) => {
    const worker = new Worker(new URL('./make/worker.js', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }) => { done(data); worker.terminate() }
    worker.onerror = event => { fail(new Error(event.message)); worker.terminate() }
    worker.postMessage({ seed })
  })
}
