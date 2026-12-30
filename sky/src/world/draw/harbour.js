// The harbour and what moves: quay, pier with its light, church, boats and their wakes, cars.
import { Shape, STUFF } from './solid.js'
import { program } from '../../gl.js'
import { DICE, EARTH, MAP } from './common.js'
import { dice, noise } from '../make/noise.js'

const STONE = [0.24, 0.215, 0.18], PAVE = [0.21, 0.195, 0.17], WHITE = [0.62, 0.61, 0.58], SLATE = [0.085, 0.09, 0.10], DARK = [0.03, 0.032, 0.036], WOOD = [0.21, 0.165, 0.115]

export function buildSolids(solid, land, heightAt) {
  const { harbour, church, town } = land, anchor = [town.x, 0, town.z], local = line => line.map(([x, z]) => [x - town.x, z - town.z]), s = new Shape()
  const seaward = line => { const m = line.length >> 1, a = line[m - 1], b = line[m]; return -(b[1] - a[1]) * harbour.out[0] + (b[0] - a[0]) * harbour.out[1] > 0 }
  const quay = local(harbour.quay), q = seaward(harbour.quay)
  s.along(quay, q ? 7.5 : 2.7, q ? 2.7 : 7.5, -2, harbour.top + 0.12, STONE, STUFF.stone, STUFF.paving, PAVE)
  const pier = local(harbour.pier), flip = (() => { const m = Math.floor(pier.length * 0.3), a = pier[m], b = pier[m + 1], n = [-(b[1] - a[1]), b[0] - a[0]]; return n[0] * harbour.quay[0][0] + n[1] * harbour.quay[0][1] - n[0] * harbour.pier[m][0] - n[1] * harbour.pier[m][1] > 0 })()
  s.along(pier, 3.4, 3.4, -3, 2.9, STONE, STUFF.stone, STUFF.paving, PAVE)
  s.along(pier, flip ? 3.4 : -2.6, flip ? -2.6 : 3.4, 2.8, 4.1, STONE, STUFF.stone, STUFF.stone)
  const tip = pier[pier.length - 1], before = pier[pier.length - 3], l = Math.hypot(tip[0] - before[0], tip[1] - before[1]), lx = tip[0] - (tip[0] - before[0]) / l * 4, lz = tip[1] - (tip[1] - before[1]) / l * 4
  s.round(tip[0], -3, tip[1], 5.6, 5.2, 6.1, 14, STONE, STUFF.stone)
  s.round(lx, 3.05, lz, 1.9, 1.35, 7.2, 14, WHITE, STUFF.render).round(lx, 10.2, lz, 1.75, 1.75, 0.18, 14, DARK).round(lx, 10.35, lz, 0.85, 0.85, 1.4, 10, [1, 0.93, 0.8], STUFF.light, 0.5).round(lx, 11.75, lz, 1.15, 0.05, 0.9, 12, [0.30, 0.045, 0.03], STUFF.metal)
  const berths = []
  for (const [[ax, az], [bx, bz]] of harbour.stages) {
    const a = [ax - town.x, az - town.z], b = [bx - town.x, bz - town.z], len = Math.hypot(b[0] - a[0], b[1] - a[1]), d = [(b[0] - a[0]) / len, (b[1] - a[1]) / len], n = [-d[1], d[0]]
    s.along([[a[0] + d[0] * 9, a[1] + d[1] * 9], b], 1.1, 1.1, -0.2, 0.55, WOOD, STUFF.wood, STUFF.wood)
    s.quad([a[0] + n[0] * 0.7, 2.5, a[1] + n[1] * 0.7], [a[0] + d[0] * 10 + n[0] * 0.7, 0.6, a[1] + d[1] * 10 + n[1] * 0.7], [a[0] + d[0] * 10 - n[0] * 0.7, 0.6, a[1] + d[1] * 10 - n[1] * 0.7], [a[0] - n[0] * 0.7, 2.5, a[1] - n[1] * 0.7], WOOD, STUFF.wood)
    for (let t = 16; t < len; t += 8.4) for (const side of [1, -1]) {
      const p = [a[0] + d[0] * t, a[1] + d[1] * t]
      s.along([[p[0] + n[0] * side, p[1] + n[1] * side], [p[0] + n[0] * side * 8, p[1] + n[1] * side * 8]], 0.35, 0.35, 0, 0.5, WOOD, STUFF.wood, STUFF.wood)
      for (const e of [-2.05, 2.05]) berths.push([p[0] + n[0] * side * 6.4 + d[0] * e + town.x, p[1] + n[1] * side * 6.4 + d[1] * e + town.z, Math.atan2(n[0] * side, n[1] * side) + (((t * 7) | 0) % 5 === 0 ? Math.PI : 0)])
    }
  }
  solid.add(s, anchor, 9000)
  if (church) {
    const c = new Shape().at(0, 0, 0, church.yaw), N = [0.27, 0.24, 0.20], glass = [0.02, 0.022, 0.03]
    c.box(0, -3, 0, 24, 9.5, 10.5, N, STUFF.stone).roof(0, 6.5, 0, 24, 6.4, 10.5, 0.4, SLATE, N)
    c.box(-15, -3, 0, 7, 20, 7, N, STUFF.stone).box(-15, 17, 0, 7.5, 0.5, 7.5, [0.31, 0.28, 0.24], STUFF.stone)
    for (const [x, z] of [[-18.4, -3.4], [-18.4, 3.4], [-11.6, -3.4], [-11.6, 3.4]]) c.round(x, 17.5, z, 0.45, 0.02, 2.6, 4, N, STUFF.stone)
    c.round(-15, 17.4, 0, 3.5, 0.03, 13.5, 8, SLATE, STUFF.slate).box(-15, 30.6, 0, 0.09, 1.7, 0.09, [0.5, 0.4, 0.15]).box(-15, 31.5, 0, 0.8, 0.09, 0.09, [0.5, 0.4, 0.15])
    c.box(15, -3, 0, 7, 8, 7.4, N, STUFF.stone).roof(15, 5, 0, 7, 4.4, 7.4, 0.3, SLATE, N)
    for (const side of [1, -1]) for (let i = 0; i < 5; i++) { const x = -8.6 + i * 4.4, z = side * 5.27, w = 0.62, put = (e, colour, stuff, g, y0, y1) => c.face(side > 0 ? [[x - e, y0, z + side * g], [x + e, y0, z + side * g], [x + e, y1, z + side * g], [x, y1 + e * 1.7, z + side * g], [x - e, y1, z + side * g]] : [[x + e, y0, z + side * g], [x - e, y0, z + side * g], [x - e, y1, z + side * g], [x, y1 + e * 1.7, z + side * g], [x + e, y1, z + side * g]], colour, stuff); put(w + 0.18, [0.36, 0.33, 0.28], STUFF.stone, 0.02, 1.6, 4.5); put(w, glass, STUFF.glass, 0.04, 1.8, 4.5) }
    for (const [x, z, turn] of [[-15, 3.56, 0], [-18.56, 0, 1]]) for (const y of [12.6]) c.quad(...(turn ? [[x, y, -0.9], [x, y, 0.9], [x, y + 2.8, 0.9], [x, y + 2.8, -0.9]] : [[x - 0.9, y, z], [x + 0.9, y, z], [x + 0.9, y + 2.8, z], [x - 0.9, y + 2.8, z]]), DARK, 0)
    solid.add(c, [church.x, church.y, church.z], 7000)
  }
  return { berths, lamp: [lx + town.x, 11.1, lz + town.z] }
}

