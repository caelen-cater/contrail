// A town that grew: streets that follow the shore and the slope, lanes that climb between them, houses along both.
import { clamp, dice, mix, noise, smooth } from './noise.js'
import { evenly, lengthOf, relaxed, rounded, trace } from './lines.js'

const around = (grid, x, z, reach) => {
  const g = [(grid.at(x + reach, z) - grid.at(x - reach, z)) / (2 * reach), (grid.at(x, z + reach) - grid.at(x, z - reach)) / (2 * reach)]
  return g
}

/** Which way leads away from the water and up the hill, as one direction. Streets run along it or across it. */
function upward(land, x, z) {
  const d = land.sea.at(x, z), s = around(land.sea, x, z, 40), h = around(land.ground, x, z, 45), pull = Math.exp(-Math.max(d, 0) / 170)
  let a = s[0] * pull + h[0] * 7 * (1 - pull * 0.8), b = s[1] * pull + h[1] * 7 * (1 - pull * 0.8)
  const turn = 0.35 * noise(x / 420, z / 420, 91)
  const c = Math.cos(turn), q = Math.sin(turn); [a, b] = [a * c - b * q, a * q + b * c]
  const l = Math.hypot(a, b) || 1e-6
  return [a / l, b / l]
}

class Near {
  constructor(size) { this.size = size; this.cells = new Map() }
  key(x, z) { return Math.floor(x / this.size) * 65537 + Math.floor(z / this.size) }
  add(p, line) { const k = this.key(p[0], p[1]); this.cells.get(k)?.push([p[0], p[1], line]) ?? this.cells.set(k, [[p[0], p[1], line]]) }
  find(x, z, reach, not) {
    let best = null, far = reach
    const r = Math.ceil(reach / this.size)
    for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) for (const p of this.cells.get(this.key(x + a * this.size, z + b * this.size)) ?? []) {
      if (p[2] === not) continue
      const d = Math.hypot(p[0] - x, p[1] - z)
      if (d < far) { far = d; best = p }
    }
    return best
  }
}

/** Streets around a middle. `first` is the line that everything starts from: the street at the quay, or the road through a village. */
export function layStreets(land, middle, size, first, seed) {
  const roll = dice(seed), lines = [], near = [new Near(40), new Near(40)], queue = []
  const rim = (x, z) => { const a = Math.atan2(z - middle[1], x - middle[0]); return size * (0.82 + 0.3 * noise(Math.cos(a) * 1.4 + seed, Math.sin(a) * 1.4, 5)) }
  const allowed = (x, z) => {
    if (Math.hypot(x - middle[0], z - middle[1]) > rim(x, z)) return false
    if (land.sea.at(x, z) < 13 || land.wet(x, z) < 12) return false
    const g = around(land.ground, x, z, 25)
    return Math.hypot(g[0], g[1]) < 0.2
  }
  const share = (x, z) => clamp(Math.hypot(x - middle[0], z - middle[1]) / size)
  const apart = [(x, z) => mix(56, 88, share(x, z)), (x, z) => mix(92, 175, share(x, z))]
  const put = (points, family, half) => {
    if (points.length < 2) return
    const line = { points, family, half }
    lines.push(line)
    for (const p of points) near[family].add(p, line)
    const every = apart[1 - family]
    let since = 1e9
    for (let i = 0; i < points.length; i++) {
      since += i ? Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]) : 0
      if (since < every(...points[i]) * (0.85 + 0.4 * roll())) continue
      since = 0
      queue.push([Math.hypot(points[i][0] - middle[0], points[i][1] - middle[1]) + 60 * roll(), points[i], 1 - family, line])
    }
  }
  const walk = (from, family, way) => {
    const points = [], step = 7
    let [x, z] = from, last = null, bend = 0
    for (let i = 0; i < 260; i++) {
      const u = upward(land, x, z)
      let d = family ? u : [-u[1], u[0]]
      if (last ? d[0] * last[0] + d[1] * last[1] < 0 : way < 0) d = [-d[0], -d[1]]
      if (last) { const l = Math.hypot(last[0] * 2 + d[0], last[1] * 2 + d[1]); d = [(last[0] * 2 + d[0]) / l, (last[1] * 2 + d[1]) / l] }
      last = d
      x += d[0] * step; z += d[1] * step
      if (!allowed(x, z)) break
      const other = near[family].find(x, z, apart[family](x, z) * 0.62)
      if (other && i > 1) {
        const cross = near[1 - family].find(x, z, 45)
        if (cross && points.length) points.push([cross[0], cross[1]])
        break
      }
      points.push([x, z])
    }
    return points
  }
  put(first, 0, size > 400 ? 4.6 : 3.4)
  for (let done = 0; queue.length && done < 400; done++) {
    let best = 0
    for (let i = 1; i < queue.length; i++) if (queue[i][0] < queue[best][0]) best = i
    const [, from, family, own] = queue.splice(best, 1)[0]
    if (near[family].find(from[0], from[1], apart[family](from[0], from[1]) * 0.8, own)) continue
    const a = walk(from, family, 1), b = walk(from, family, -1)
    const points = [...b.reverse(), from, ...a]
    if (lengthOf(points) < 45) continue
    put(points, family, done < 5 ? 3.3 : 2.5)
  }
  return lines.map(l => ({ ...l, points: evenly(relaxed(l.points, 3), 8) }))
}

