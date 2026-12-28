// The world below: land, sea and a small harbour town, for any engine that draws with WebGL 2.
//
//   const world = new World(gl, { air, step, seed })   air: { source, values(frame) }, see README.md
//   await world.ready
//   world.draw(frame, target)
import { Ground } from './draw/ground.js'
import { WATER, Water } from './draw/water.js'
import { MAPS } from './draw/common.js'
import { WHOLE, allLinked, into, matrix, program, texture, whole } from './draw/gl.js'
import { DICE, FIELDS, LANDUSE, MAP, USEFUL } from './draw/common.js'
import { Houses } from './draw/houses.js'
import { Trees } from './draw/trees.js'
import { Solid, Things } from './draw/solid.js'
import { Traffic, Wakes, buildSolids, buildThings } from './draw/harbour.js'
import { buildHome, eveningPicture } from './draw/home.js'
import { Lights } from './draw/lights.js'
import { Grass } from './draw/grass.js'
import { smooth } from './make/noise.js'

const LEAN = `in vec2 spot; out vec4 o; uniform highp sampler2DArray heights; uniform float cell; uniform int level;
float h(ivec2 p) { return texelFetch(heights, ivec3(clamp(p, ivec2(0), textureSize(heights, 0).xy - 1), level), 0).r; }
void main() { ivec2 p = ivec2(gl_FragCoord.xy); o = vec4(h(p + ivec2(1, 0)) - h(p - ivec2(1, 0)), h(p + ivec2(0, 1)) - h(p - ivec2(0, 1)), 0., 1.) / (2. * cell); }`

const USE = `in vec2 spot; out vec4 o; ${MAP} ${DICE} ${FIELDS} ${USEFUL} uniform int level;
void main() { o = usefulFor(fieldAt(mapAt[level].xy + (gl_FragCoord.xy - .5) * mapAt[level].z)); }`

// What stands on the ground: houses from the map, woods where the fields say so. In steps of 12.5 cm.
const TOPS = `in vec2 spot; out vec4 o; ${MAP} ${DICE} ${FIELDS} ${LANDUSE} uniform highp sampler2D tall; uniform int level;
void main() {
  vec2 p = mapAt[level].xy + (gl_FragCoord.xy - .5) * mapAt[level].z; float h = texelFetch(tall, ivec2(gl_FragCoord.xy), 0).r; vec2 q = bend(p);
  Field f = fieldAt(q); Use u = useOf(f); vec4 fact = textureLod(facts, onMap(level, p), 0.);
  if (u.trees && fact.x > 2. && fact.y > 1. && fact.z < .3) { vec2 g = min(f.gap.xz, f.gap.yw); h = max(h, (9. + 3. * texture(grain, p / 83.).g) * smoothstep(0., mapAt[level].z * 1.5 + 2., min(g.x, g.y)) / 32.); }
  o = vec4(h);
}`

// How high above the ground the shadow of the land reaches: below 0 the sun is there, and the number says how clearly
const SHADE = `in vec2 spot; out vec4 o; ${MAP} uniform sampler2DArray tops; uniform vec3 sunTo; uniform int level;
float high(int l, vec2 p) { return heightOn(l, p) + textureLod(tops, onMap(l, p), 0.).r * 31.875; }
void main() {
  vec2 p = mapAt[level].xy + (spot * mapAt[level].w - .5) * mapAt[level].z, d = normalize(sunTo.xz + 1e-6); float h = heightOn(level, p), most = -1e3, rise = max(sunTo.y, .004) / max(length(sunTo.xz), 1e-3), t = mapAt[level].z * 1.2;
  for (int i = 0; i < 40; i++) { vec2 at = p + d * t; float w; int l = mapFor(at, level, w); most = max(most, high(l, at) - t * t / 12742e3 - h - t * rise); t = t * 1.13 + mapAt[level].z * .8; if (t * rise > 1700.) break; }
  o = vec4(most, 0., 0., 1.);
}`