const PAINT = [-1, 0, 0]
function hull(s, length, beam, high, colour, deck) {
  const N = 9, half = t => beam / 2 * Math.min(1, 1.35 * Math.sin(Math.PI * Math.min(0.5, (1 - t) * 0.62 + 0.04)) ** 0.8) * (t < 0.12 ? 0.86 + t : 1), z = t => (t - 0.46) * length, top = t => high * (0.82 + 0.4 * t * t)
  for (let i = 0; i < N; i++) for (const side of [1, -1]) {
    const a = i / N, b = (i + 1) / N, p = (t, k) => { const w = half(t) * (k ? 1 : 0.72); return [side * w, k ? top(t) : -0.35, z(t) - (k ? 0 : 0.10 * length * t * t)] }
    s.face(side > 0 ? [p(b, 0), p(a, 0), p(a, 1), p(b, 1)] : [p(a, 0), p(b, 0), p(b, 1), p(a, 1)], colour)
    s.face(side > 0 ? [[0, top(a) - 0.06, z(a)], [0, top(b) - 0.06, z(b)], p(b, 1), p(a, 1)] : [p(a, 1), p(b, 1), [0, top(b) - 0.06, z(b)], [0, top(a) - 0.06, z(a)]], deck, 0, 0, [0, 1, 0])
  }
  const w = half(0); s.quad([-w, -0.3, z(0)], [w, -0.3, z(0)], [w, top(0), z(0)], [-w, top(0), z(0)], colour)
}