const WHITE = 0, CREAM = 1, STONE = 2, PINK = 3, BLUE = 4, YELLOW = 5, BRICK = 6

/** Marks what is taken, in cells of 1.25 m. */
export class Taken {
  constructor(x, z, size) { this.n = Math.ceil(size / 1.25); this.cell = 1.25; this.x0 = x - size / 2; this.z0 = z - size / 2; this.data = new Uint8Array(this.n * this.n) }
  line(points, half) { trace(this, points, half, k => { this.data[k] = 1 }) }
  box(x, z, yaw, w, d, mark) {
    const c = Math.cos(yaw), s = Math.sin(yaw), { n, cell, x0, z0, data } = this
    for (let a = -w / 2; a <= w / 2 + 0.01; a += 1.1) for (let b = -d / 2; b <= d / 2 + 0.01; b += 1.1) {
      const i = Math.round((x + a * c + b * s - x0) / cell), j = Math.round((z - a * s + b * c - z0) / cell)
      if (i < 0 || j < 0 || i >= n || j >= n) return true
      if (mark) data[j * n + i] = 1; else if (data[j * n + i]) return true
    }
    return false
  }
}

/** Houses along the streets: [x, z, turn, width, depth, height to the eaves, look, luck]. Doors face the street. */
export function buildHouses(land, middle, size, streets, taken, seed, { hedges = false } = {}) {
  const roll = dice(seed + 1), houses = [], trees = []
  for (const street of streets) taken.line(street.points, street.half + 0.7)
  for (const street of streets) for (const side of [1, -1]) {
    const { points, half } = street
    let at = 5 + 6 * roll(), run = 0, tint = 0, high = 2, deep = 8, plot = 6, alike = true, i = 0, done = 0, front = 0
    const whole = lengthOf(points)
    while (at < whole - 4) {
      while (i < points.length - 2 && done + Math.hypot(points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1]) < at) { done += Math.hypot(points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1]); i++ }
      const a = points[i], b = points[i + 1], l = Math.hypot(b[0] - a[0], b[1] - a[1]), t = (at - done) / l, dx = (b[0] - a[0]) / l, dz = (b[1] - a[1]) / l
      const x = a[0] + (b[0] - a[0]) * t, z = a[1] + (b[1] - a[1]) * t, out = Math.hypot(x - middle[0], z - middle[1]) / size
      const dense = smooth(0.62, 0.22, out + 0.1 * noise(x / 90, z / 90, 3)) * (size > 260 ? 1 : 0.35)
      if (run <= 0) {
        const quay = size > 400 && land.sea.at(x, z) < 34 // a terrace was built in one go: one depth, one height, one roof from end to end
        run = dense > 0.5 ? (quay ? 2 : 5) + Math.floor(8 * roll()) : dense > 0.2 && roll() < 0.6 ? 4 : roll() < 0.4 ? 2 : 1
        front = half + (dense > 0.5 ? 1.1 + 0.6 * roll() : 3.5 + 5 * roll())
        tint = roll(); high = quay ? 2.5 + 1.2 * roll() : roll() < 0.25 + 0.5 * dense ? 2 : roll() < 0.3 * dense ? 3 : 1.5
        deep = quay ? 10 + 3 * roll() : dense > 0.5 ? 8 + 1.6 * roll() : 7 + 2 * roll(); plot = quay ? 8 + 6 * roll() : dense > 0.5 ? 5.6 + 1.6 * roll() : run > 1 ? 6.5 + 1.5 * roll() : 8 + 5 * roll(); alike = roll() < 0.62
      }
      const w = plot * (alike ? 1 : 0.9 + 0.2 * roll()), d = deep
      const nx = -dz * side, nz = dx * side, mx = at + w / 2 - at, hx = x + dx * mx + nx * (front + d / 2), hz = z + dz * mx + nz * (front + d / 2)
      const yaw = Math.atan2(-dz * side, dx * side) + Math.PI // the front of a house looks along +z of its own
      if (roll() > 0.975 - 0.5 * smooth(0.6, 1.1, out) || land.sea.at(hx, hz) < 9 || land.wet(hx, hz) < 10 || taken.box(hx, hz, yaw, w - 0.5, d, false)) { at += 5 + 4 * roll(); run = 0; continue }
      taken.box(hx, hz, yaw, w, d + 1, true)
      const quay = land.sea.at(hx, hz) < 55, r = roll()
      const own = alike ? tint : roll(), wall = quay ? (r < 0.3 ? WHITE : r < 0.46 ? CREAM : r < 0.58 ? PINK : r < 0.7 ? BLUE : r < 0.82 ? YELLOW : STONE) : own < 0.27 ? WHITE : own < 0.46 ? CREAM : own < 0.84 ? STONE : own < 0.95 ? BRICK : YELLOW
      houses.push([hx, hz, yaw, w, d, high * 2.75 + 0.3, wall, roll()])
      if (roll() < 0.42) { // a lower part at the back
        const long = 3.2 + 1.8 * roll(), wide = Math.min(w * 0.75, 3.4 + 2 * roll()), e = d / 2 + long / 2 - 0.3, q = (w - wide) / 2 * (roll() < 0.5 ? 1 : -1), x2 = hx + nx * e + dx * q, z2 = hz + nz * e + dz * q
        if (!taken.box(x2 + nx, z2 + nz, yaw, wide - 1, long - 1, false)) { taken.box(x2, z2, yaw, wide, long, true); houses.push([x2, z2, yaw, wide, long, 2.55, wall, roll() * 0.4 + 0.6]) }
      }
      if (hedges && dense < 0.45 && roll() < 0.5) { // a hedge at the end of the garden
        const e = d / 2 + 11 + 5 * roll(), count = Math.floor((w + 5) / 1.7)
        if (!taken.box(hx + nx * e, hz + nz * e, yaw, w + 4, 2, false)) for (let k = 0; k < count; k++) { const q = (k / (count - 1) - 0.5) * (w + 5); trees.push([hx + nx * e + dx * q, hz + nz * e + dz * q, 0.17 + 0.05 * roll(), 2 + roll()]) }
      }
      for (let k = 1 + Math.floor(2.4 * roll()); k > 0; k--) { // what grows in the gardens behind
        const e = d / 2 + 5 + 14 * roll(), q = (roll() - 0.5) * (w + 3), tx = hx + nx * e + dx * q, tz = hz + nz * e + dz * q
        if (!taken.box(tx, tz, 0, 2.5, 2.5, false)) trees.push([tx, tz, roll() < 0.42 ? 0.62 + 0.42 * roll() : 0.34 + 0.26 * roll(), roll()])
      }
      run--
      at += w + (run > 0 ? 0.02 : dense > 0.5 ? 2 + 4 * roll() : 4 + 12 * roll())
    }
  }
  if (size > 400) for (const { points, half } of streets) if (half > 3) for (const side of [1, -1]) { // an avenue or two
    const line = evenly(points, 17)
    for (let i = 1; i < line.length - 1; i++) {
      const [a, b] = [line[i - 1], line[i + 1]], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, x = line[i][0] - (b[1] - a[1]) / l * side * (half + 0.9), z = line[i][1] + (b[0] - a[0]) / l * side * (half + 0.9)
      if (roll() < 0.6 && land.sea.at(x, z) > 24) trees.push([x, z, 0.5 + 0.2 * roll(), roll()])
    }
  }
  return { houses, trees }
}

