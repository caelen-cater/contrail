// The world below: land, sea and a small harbour town, for any engine that draws with WebGL 2.
//
//   const world = new World(gl, { air, step, seed })   air: { source, values(frame) }, see README.md
//   await world.ready
//   world.draw(frame, target)
import { Ground } from './draw/ground.js'
import { WATER, Water } from './draw/water.js'
import { allLinked, book, lost, WHOLE, into, program, texture, whole } from '../gl.js'
import { LAP, multiply, turned, wrap } from '../math.js'
import { DICE, FIELDS, LANDUSE, MAP, MAPS, USEFUL } from './draw/common.js'
import { Houses } from './draw/houses.js'
import { Trees } from './draw/trees.js'
import { Solid, Things } from './draw/solid.js'
import { Traffic, Wakes, buildSolids, buildThings } from './draw/harbour.js'
import { addHome, eveningPicture } from './draw/home.js'
import { Lights } from './draw/lights.js'
import { Grass } from './draw/grass.js'
import { smooth } from './make/noise.js'
import { unhalf } from './make/pack.js'

const LEAN = `in vec2 uv; out vec4 o; uniform highp sampler2DArray heights; uniform float cell; uniform int level;
float h(ivec2 p) { return texelFetch(heights, ivec3(clamp(p, ivec2(0), textureSize(heights, 0).xy - 1), level), 0).r; }
void main() { ivec2 p = ivec2(gl_FragCoord.xy); o = vec4(h(p + ivec2(1, 0)) - h(p - ivec2(1, 0)), h(p + ivec2(0, 1)) - h(p - ivec2(0, 1)), 0., 1.) / (2. * cell); }`

const USE = `in vec2 uv; out vec4 o; ${MAP} ${DICE} ${FIELDS} ${USEFUL} uniform int level;
void main() { o = usefulFor(fieldAt(mapAt[level].xy + (gl_FragCoord.xy - .5) * mapAt[level].z)); }`

// Where woods stand, for the mesh of the ground, which lifts itself to their crowns.
const WOODS = `in vec2 uv; out vec4 o; ${MAP} ${DICE} ${FIELDS} ${LANDUSE} uniform int level;
void main() {
  ivec2 i = ivec2(gl_FragCoord.xy); vec2 p = mapAt[level].xy + vec2(i) * mapAt[level].z; vec4 fact = texelFetch(facts, ivec3(i, level), 0); Field f = fieldAt(bend(p)); vec2 g = min(f.gap.xz, f.gap.yw);
  o = vec4(useOf(f).trees ? smoothstep(1., 9. + mapAt[level].z * .3, min(g.x, g.y)) * smoothstep(.12, 0., fact.z) * smoothstep(2., 10., fact.x) * smoothstep(1., 6., fact.y) : 0.);
}`

// The ground with what stands on it: houses from the map, woods where the fields say so.
const TOPS = `in vec2 uv; out vec4 o; ${MAP} ${DICE} ${FIELDS} ${LANDUSE} uniform highp sampler2D tall; uniform int level;
void main() {
  ivec2 i = ivec2(gl_FragCoord.xy); vec2 p = mapAt[level].xy + vec2(i) * mapAt[level].z; float h = texelFetch(tall, i, 0).r * 31.875; vec4 fact = texelFetch(facts, ivec3(i, level), 0);
  if (fact.x > 2. && fact.y > 1. && fact.z < .3) { Field f = fieldAt(bend(p)); if (useOf(f).trees) { vec2 g = min(f.gap.xz, f.gap.yw); h = max(h, (9. + 3. * texture(grain, p / 83.).g) * smoothstep(0., mapAt[level].z * 1.5 + 2., min(g.x, g.y))); } }
  o = vec4(texelFetch(heights, ivec3(i, level), 0).r + h, 0., 0., 1.);
}`