export function buildThings(things) {
  const yacht = new Shape(); hull(yacht, 9.4, 3, 1.05, [0.66, 0.66, 0.65], [0.42, 0.36, 0.27])
  yacht.box(0, 1, 0.2, 1.7, 0.5, 3.4, [0.6, 0.6, 0.59]).box(0, 1.12, 0.2, 1.74, 0.2, 2.6, DARK).mast(0, 1, 0.9, 0.065, 11.4, [0.34, 0.34, 0.34]).box(0, 2.1, -1.4, 0.32, 0.36, 4.4, PAINT)
  things.kind('yacht', yacht)
  const boat = new Shape(); hull(boat, 11, 4, 1.5, PAINT, [0.27, 0.22, 0.16])
  boat.box(0, 1.4, 1.3, 2.3, 2.1, 2.7, [0.62, 0.62, 0.6]).box(0, 2.55, 1.35, 2.36, 0.62, 2.76, DARK).box(0, 3.5, 1.3, 2.6, 0.12, 3, [0.5, 0.5, 0.5]).mast(0, 3.6, 0.9, 0.06, 3, [0.35, 0.35, 0.35]).mast(0, 1.4, -3.4, 0.08, 3.2, [0.4, 0.4, 0.4]).box(0, 1.2, -2, 1.5, 0.7, 1.5, [0.25, 0.1, 0.05])
  things.kind('boat', boat)
  const ferry = new Shape(); hull(ferry, 46, 11, 4, [0.03, 0.05, 0.11], [0.3, 0.3, 0.3])
  ferry.box(0, 3.8, -2, 9.4, 3, 30, [0.66, 0.66, 0.65]).box(0, 5, -2, 9.5, 0.9, 27, DARK).box(0, 6.8, 2, 8, 2.6, 17, [0.66, 0.66, 0.65]).box(0, 7.9, 2.1, 8.1, 0.9, 15, DARK).box(0, 9.4, 6, 7, 2.4, 5, [0.66, 0.66, 0.65]).box(0, 10.4, 6.1, 7.1, 0.9, 5, DARK).box(0, 9.4, -6, 2.6, 4.4, 3.4, [0.30, 0.045, 0.03])
  things.kind('ferry', ferry)
  const car = new Shape(); car.box(0, 0.32, 0, 1.78, 0.62, 4.2, PAINT).box(0, 0.93, -0.2, 1.52, 0.5, 2.2, [0.02, 0.024, 0.03]).box(0, 1.38, -0.25, 1.4, 0.06, 1.7, PAINT)
  for (const x of [-0.8, 0.8]) for (const z of [-1.3, 1.3]) car.box(x, 0, z, 0.24, 0.62, 0.62, DARK)
  things.kind('car', car)
  const post = new Shape(); post.mast(0, 0, 0, 0.06, 5.4, [0.05, 0.055, 0.06]).box(0, 5.3, 0, 0.4, 0.14, 0.4, [0.05, 0.055, 0.06]).box(0, 5.15, 0, 0.3, 0.16, 0.3, [1, 0.75, 0.45], STUFF.light, 0.4)
  things.kind('post', post)
}