/** Looks along the shore of the bay for a place that a harbour town would choose. */
export function findHarbour(land, wish) {
  const { sea, ground } = land
  let best = null
  for (let z = wish[1] - 3400; z < wish[1] + 3400; z += 40) for (let x = wish[0] - 3200; x < wish[0] + 3200; x += 40) {
    const d = sea.at(x, z)
    if (d < 0 || d > 40) continue
    const g = around(sea, x, z, 60), l = Math.hypot(g[0], g[1]) || 1, up = [g[0] / l, g[1] / l], side = [-up[1], up[0]]
    let rough = 0, room = 0
    for (let a = -2; a <= 2; a++) for (let b = 1; b <= 5; b++) {
      const px = x + up[0] * b * 110 + side[0] * a * 130, pz = z + up[1] * b * 110 + side[1] * a * 130, h = ground.at(px, pz)
      if (sea.at(px, pz) < 10) { room -= 1; continue }
      room++
      const s = around(ground, px, pz, 50)
      rough += Math.max(0, Math.hypot(s[0], s[1]) - 0.05) * 9 + Math.max(0, h - 14 * b - 6) * 0.03
    }
    let shelter = 0
    for (let a = 0; a < 16; a++) { const c = Math.cos(a * Math.PI / 8), s = Math.sin(a * Math.PI / 8); for (let r = 200; r < 3600; r += 200) if (sea.at(x + c * r, z + s * r) > 0) { shelter++; break } }
    const west = -up[0] < 0 ? 0.7 : 0 // the water lies to the west: the evening sun is behind it
    const score = room * 0.12 - rough * 0.5 + shelter * 0.16 + west - Math.hypot(x - wish[0], z - wish[1]) / 1900
    if (!best || score > best.score) best = { score, x, z, up, side }
  }
  return best
}