// How high above the ground the shadow of the land reaches: below 0 the sun is there, and the number says how clearly.
// Each map looks a little way towards the sun; what lies further is already known from the next, coarser map.
const SHADE = `in vec2 uv; out vec4 o; ${MAP} uniform highp sampler2DArray surface; uniform highp sampler2D before; uniform vec3 sunTo; uniform int level;
void main() {
  vec4 m = mapAt[level]; vec2 q = uv * m.w - .5, p = m.xy + q * m.z, d = normalize(sunTo.xz + 1e-6); float h = heightOn(level, p), most = -1e3, rise = max(sunTo.y, .004) / max(length(sunTo.xz), 1e-3), t = 1.2;
  int steps = level == ${MAPS - 1} ? 30 : 13;
  for (int i = 0; i < steps; i++) { vec2 at = q + d * t; if (any(lessThan(at, vec2(0.))) || any(greaterThan(at, vec2(m.w - 1.)))) break; most = max(most, texelFetch(surface, ivec3(at + .5, level), 0).r - h - t * m.z * (rise + t * m.z / 12742e3)); t = t * 1.12 + .8; }
  if (level < ${MAPS - 1}) { float far = t * m.z; vec2 at = p + d * far; most = max(most, heightOn(level + 1, at) + textureLod(before, onMap(level + 1, at).xy, 0.).r - h - far * rise); }
  o = vec4(max(most, -1e3), 0., 0., 1.);
}`

export class World {
  constructor(gl, { air, step = 3, seed = 7, make = null, skip = [] } = {}) {
    Object.assign(this, { gl, air, step, seed, skip })
    this.fine = book(gl).fine
    // What a step costs and gives. 3: nothing is spared, 2: ordinary computers, 1: small ones, 0: the least that is still this place
    this.how = { map: [512, 512, 1024, 1024][step], wide: [512, 1024, 2048, 2048][step], shade: [512, 512, 1024, 1024][step], page: [512, 512, 1024, 1024][step], waves: [128, 128, 256, 256][step], taps: [1, 1, 2, 3][step], procedural: [0.12, 0.3, 0.6, 0.9][step], reach: [1.1, 1.3, 1.6, 2][step] }
    this.water = new Water(gl, this.how.waves)
    this.ground = new Ground(gl, air.source, WATER)
    this.leanProgram = program(gl, WHOLE, LEAN, 'lean')
    this.useProgram = program(gl, WHOLE, USE, 'use')
    this.woodsProgram = program(gl, WHOLE, WOODS, 'woods')
    this.topsProgram = program(gl, WHOLE, TOPS, 'tops')
    this.shadeProgram = program(gl, WHOLE, SHADE, 'shade')
    this.houses = new Houses(gl, air.source)
    this.trees = new Trees(gl, air.source, { page: this.how.page })
    this.solid = new Solid(gl, air.source); this.things = new Things(gl, air.source); this.wakes = new Wakes(gl, air.source); this.lights = new Lights(gl, air.source, WATER, air.corners)
    this.grass = new Grass(gl, air.source)
    this.crownsProgram = program(gl, WHOLE, CROWNS, 'crowns')
    this.took = {}
    this.ready = this.build(make); this.ready.catch(() => {}) // whoever waits for it is told as well
  }