export class World {
  constructor(gl, { air, step = 3, seed = 7, make = null, skip = [] } = {}) {
    Object.assign(this, { gl, air, step, seed, skip, frames: {} })
    for (const name of ['EXT_color_buffer_float', 'EXT_color_buffer_half_float', 'OES_texture_float_linear', 'EXT_float_blend']) gl.getExtension(name)
    this.water = new Water(gl)
    this.ground = new Ground(gl, air.source, WATER)
    this.leanProgram = program(gl, WHOLE, LEAN, 'lean')
    this.useProgram = program(gl, WHOLE, USE, 'use')
    this.topsProgram = program(gl, WHOLE, TOPS, 'tops')
    this.shadeProgram = program(gl, WHOLE, SHADE, 'shade')
    this.houses = new Houses(gl, air.source)
    this.trees = new Trees(gl, air.source)
    this.solid = new Solid(gl, air.source); this.things = new Things(gl, air.source); this.wakes = new Wakes(gl, air.source); this.lights = new Lights(gl, air.source, WATER)
    this.grass = new Grass(gl, air.source); this.screen = eveningPicture(gl)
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
    this.shades = texture(gl, { width: 1024, deep: MAPS, format: 'r16f' })
    this.tops = texture(gl, { width: n, deep: MAPS, format: 'r8' })
    this.grain = grain(gl)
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
    this.useful = texture(gl, { width: n, deep: MAPS, format: 'rgba8', near: true })
    for (let i = 1; i < MAPS; i++) { into(gl, this.frames, this.useful, i); this.useProgram.use().set(this.maps()); gl.uniform1i(this.useProgram.at('level'), i); whole(gl) }
    const tall = texture(gl, { width: n, format: 'r8' })
    for (const [i, m] of land.maps.entries()) {
      gl.bindTexture(gl.TEXTURE_2D, tall.texture); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, n, n, gl.RED, gl.UNSIGNED_BYTE, m.tall)
      into(gl, this.frames, this.tops, i); this.topsProgram.use().set({ ...this.maps(), tall }); gl.uniform1i(this.topsProgram.at('level'), i); whole(gl)
    }
    tall.drop()
    this.houses.set(land.houses); this.trees.set(land.trees)
    const wet = (x, z) => this.factAt('water', x, z), high = (x, z) => this.heightAt(x, z)
    const made = buildSolids(this.solid, land, high); this.beacon = made.lamp
    buildThings(this.things); this.traffic = new Traffic(land, wet, high, made.berths, [30, 60, 120, 170][this.step]); this.lights.set(land, wet)
    this.crowns = crowns(gl, this.frames)
    this.home = buildHome(this.solid, land.home)
    await this.paint(land)
    await allLinked(gl)
    this.took.longest = longest; this.took.whole = performance.now() - start
  }

  /** The picture of the land from above, in three widths, a piece at a time. */
  async paint(land) {
    const { gl } = this, n = [512, 1024, 2048, 2048][this.step], cells = [16, 64, 256], many = [2, 4, 5, 6][this.step], pieces = 4
    this.wideLand = texture(gl, { width: n, deep: 3, format: 'srgb8', levels: true, sharp: [2, 4, 8, 8][this.step] }); this.wideAt = new Float32Array(12)
    this.ground.wide.check?.()
    for (let i = 0; i < 3; i++) {
      const m = land.maps[Math.min(i + 2, 4)], long = cells[i] * 2048, x = m.x0 + (m.n - 1) * m.cell / 2 - long / 2, z = m.z0 + (m.n - 1) * m.cell / 2 - long / 2; this.wideAt.set([x, z, 1 / long, n], i * 4)
      for (let k = 0; k < pieces * pieces; k++) {
        const a = k % pieces, b = Math.floor(k / pieces)
        into(gl, this.frames, this.wideLand, i); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND)
        this.ground.wide.use().set({ ...this.maps(), crowns: this.crowns, houseRing: [0, 1], homeSpot: this.spot(), wide: [x, z, 1 / long, n], many, part: [a / pieces, b / pieces, (a + 1) / pieces, (b + 1) / pieces] }); gl.bindVertexArray(null); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
        if (k % 4 === 3) { gl.flush(); await new Promise(done => setTimeout(done, 0)) }
      }
    }
    this.wideLand.mips()
  }
  spot() { const { home } = this.land; return [home.x, home.z, Math.cos(home.yaw), Math.sin(home.yaw)] }

  maps() { return { useful: this.useful, mapAt: this.mapAt, heights: this.heights, facts: this.facts, slopes: this.slopes, grain: this.grain } }

  shadow(frame) {
    const { gl } = this, s = frame.sun.towards
    if (this.shadeFor && Math.hypot(s[0] - this.shadeFor[0], s[1] - this.shadeFor[1], s[2] - this.shadeFor[2]) < 0.0008) return
    this.shadeFor = [...s]
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND)
    for (let i = 0; i < MAPS; i++) { into(gl, this.frames, this.shades, i); this.shadeProgram.use().set({ heights: this.heights, mapAt: this.mapAt, tops: this.tops, sunTo: s }); gl.uniform1i(this.shadeProgram.at('level'), i); whole(gl) }
  }

  /** A place in the engine's metres: the earth is round, and the town, 26 km from the origin, already lies 54 m lower. */
  stand(x, z, above = 0, height = Math.max(this.heightAt(x, z), 0)) { return [x, fallAt(x, z) + height + above, z] }
  /** Height of the ground above the sea, as the picture has it. */
  heightAt(x, z) { return this.factAt('height', x, z) }
  factAt(name, x, z) {
    for (const m of this.land.maps) {
      const u = (x - m.x0) / m.cell, v = (z - m.z0) / m.cell
      if (u < m.n * 0.1 || v < m.n * 0.1 || u > m.n * 0.9 || v > m.n * 0.9) continue
      const i = Math.floor(u), j = Math.floor(v), s = u - i, t = v - j, k = j * m.n + i, h = m[name]
      return (h[k] * (1 - s) + h[k + 1] * s) * (1 - t) + (h[k + m.n] * (1 - s) + h[k + m.n + 1] * s) * t
    }
    return 0
  }

  prepare(frame) { if (!this.skip.includes('waves')) this.water.ready(frame.time); this.shadow(frame); this.trees.ready() }

  draw(frame) {
    const { gl } = this, turn = matrix.times(frame.projection, matrix.turnOnly(frame.view)), eye = frame.camera.position
    const planes = planesOf(turn), lift = Math.max(eye[1] - this.stand(eye[0], eye[2])[1], 0)
    const tiles = this.ground.choose(frame, planes, [1.4, 1.8, 2.2, 2.8][this.step], lift)
    const on = smooth(0.12, 0.5, frame.night), pixel = 2 * Math.tan(frame.camera.fov / 2) / frame.size[1], k = [0.5, 0.7, 1, 1][this.step] * 0.00087 / Math.max(pixel, 0.0006)
    const houseRing = [4200 * k, 5600 * k], treeRing = [900 * k, 4500 * k]
    const shared = { ...this.air.values(frame), ...this.maps(), turn, lift, eye, shades: this.shades, crowns: this.crowns, houseRing, treeRing, nearTree: [[24, 40], [40, 60], [60, 85], [75, 105]][this.step], lampLight: on * 0.0035 * frame.camera.exposure, homeAt: [this.home.window[0], this.home.window[1] + fallAt(this.home.window[0], this.home.window[2]), ...this.home.window.slice(2)], fall: fallAt(eye[0], eye[2]), homeLook: this.home.look, homeSpot: this.spot(), homeLight: smooth(0.02, 0.3, frame.night) * 0.028 * frame.camera.exposure, screen: this.screen, time: frame.time }
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND); gl.enable(gl.CULL_FACE)
    const has = name => !this.skip.includes(name)
    if (has('ground')) this.ground.draw({ ...shared, ...this.water.values(frame.time), taps: [1, 2, 3, 4][this.step], procedural: [3, 6, 12, 14][this.step], wideLand: this.wideLand, wideAt: this.wideAt }, tiles)
    gl.disable(gl.CULL_FACE)
    const houses = has('houses') && this.houses.draw(shared, planes, houseRing)
    const { lists, lamps, wakes } = this.traffic.at(frame.time, eye)
    if (has('solid')) { this.solid.draw(shared); this.things.draw(shared, lists) }
    const trees = has('trees') && this.trees.draw(shared, planes, treeRing)
    const grass = has('grass') && this.grass.draw(shared, planes, [0, 22, 38, 52][this.step])
    this.wakes.draw(shared, wakes)
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); this.solid.draw(shared, true); gl.disable(gl.BLEND)
    if (on > 0 && has('lights')) {
      const moving = []
      for (const [x, y, z, dx, dz, size] of lamps) { const ahead = ((eye[0] - x) * dx + (eye[2] - z) * dz) / (Math.hypot(eye[0] - x, eye[1] - y, eye[2] - z) || 1), front = smooth(-0.05, 0.5, ahead), back = smooth(0.05, -0.4, ahead); if (front > 0) moving.push(x, y, z, front * front * 5 * size, 1, 0.9, 0.76, 1); if (back > 0) moving.push(x - dx * 4.3, y, z - dz * 4.3, back * 0.3 * size, 1, 0.07, 0.03, 1) }
      const turn_ = (frame.time / 10) % 1, flash = Math.exp(-(((turn_ - 0.5) * 10) ** 2) * 3) + Math.exp(-(((turn_ - 0.62) * 10) ** 2) * 3); moving.push(...this.beacon, 0.3 + 26 * flash, 1, 0.92, 0.78, 0)
      this.lights.draw({ ...shared, ...this.water.values(frame.time) }, moving, [2 / frame.size[0], 2 / frame.size[1]], pixel)
    }
    this.counted = { tiles: tiles.length / 4, houses, trees, grass }
  }
}

const fallAt = (x, z) => { const r = x * x + z * z; return -r / (6371e3 + Math.sqrt(6371e3 ** 2 - r)) }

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