/** What moves on the water and on the roads. Every place follows from the time alone. */
export class Traffic {
  constructor(land, water, heightAt, berths, count = 150) {
    const roll = dice(land.seed + 301), { town, harbour } = land
    this.still = []
    const lie = (list, x, z, yaw, size, y = 0, roll_ = 0.02) => list.push(x, y, z, yaw, size, roll(), roll_, 0)
    const yachts = [], boats = []
    for (const [x, z, yaw] of berths) if (roll() < 0.86) lie(roll() < 0.8 ? yachts : boats, x, z, yaw, 0.68 + 0.18 * roll())
    this.moored = []
    for (let tries = 0; tries < 900 && this.moored.length < 46; tries++) {
      const a = roll() * 6.283, r = 60 + 420 * Math.sqrt(roll()), x = town.x + harbour.out[0] * 190 + Math.cos(a) * r, z = town.z + harbour.out[1] * 190 + Math.sin(a) * r, d = water(x, z)
      if (d > -26 || this.moored.some(m => Math.hypot(m[0] - x, m[1] - z) < 27) || harbour.pier.some(p => Math.hypot(p[0] - x, p[1] - z) < 24) || harbour.stages.some(s => Math.hypot((s[0][0] + s[1][0]) / 2 - x, (s[0][1] + s[1][1]) / 2 - z) < 56)) continue
      this.moored.push([x, z, roll() < 0.72 ? 0 : 1, 0.65 + 0.45 * roll(), roll()])
    }
    this.yachts = new Float32Array(yachts); this.boats = new Float32Array(boats)
    // Rounds that boats sail: circles that stay on the water
    this.sailing = []
    for (let tries = 0; tries < 6000 && this.sailing.length < 16; tries++) {
      const far = this.sailing.length > 8, close = this.sailing.length < 4, x = town.x - (far ? 1500 + 16000 * roll() : close ? 350 + 900 * roll() : 400 + 2600 * roll()), z = town.z + (roll() - 0.5) * (far ? 30000 : close ? 1700 : 3200), a = (far ? 900 : close ? 170 : 260) + (far ? 2600 : close ? 330 : 700) * roll(), b = a * (0.45 + 0.5 * roll()), turn = roll() * 6.283
      let free = true
      for (let i = 0; i < 24 && free; i++) { const [px, pz] = place({ x, z, a, b, turn }, i / 24 * 6.283); if (water(px, pz) > (close ? -45 : -70)) free = false }
      if (free) this.sailing.push({ x, z, a, b, turn, speed: far ? 7 + 4 * roll() : 4.5 + 3 * roll(), start: roll() * 6.283, kind: this.sailing.length === 10 || this.sailing.length === 12 ? 'ferry' : roll() < 0.4 ? 'yacht' : 'boat', luck: roll() })
    }
    // Cars: each has a road and goes to and fro on it, out of sight at its ends
    const ways = land.ways.filter(w => w.half > 2.4), weights = ways.map(w => (w.points.length / 2) * (w.town ? 2.2 : 1) * (Math.hypot(w.points[0] - town.x, w.points[1] - town.z) < 9000 ? 3 : 1)), all = weights.reduce((a, b) => a + b, 0)
    this.cars = []
    for (let i = 0; i < count; i++) { let r = roll() * all, k = 0; while (r > weights[k] && k < ways.length - 1) r -= weights[k++]; this.cars.push({ way: ways[k], long: (ways[k].points.length / 2 - 1) * 12, start: roll(), speed: (ways[k].town ? 7 : 15) + 6 * roll(), back: roll() < 0.5, luck: roll() }) }
    this.parked = []
    for (const w of ways) if (w.town) for (let i = 2; i < w.points.length / 2 - 2; i++) if (roll() < 0.3) { const x = w.points[i * 2], z = w.points[i * 2 + 1], dx = w.points[i * 2 + 2] - x, dz = w.points[i * 2 + 3] - z, l = Math.hypot(dx, dz), side = roll() < 0.5 ? 1 : -1, off = Math.max(w.half - 1, 1.5); this.parked.push(x - dz / l * off * side, 0, z + dx / l * off * side, Math.atan2(dx, dz) + (roll() < 0.5 ? Math.PI : 0), 1, roll(), 0, 1) }
    this.parkedData = new Float32Array(this.parked)
    this.posts = []; for (let i = 0; i < land.lamps.length; i += 4) if (!land.lamps[i + 3]) this.posts.push([land.lamps[i], land.lamps[i + 1], land.lamps[i + 2] / 5.4])
  }
  at(time, eye) {
    const cars = [], lamps = [], swing = [[], []], under = { ferry: [], yacht: [], boat: [] }, wakes = []
    for (const c of this.cars) {
      const run = (c.start + time * c.speed / c.long / 2) % 1, s = (run < 0.5 ? run * 2 : 2 - run * 2) * c.long, ahead = run < 0.5 ? 1 : -1, i = Math.min(Math.floor(s / 12), c.way.points.length / 2 - 2), t = s / 12 - i, p = c.way.points
      const x = p[i * 2] + (p[i * 2 + 2] - p[i * 2]) * t, z = p[i * 2 + 1] + (p[i * 2 + 3] - p[i * 2 + 1]) * t
      if (Math.hypot(x - eye[0], z - eye[2]) > 16000) continue
      const before = Math.max(i - 1, 0), after = Math.min(i + 2, p.length / 2 - 1), dx = (p[after * 2] - p[before * 2]) * ahead, dz = (p[after * 2 + 1] - p[before * 2 + 1]) * ahead, l = Math.hypot(dx, dz) || 1, off = Math.min(1.5, c.way.half * 0.5), px = x + dz / l * off, pz = z - dx / l * off, size = Math.min(1, s / 25, (c.long - s) / 25)
      if (size < 0.05) continue
      cars.push(px, 0, pz, Math.atan2(dx, dz), size, c.luck, 0, 1); lamps.push([px + dx / l * 2.2, 0.7, pz + dz / l * 2.2, dx / l, dz / l, size])
    }
    const wind = 0.35, posts = []
    for (const [x, z, size] of this.posts) { const d = Math.hypot(x - eye[0], z - eye[2]); if (d < 420) posts.push(x, 0, z, 0, size * Math.min(1, (420 - d) / 90), 0, 0, 1) }
    for (const m of this.moored) swing[m[2]].push(m[0], 0, m[1], wind + 0.35 * noise(time / 31, m[4] * 90, 3), m[3], m[4], 0.03, 0)
    for (const b of this.sailing) {
      const mean = (b.a + b.b) / 2, turn = b.start + time * b.speed / mean, [x, z] = place(b, turn), [u, v] = place(b, turn + 0.004)
      under[b.kind].push(x, 0, z, Math.atan2(u - x, v - z), b.kind === 'ferry' ? 1 : 0.9, b.luck, b.kind === 'ferry' ? 0.004 : 0.035, 0)
      wakes.push({ b, x, z, turn, rate: b.speed / mean, wide: b.kind === 'ferry' ? 9 : 3 })
    }
    const join = (...lists) => { const all = lists.map(l => l instanceof Float32Array ? l : new Float32Array(l)), out = new Float32Array(all.reduce((n, l) => n + l.length, 0)); let i = 0; for (const l of all) { out.set(l, i); i += l.length } return out }
    return { lists: { yacht: join(this.yachts, swing[0], under.yacht), boat: join(this.boats, swing[1], under.boat), ferry: join(under.ferry), car: join(cars, this.parkedData), post: join(posts) }, lamps, wakes }
  }
}
const place = ({ x, z, a, b, turn }, t) => { const u = Math.cos(t) * a, v = Math.sin(t) * b, c = Math.cos(turn), s = Math.sin(turn); return [x + u * c - v * s, z + u * s + v * c] }