  async build(make) {
    const { gl } = this, start = performance.now(), own = book(gl), { stage, life } = own, here = () => { if (own.life !== life) throw lost() }, breath = async () => { await new Promise(done => setTimeout(done, 0)); here() } // between any two things, so that the page goes on
    const land = this.land = await (make ?? inWorker)(this.seed, this.how.map), n = land.maps[0].n
    this.took.make = performance.now() - start
    await allLinked(gl, it => it.stage === stage); here()
    this.mapAt = new Float32Array(land.maps.flatMap(m => [m.x0, m.z0, m.cell, m.n]))
    { const m = land.maps.at(-1), long = (m.n - 1) * m.cell; this.rim = [m.x0, m.z0, m.x0 + long, m.z0 + long] }
    this.heights = texture(gl, { width: n, deep: MAPS, format: 'r32f', near: true })
    this.facts = texture(gl, { width: n, deep: MAPS, format: 'rgba16f' })
    this.slopes = texture(gl, { width: n, deep: MAPS, format: 'rg16f', levels: true, sharp: 8 })
    this.shades = texture(gl, { width: this.how.shade, deep: MAPS, format: 'r16f' })
    this.shadeNow = [0, 1].map(() => texture(gl, { width: this.how.shade, format: 'r16f' }))
    this.surface = texture(gl, { width: n, deep: MAPS, format: this.fine ? 'r32f' : 'r16f', near: true })
    this.grain = texture(gl, { width: 512, format: 'rgba8', data: land.grain, levels: true, repeat: true }); this.grain.mips()
    let longest = 0
    for (const [i, m] of land.maps.entries()) {
      const at = performance.now()
      this.heights.layer(i, m.height); this.facts.layer(i, m.facts, gl.HALF_FLOAT)
      into(gl, this.slopes, i); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND)
      this.leanProgram.use().set({ heights: this.heights, cell: m.cell }); gl.uniform1i(this.leanProgram.at('level'), i); whole(gl)
      longest = Math.max(longest, performance.now() - at)
      await breath()
    }
    this.slopes.mips()
    this.useful = texture(gl, { width: n, deep: MAPS, format: 'rgba8', near: true })
    for (let i = 1; i < MAPS; i++) { into(gl, this.useful, i); this.useProgram.use().set(this.maps()); gl.uniform1i(this.useProgram.at('level'), i); whole(gl) }
    await breath()
    this.woods = texture(gl, { width: n, deep: MAPS, format: 'r8' })
    for (let i = 0; i < MAPS; i++) { into(gl, this.woods, i); this.woodsProgram.use().set(this.maps()); gl.uniform1i(this.woodsProgram.at('level'), i); whole(gl) }
    await breath()
    const tall = texture(gl, { width: n, format: 'r8' })
    for (const [i, m] of land.maps.entries()) {
      gl.bindTexture(gl.TEXTURE_2D, tall.texture); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, n, n, gl.RED, gl.UNSIGNED_BYTE, m.tall)
      into(gl, this.surface, i); this.topsProgram.use().set({ ...this.maps(), tall }); gl.uniform1i(this.topsProgram.at('level'), i); whole(gl); await breath()
    }
    tall.drop()
    this.houses.set(land.houses); this.trees.set(land.trees); await breath()
    const wet = (x, z) => this.waterAt(x, z), high = (x, z) => this.heightAt(x, z)
    const made = buildSolids(this.solid, land, high); this.beacon = made.lamp; await breath()
    this.calm = [land.town.x + land.harbour.out[0] * 120, land.town.z + land.harbour.out[1] * 120, 620, 0]
    buildThings(this.things); await breath(); this.traffic = new Traffic(land, wet, high, made.berths, [30, 60, 120, 170][this.step]); await breath(); this.lights.set(land, wet); await breath()
    this.crowns = crowns(gl, this.crownsProgram)
    this.home = addHome(this.solid, land.home, land.shapes); await breath(); this.screen = eveningPicture(gl); await breath()
    while (this.trees.left.length) { this.trees.ready(1); await breath() }
    await this.paint(land)
    this.took.longest = longest; this.took.whole = performance.now() - start
  }

  /** The picture of the land from above, in three widths, a piece at a time. */
  async paint(land) {
    const { gl } = this, n = this.how.wide, cells = [8, 32, 128], many = [2, 4, 5, 6][this.step], pieces = 4
    this.wideLand = texture(gl, { width: n, deep: 3, format: 'srgb8', levels: true, sharp: [2, 4, 8, 8][this.step] }); this.wideAt = new Float32Array(12)
    this.ground.wide.check()
    for (let i = 0; i < 3; i++) {
      const m = land.maps[[1, 3, 3][i]], long = cells[i] * 2048, x = m.x0 + (m.n - 1) * m.cell / 2 - long / 2, z = m.z0 + (m.n - 1) * m.cell / 2 - long / 2; this.wideAt.set([x, z, 1 / long, n], i * 4)
      for (let k = 0; k < pieces * pieces; k++) {
        const a = k % pieces, b = Math.floor(k / pieces)
        into(gl, this.wideLand, i); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND)
        this.ground.wide.use().set({ ...this.maps(), crowns: this.crowns, houseRing: [0, 1], treeRing: [1, 2], homeSpot: this.spot(), wide: [x, z, 1 / long, n], many, part: [a / pieces, b / pieces, (a + 1) / pieces, (b + 1) / pieces] }); gl.bindVertexArray(null); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
        if (k % 4 === 3) { gl.flush(); await new Promise(done => setTimeout(done, 0)) }
      }
    }
    this.wideLand.mips()
  }
  /** The nearest towns, for the clouds above them: where they are, how wide, how bright. */
  glows(x, z, many = 6) { const { town, cities, places } = this.land, all = [[town.x, town.z, 620, 0.5], ...cities.map(([a, b, big]) => [a, b, 2200 + 3400 * big, 0.6 + 1.1 * big]), ...places.filter(p => p[2] > 250).map(([a, b, r]) => [a, b, r, 0.25])]; return all.sort((a, b) => Math.hypot(a[0] - x, a[1] - z) / a[2] - Math.hypot(b[0] - x, b[1] - z) / b[2]).slice(0, many) }
  spot() { const { home } = this.land; return [home.x, home.z, Math.cos(home.yaw), Math.sin(home.yaw)] }

  /** Another step while it runs: what is drawn changes, the maps stay as they were made. */
  ease(step) { this.step = step; Object.assign(this.how, { taps: [1, 1, 2, 3][step], procedural: [0.12, 0.3, 0.6, 0.9][step], reach: [1.1, 1.3, 1.6, 2][step] }) }

  maps() { return { useful: this.useful, mapAt: this.mapAt, heights: this.heights, facts: this.facts, slopes: this.slopes, grain: this.grain } }

  /** Follows the sun with the shadows. `most` maps are renewed in one frame: all of them for a film, one for a screen. */
  shadow(frame, most = MAPS) {
    const { gl } = this, s = frame.sun.towards, from = this.shadeFor
    if (!this.shadeNext && from && Math.hypot(s[0] - from[0], s[1] - from[1], s[2] - from[2]) > 0.0008) this.shadeNext = MAPS
    if (!from) { this.shadeNext = MAPS; most = MAPS }
    if (this.shadeNext === MAPS) this.shadeFor = [...s]
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND)
    for (; this.shadeNext > 0 && most > 0; most--) {
      const i = --this.shadeNext
      into(gl, this.shadeNow[i & 1]); this.shadeProgram.use().set({ heights: this.heights, surface: this.surface, mapAt: this.mapAt, before: this.shadeNow[i + 1 & 1], sunTo: this.shadeFor }); gl.uniform1i(this.shadeProgram.at('level'), i); whole(gl)
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.shades.texture); gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, 0, 0, this.shades.width, this.shades.width)
    }
  }

  /** A place in the engine's metres: the earth is round, and the town, 26 km from the origin, already lies 54 m lower. */
  stand(x, z, above = 0, height = Math.max(this.heightAt(x, z), 0)) { return [x, fallAt(x, z) + height + above, z] }
  /** Height of the ground above the sea, as the picture has it. */
  heightAt(x, z) {
    const m = this.mapOf(x, z), u = (x - m.x0) / m.cell, v = (z - m.z0) / m.cell, i = Math.floor(u), j = Math.floor(v), s = u - i, t = v - j, k = j * m.n + i, h = m.height
    return (h[k] * (1 - s) + h[k + 1] * s) * (1 - t) + (h[k + m.n] * (1 - s) + h[k + m.n + 1] * s) * t
  }
  /** Metres to the water's edge, below 0 on the water. */
  waterAt(x, z) { const m = this.mapOf(x, z), k = Math.round((z - m.z0) / m.cell) * m.n + Math.round((x - m.x0) / m.cell); return unhalf(m.facts[k * 4]) }
  mapOf(x, z) {
    for (const m of this.land.maps) { const u = (x - m.x0) / m.cell / m.n, v = (z - m.z0) / m.cell / m.n; if (u > 0.1 && v > 0.1 && u < 0.9 && v < 0.9) return m }
    const m = this.land.maps.at(-1), clampTo = (q, o) => Math.min(Math.max(q, o), o + (m.n - 2) * m.cell)
    return clampTo(x, m.x0) === x && clampTo(z, m.z0) === z ? m : OUTSIDE(m, x, z)
  }

  /** The world's own small pictures for this frame. `live` spreads the work: shadows then follow the sun a map at a time. */
  prepare(frame, live = false) {
    if (!this.skip.includes('waves')) this.water.ready(frame.time, live)
    this.shadow(frame, live ? 1 : MAPS); this.trees.ready(live ? 1 : 4)
  }

  /**
   * What is in the picture is found out anew when the camera has moved. A display's never does, and only looks a thousandth of the picture
   * aside from one time to the next, for the land to gather. That is less than what every search leaves at the rims. Without a compiler for
   * JavaScript, as on Apple TV, the search takes longer than all the rest of a frame.
   */
  viewOf(eye, planes, pixel) {
    const was = this.view, near = (a, b, by) => Math.abs(a - b) <= by
    return was && was.pixel === pixel && was.eye.every((v, i) => v === eye[i]) && was.planes.every((n, i) => n.every((v, k) => near(v, planes[i][k], 0.002))) ? was : { eye: [...eye], planes, pixel }
  }
  /** `behind` draws what lies behind everything solid, before what one can look through. */
  draw(frame, behind = () => {}) {
    const { gl } = this, turn = multiply(frame.projection, turned(frame.view)), eye = frame.camera.position
    const pixel = 2 * Math.tan(frame.camera.fov / 2) / frame.size[1], view = this.view = this.viewOf(eye, planesOf(turn), pixel), { planes } = view, lift = Math.max(eye[1] - this.stand(eye[0], eye[2])[1], 0)
    const tiles = view.tiles ??= this.ground.choose(frame, planes, this.how.reach, lift, this.rim)
    const on = smooth(0.12, 0.5, frame.night), k = [0.5, 0.7, 1, 1][this.step] * 0.00087 / Math.max(pixel, 0.0006)
    const homes = Math.min([5, 8, 8, 8][this.step] / pixel, 6500), houseRing = [homes * 0.75, homes], treeRing = [900 * k, 3900 * k]
    // homeRoom: once it is dark outside the room stays as bright as it is, or a camera that opens for the night would see nothing but white in it.
    const shared = { ...this.air.values(frame), ...this.maps(), turn, lift, eye, shades: this.shades, woods: this.woods, crowns: this.crowns, houseRing, treeRing, nearTree: [[24, 40], [40, 60], [60, 85], [75, 105]][this.step], lampLight: on * 0.0035 * frame.camera.exposure, homeAt: [this.home.window[0], this.home.window[1] + fallAt(this.home.window[0], this.home.window[2]), ...this.home.window.slice(2)], fall: fallAt(eye[0], eye[2]), homeLook: this.home.look, homeSpot: this.spot(), homeLight: smooth(0.02, 0.3, frame.night) * 0.018 * frame.camera.exposure, homeRoom: smooth(0.02, 0.3, frame.night) * 0.018 * Math.min(frame.camera.exposure, 30) + smooth(-0.06, 0.25, frame.sun.towards[1]) * 0.2 * frame.camera.exposure, screen: this.screen, time: wrap(frame.time, LAP), angle: pixel, calmAt: this.calm }
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND); gl.enable(gl.CULL_FACE)
    const has = name => !this.skip.includes(name)
    if (has('ground')) this.ground.draw({ ...shared, ...this.water.values(frame.time), taps: this.how.taps, procedural: this.how.procedural, finer: frame.finer ?? 1, wideLand: this.wideLand, wideAt: this.wideAt }, tiles)
    gl.disable(gl.CULL_FACE)
    if (has('trees')) this.trees.shadows(shared, view, treeRing)
    const houses = has('houses') && this.houses.draw(shared, view, houseRing)
    const { lists, lamps, wakes } = this.traffic.at(frame.time, eye)
    if (has('solid')) { const thin = frame.once ? { ...shared, angle: shared.angle * 1.5 } : shared; this.solid.draw(thin); this.things.draw(thin, lists) } // looked at once, a mast has to be wider
    const trees = has('trees') && this.trees.draw(shared, view, treeRing)
    const grass = has('grass') && this.grass.draw(shared, planes, [0, 22, 38, 52][this.step])
    behind(); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL)
    gl.colorMask(true, true, true, false) // what one can look through leaves how the clouds lie as it is
    this.wakes.draw(shared, wakes)
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); this.solid.draw(shared, true); gl.disable(gl.BLEND)
    if (on > 0 && has('lights')) {
      const moving = []
      for (const [x, y, z, dx, dz, size] of lamps) { const ahead = ((eye[0] - x) * dx + (eye[2] - z) * dz) / (Math.hypot(eye[0] - x, eye[1] - y, eye[2] - z) || 1), front = smooth(-0.05, 0.5, ahead), back = smooth(0.05, -0.4, ahead); if (front > 0) moving.push(x, y, z, front * front * 5 * size, 1, 0.9, 0.76, 1); if (back > 0) moving.push(x - dx * 4.3, y, z - dz * 4.3, back * 0.3 * size, 1, 0.07, 0.03, 1) }
      const turn_ = (frame.time / 10) % 1, flash = Math.exp(-(((turn_ - 0.5) * 10) ** 2) * 3) + Math.exp(-(((turn_ - 0.62) * 10) ** 2) * 3); moving.push(...this.beacon, 0.3 + 26 * flash, 1, 0.92, 0.78, 0)
      this.lights.draw({ ...shared, ...this.water.values(frame.time) }, moving, [2 / frame.size[0], 2 / frame.size[1]], pixel)
    }
    gl.colorMask(true, true, true, true)
    this.counted = { tiles: tiles.length / 4, houses, trees, grass }
  }
}