/** The quay: a straight-edged platform along the shore, and a pier that keeps the swell out. */
export function buildHarbour(land, spot) {
  const { sea } = land
  const slide = way => {
    const line = []
    let { x, z } = spot
    for (let i = 0; i < 34; i++) {
      const g = around(sea, x, z, 30), l = Math.hypot(g[0], g[1]) || 1, d = sea.at(x, z)
      x -= g[0] / l * d; z -= g[1] / l * d
      line.push([x, z])
      x += -g[1] / l * 8 * way; z += g[0] / l * 8 * way
    }
    return line
  }
  const shore = [...slide(-1).reverse(), ...slide(1).slice(1)]
  // A quay has few corners
  const corners = []
  for (let i = 0; i < 5; i++) {
    const p = shore[Math.round(i * (shore.length - 1) / 4)], g = around(sea, p[0], p[1], 40), l = Math.hypot(g[0], g[1]) || 1, off = i === 0 || i === 4 ? 2 : 11
    corners.push([p[0] - g[0] / l * off, p[1] - g[1] / l * off])
  }
  const quay = rounded(corners, 1)
  // The pier leaves from the end that lies nearer the open sea
  const open = p => { let far = 0; for (let a = 0; a < 32; a++) { const c = Math.cos(a * Math.PI / 16), s = Math.sin(a * Math.PI / 16); let r = 0; while (r < 5000 && sea.at(p[0] + c * r + c * 60, p[1] + s * r + s * 60) < 0) r += 100; far += r } return far }
  const flip = open(quay[0]) > open(quay[quay.length - 1]), end = flip ? quay[0] : quay[quay.length - 1], before = flip ? quay[1] : quay[quay.length - 2]
  const g = around(sea, end[0], end[1], 50), l = Math.hypot(g[0], g[1]) || 1, out = [-g[0] / l, -g[1] / l]
  let along = [before[0] - end[0], before[1] - end[1]]
  const q = Math.hypot(...along); along = [along[0] / q, along[1] / q]
  const pier = [[end[0] - out[0] * 8, end[1] - out[1] * 8]]
  let dir = [out[0] * 0.95 - along[0] * 0.3, out[1] * 0.95 - along[1] * 0.3], x = end[0], z = end[1]
  for (let i = 0; i < 31; i++) {
    const t = smooth(10, 24, i), to = [mix(out[0], along[0] * 0.85 + out[0] * 0.5, t), mix(out[1], along[1] * 0.85 + out[1] * 0.5, t)], m = Math.hypot(...to)
    dir = [dir[0] * 0.8 + to[0] / m * 0.2, dir[1] * 0.8 + to[1] / m * 0.2]
    const n = Math.hypot(...dir)
    x += dir[0] / n * 8; z += dir[1] / n * 8
    if (sea.at(x, z) > -14 && i > 6) break
    pier.push([x, z])
  }
  // Three floating stages for the boats, off the middle of the quay
  const stages = []
  const line = evenly(quay, 10)
  for (const share of [0.36, 0.5, 0.64]) {
    const i = Math.round(share * (line.length - 1)), a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)], m = Math.hypot(b[0] - a[0], b[1] - a[1])
    let n = [-(b[1] - a[1]) / m, (b[0] - a[0]) / m]
    if (n[0] * out[0] + n[1] * out[1] < 0) n = [-n[0], -n[1]]
    const long = 74 - 16 * Math.abs(share - 0.5) * 7
    stages.push([[line[i][0], line[i][1]], [line[i][0] + n[0] * long, line[i][1] + n[1] * long]])
  }
  return { quay, pier: evenly(relaxed(pier, 2), 8), stages, out, along }
}

/** Lamps at both sides of a street, in turn. */
export function lightStreets(streets, every, high) {
  const lamps = []
  for (const { points, half } of streets) {
    const line = evenly(points, every)
    if (line.length < 2) continue
    for (let i = 0; i < line.length; i++) {
      const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, side = i % 2 ? 1 : -1
      lamps.push([line[i][0] - (b[1] - a[1]) / l * side * (half + 0.5), line[i][1] + (b[0] - a[0]) / l * side * (half + 0.5), high, 0])
    }
  }
  return lamps
}