const LONG = 40, MOST_WAKES = 16
/** Wakes: a ribbon behind each boat, foam in its middle and the two arms that spread from the bow. */
export class Wakes {
  constructor(gl, air) {
    this.gl = gl
    this.program = program(gl, `layout(location = 0) in vec4 a; layout(location = 1) in vec3 b; uniform mat4 turn; uniform vec3 eye; out vec3 rel; out vec4 k; out vec3 h; ${EARTH}
    void main() { rel = fromEye(a.xy, .03, eye); k = vec4(a.zw, b.xy); h = b; gl_Position = turn * vec4(rel, 1.); }`, `
    in vec3 rel; in vec4 k; in vec3 h; layout(location = 0) out vec4 o; ${EARTH} ${MAP} ${DICE} ${air} uniform sampler2D grain;
    float between(float g, float a, float b, float w) { return clamp((min(g + w * .5, b) - max(g - w * .5, a)) / w, 0., 1.); }
    void main() { // k: metres behind, metres aside, width of the boat, speed
      vec3 at = eye + rel; float s = k.x, x = abs(k.y), w = max(abs(dFdx(k.y)) + abs(dFdy(k.y)), .01); vec4 g = texture(grain, at.xz / 19.), g2 = texture(grain, at.xz / 5.3);
      float half_ = k.z * (.36 + .22 * smoothstep(0., 25., s)) + .006 * s, foam = between(x, -half_, half_, w) * (.9 * exp(-s / 38.) * smoothstep(.3, .7, g2.g + exp(-s / 12.) * .6) + .20 * exp(-s / 260.) * smoothstep(.25, .75, g.r + .3 * exp(-s / 90.)));
      // The arms are the crests of many short waves, one behind the other, each a little further out
      float arm = .34 * s + k.z * .45, every = .17 * k.w * k.w + 2., turn_ = fract((s * .82 - x * .57) / every), crests = smoothstep(.0, .25, turn_) * smoothstep(.62, .3, turn_); crests = mix(crests, .3, smoothstep(.3, 1., w / every * 2.));
      float wide = 1.2 + .085 * s; foam += between(x, arm - wide, arm + wide * .2, w) * smoothstep(arm - wide * 1.1, arm, x) * crests * (.62 * exp(-s / 36.) + .11 * exp(-s / 170.)) * (.5 + g.g);
      foam *= smoothstep(-1., 3., s) * smoothstep(1100., 600., s); vec3 c = vec3(.62) * (sunAt(at) * max(sunTo.y, 0.) + skyAt(at, vec3(0., 1., 0.))) / PI; foam = clamp(foam, 0., 1.); o = vec4(laid(c, at).rgb * foam, foam);
    }`, 'wakes')
    this.array = gl.createVertexArray(); this.buffer = gl.createBuffer(); gl.bindVertexArray(this.array); gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 28, 0); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 28, 16)
    // Two corners for each step along a wake, and two triangles between one step and the next
    const order = []; for (let w = 0; w < MOST_WAKES; w++) for (let i = 0; i < LONG; i++) for (const k of [0, 1, 3, 0, 3, 2]) order.push(w * (LONG + 1) * 2 + i * 2 + k)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(order), gl.STATIC_DRAW); gl.bindVertexArray(null)
  }
  draw(values, wakes) {
    const { gl } = this, data = this.data ??= new Float32Array(MOST_WAKES * (LONG + 1) * 2 * 7); let many = 0, put = 0
    for (const { b, turn, rate, wide, x: bx, z: bz } of wakes) {
      if ((bx - values.eye[0]) ** 2 + (bz - values.eye[2]) ** 2 > 3.2e4 ** 2 || many === MOST_WAKES) continue
      many++
      for (let i = 0; i <= LONG; i++) {
        const s = 1100 * (i / LONG) ** 2, t = turn - s / b.speed * rate, [x, z] = place(b, t), [u, v] = place(b, t + 0.004), l = Math.hypot(u - x, v - z), half = wide * 0.6 + 6 + 0.42 * s, nx = -(v - z) / l * half, nz = (u - x) / l * half
        for (const side of [1, -1]) { data[put++] = x + nx * side; data[put++] = z + nz * side; data[put++] = s; data[put++] = half * side; data[put++] = wide; data[put++] = b.speed; data[put++] = 0 }
      }
    }
    if (!put) return
    this.program.use().set(values); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(-2, -8)
    gl.bindVertexArray(this.array); gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer); gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, put), gl.STREAM_DRAW); gl.drawElements(gl.TRIANGLES, many * LONG * 6, gl.UNSIGNED_SHORT, 0); gl.bindVertexArray(null)
    gl.disable(gl.POLYGON_OFFSET_FILL); gl.depthMask(true); gl.disable(gl.BLEND)
  }
}