/** Beyond the last map there is only sea. */
const OUTSIDE = (m, x, z) => ({ n: 2, cell: 1, x0: Math.floor(x), z0: Math.floor(z), height: [0, 0, 0, 0], facts: new Uint16Array(16).fill(0xf000) })
const fallAt = (x, z) => { const r = x * x + z * z; return -r / (6371e3 + Math.sqrt(6371e3 ** 2 - r)) }

/** The four sides of the picture as planes through the eye: [x, y, z] of length 1, pointing inwards. */
function planesOf(m) {
  const row = i => [m[i], m[4 + i], m[8 + i]], w = row(3), out = []
  for (const i of [0, 1]) for (const s of [1, -1]) { const r = row(i), n = w.map((v, k) => v + s * r[k]), l = Math.hypot(...n); out.push(n.map(v => v / l)) }
  return out
}

/** The roof of a wood from above: crowns beside crowns. Slopes in x and y, height, and a number for each tree. */
const CELLS = 20, CROWNS = `in vec2 uv; out vec4 o; ${DICE}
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
void main() { vec2 p = uv * ${CELLS}.; float e = ${CELLS}. / 1024.; vec2 t = tree(p); float h = high(p);
  vec2 s = vec2(high(p + vec2(e, 0.)) - high(p - vec2(e, 0.)), high(p + vec2(0., e)) - high(p - vec2(0., e))) / (2. * e); o = vec4(clamp(-s * .28 + .5, 0., 1.), clamp(h, 0., 1.), t.y); }`
function crowns(gl, p) {
  const t = texture(gl, { width: 1024, format: 'rgba8', levels: true, repeat: true, sharp: 2 })
  into(gl, t); gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); p.use(); whole(gl); p.forget()
  t.mips()
  return t
}

const working = new Set() // a browser ends a worker that nobody holds on to
function inWorker(seed, n) {
  return new Promise((done, fail) => {
    const worker = new Worker(new URL('./make/worker.js', import.meta.url), { type: 'module' })
    // It goes on for a moment, to keep what it has made, and says when it has nothing more to do.
    working.add(worker); worker.onmessage = ({ data }) => { if (data !== 'done') return done(data); worker.terminate(); working.delete(worker) }
    worker.onerror = event => { fail(new Error(event.message)); worker.terminate(); working.delete(worker) }
    worker.postMessage({ seed, n })
  })
}
