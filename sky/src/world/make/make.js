// Makes the world out of one number. Runs in a worker (worker.js) or anywhere else: it knows nothing of a page.
import { Grid } from './erode.js'
import { TOWN, inland, shapeLand } from './land.js'
import { clamp, dice, mix, noise, smooth, unit2 } from './noise.js'
import { distances, evenly, lengthOf, rounded, toStretch, trace } from './lines.js'
import { findRivers, layFloors } from './rivers.js'
import { findPlaces, joinPlaces } from './roads.js'
import { journey } from '../../journey.js'
import { Taken, buildHarbour, buildHouses, findHarbour, layStreets, lightStreets } from './town.js'

/** Cells of each map, from the town outwards. A map has `n` by `n` of them, and each is four times as coarse as the one before. */
export const CELLS = [2, 8, 32, 128, 512]
/** Browsers keep the land that they have made (keep.js). Whoever changes what comes out of here gives it another number; a test asks for it. */
export const VERSION = 1
const QUAY = 2.4
const FARMS = 170

export function* makeWorld(seed = 7, { n = 1024 } = {}) {
  const land = shapeLand(seed), { wide, close } = land
  yield 'land'
  const rivers = findRivers(close, land.closeWater, 9e6, seed)
  const beyond = []
  for (const line of findRivers(wide, land.wideWater, 1.1e8, seed)) { // inside the near land they are known better
    let run = []
    for (const p of [...line, null]) if (p && !close.holds(p[0], p[1], 40)) run.push(p); else { if (run.length > 3) beyond.push(run); run = [] }
  }
  // Water has made the valleys, now the land behind the coast rises higher: the same factor for the land and its rivers
  const raise = (x, z) => 1 + 0.95 * smooth(1200, 11000, inland(x, z, seed)) * smooth(1500, 6500, Math.hypot(x - TOWN[0], z - TOWN[1]))
  const coarse = new Grid(256, 1024, wide.x0, wide.z0); for (let j = 0, k = 0; j < 256; j++) for (let i = 0; i < 256; i++, k++) coarse.data[k] = raise(coarse.x(i), coarse.z(j))
  for (const grid of [wide, close]) for (let j = 0, k = 0; j < grid.n; j++) for (let i = 0; i < grid.n; i++, k++) if (grid.data[k] > 0) grid.data[k] *= coarse.at(grid.x(i), grid.z(j))
  for (const line of [...rivers, ...beyond]) { let least = 1e9; for (const p of line) p[2] = least = Math.min(least, p[2] * coarse.at(p[0], p[1])) }
  layFloors(close, rivers)
  yield 'rivers'

  /** The ground before anything was built, without the sea's own floor. */
  const rim = (close.n - 1) * close.cell / 2, cx = close.x0 + rim, cz = close.z0 + rim, wideRim = (wide.n - 1) * wide.cell / 2, wx = wide.x0 + wideRim, wz = wide.z0 + wideRim
  const fold = (v, r) => { const w = 4 * r; v = ((v + r) % w + w) % w; return v > 2 * r ? 3 * r - v : v - r }
  const wild = (x, z, cell) => {
    const inside = Math.max(Math.abs(x - cx), Math.abs(z - cz)) / rim
    let h = 0
    if (inside < 1) h = close.soft(x, z)
    if (inside > 0.8) {
      const far = x < wx - wideRim * 0.98 ? -60 : wide.soft(wx + fold(x - wx, wideRim * 0.985), wz + fold(z - wz, wideRim * 0.985))
      h = mix(h, far, smooth(0.8, 0.99, inside))
    }
    if (h > -3) {
      const s = cell < 20 ? 2.2 : 1
      if (cell < 200) h += smooth(-1, 26, h) * (3.2 * noise(x / 210, z / 210, seed + 61) + s * 0.8 * noise(x / 74, z / 74, seed + 62))
      else h += smooth(0, 60, h) * 16 * noise(x / 1500, z / 1500, seed + 63)
      if (cell < 50) h += 0.5 * noise(x / 45, z / 45, seed + 64) * smooth(0.02, 1, Math.abs(h) + 0.02)
    }
    return h
  }

  // The harbour and its town, planned on a map of 16 m cells
  const plan = Grid.around(512, 16, TOWN[0], TOWN[1])
  for (let j = 0, k = 0; j < 512; j++) for (let i = 0; i < 512; i++, k++) plan.data[k] = wild(plan.x(i), plan.z(j), 16)
  const sea = new Grid(512, 16, plan.x0, plan.z0, distances(plan, plan.data)), banks = new Float32Array(512 * 512).fill(999)
  for (const line of rivers) trace(plan, line, 80, (k, d, s) => { banks[k] = Math.min(banks[k], d - line[s][3]) })
  const wetness = new Grid(512, 16, plan.x0, plan.z0, banks)
  const local = { close, ground: plan, sea, wet: (x, z) => wetness.at(x, z) }
  const spot = findHarbour(local, TOWN), harbour = buildHarbour(local, spot)
  const middle = [spot.x + spot.up[0] * 60, spot.z + spot.up[1] * 60]
  const front = evenly(harbour.quay, 12).map(([x, z]) => { const g = [sea.at(x + 20, z) - sea.at(x - 20, z), sea.at(x, z + 20) - sea.at(x, z - 20)], l = Math.hypot(...g) || 1; return [x + g[0] / l * 16, z + g[1] / l * 16] })
  const size = 620, streets = layStreets(local, middle, size, front, seed + 100)
  yield 'streets'

  // The house: at the edge of the town, on the slope, with the bay before it
  const taken = new Taken(middle[0], middle[1], 2300)
  let home = null
  for (let a = 0; a < 6.283; a += 0.035) for (let r = 330; r < 1250; r += 18) {
    const x = middle[0] + Math.cos(a) * r, z = middle[1] + Math.sin(a) * r, d = sea.at(x, z), h = plan.at(x, z)
    if (d < 95 || h < 24 || h > 74) continue
    const s = [(plan.at(x + 30, z) - plan.at(x - 30, z)) / 60, (plan.at(x, z + 30) - plan.at(x, z - 30)) / 60], steep = Math.hypot(...s)
    if (steep < 0.05 || steep > 0.24) continue
    let gap = 1e9
    for (const { points } of streets) for (let i = 0; i < points.length; i += 2) gap = Math.min(gap, Math.hypot(points[i][0] - x, points[i][1] - z))
    if (gap < 46 || gap > 230) continue
    // Which way it looks: downhill, but rather west, over the bay
    let look = [-s[0] / steep - 0.7, -s[1] / steep], l = Math.hypot(...look); look = [look[0] / l, look[1] / l]
    let view = 0, blocked = 0
    for (let q = 20; q < 400; q += 20) blocked = Math.max(blocked, plan.at(x + look[0] * q, z + look[1] * q) + 7 - h)
    for (let q = 60; q < 2600; q += 60) if (sea.at(x + look[0] * q, z + look[1] * q) < 0) view++
    const score = view * 0.05 - Math.abs(h - 42) * 0.02 - look[0] * 1.2 - Math.abs(steep - 0.12) * 5 - Math.abs(gap - 100) * 0.003 - Math.max(d - 230, 0) * 0.004 - Math.max(blocked, -8) * 0.12
    if (!home || score > home.score) home = { score, x, z, look, h }
  }
  home.yaw = Math.atan2(home.look[0], home.look[1])
  taken.box(home.x, home.z, home.yaw, 46, 52, true)
  const lane = (() => { // The way to it, from the nearest street
    let best = [1e9]
    for (const { points } of streets) for (const p of points) { const d = Math.hypot(p[0] - home.x, p[1] - home.z); if (d < best[0]) best = [d, p] }
    const back = [home.x - home.look[0] * 13 + home.look[1] * 9, home.z - home.look[1] * 13 - home.look[0] * 9]
    return { points: evenly(rounded([best[1], [mix(best[1][0], back[0], 0.6) - home.look[0] * 9, mix(best[1][1], back[1], 0.6) - home.look[1] * 9], back], 3), 6), half: 1.7, family: 1 }
  })()
  streets.push(lane)
  // The church takes its ground before the houses come
  let church = null
  for (let a = 0; a < 6.283; a += 0.06) for (let r = 90; r < 330; r += 14) {
    const x = middle[0] + Math.cos(a) * r, z = middle[1] + Math.sin(a) * r, d = sea.at(x, z)
    if (d < 70) continue
    let gap = 1e9
    for (const { points, half } of streets) for (let i = 1; i < points.length; i++) gap = Math.min(gap, toStretch(x, z, points[i - 1], points[i])[0] - half)
    const score = Math.min(gap, 30) * 0.1 + plan.at(x, z) * 0.02 - Math.abs(r - 190) * 0.008
    if (gap > 17 && (!church || score > church.score)) church = { score, x, z, yaw: Math.PI / 2 + 0.12 }
  }
  if (church) taken.box(church.x, church.z, church.yaw, 34, 44, true)
  const built = buildHouses(local, middle, size, streets, taken, seed + 200, { hedges: true })
  const houses = built.houses, trees = built.trees, lamps = [...lightStreets(streets.slice(1, -1), 27, 5.4), ...lightStreets([{ points: front, half: 6.3 }], 24, 5.4), ...evenly(harbour.quay, 21).map(([x, z]) => { const [a, b] = harbour.out; return [x - a * 1.2, z - b * 1.2, 6.2, 0] })]
  if (church) for (let i = 0; i < 12; i++) { const a = i / 12 * 6.283 + 0.3 * unit2(i, seed), r = 21 + 5 * unit2(i, 3); trees.push([church.x + Math.cos(a) * r, church.z + Math.sin(a) * r, 0.7 + 0.5 * unit2(i, 9), unit2(i, 11)]) }
  for (let i = 0, put = 0; i < 900 && put < 150; i++) { // trees on the greens
    const a = unit2(i, 21) * 6.283, r = size * Math.sqrt(unit2(i, 22)), x = middle[0] + Math.cos(a) * r, z = middle[1] + Math.sin(a) * r
    if (sea.at(x, z) < 14 || taken.box(x, z, 0, 9, 9, false)) continue
    trees.push([x, z, 0.6 + 0.6 * unit2(i, 23), unit2(i, 24)]); put++
  }
  // The garden of the house: trees that frame it, and a hedge round three of its sides
  const garden = (x, z, size, look) => { const [a, b] = home.look; trees.push([home.x + a * z + b * x, home.z + b * z - a * x, size, look]) }
  for (const [x, z, size, look] of [[-13.5, 1, 0.85, 0.2], [-10, -15, 1.15, 0.6], [5, -17, 1.05, 0.1], [17, -13, 1.2, 0.45], [19, 8, 0.7, 0.72], [-16.5, 16, 0.6, 0.3]]) garden(x, z, size, look)
  for (let i = 0; i < 88; i++) { const t = i / 88 * 114, [x, z] = t < 40 ? [-19.5, 21 - t] : t < 80 ? [-19.5 + (t - 40) * 1.05, -18.6] : [22.4, -18.6 + (t - 80)]; if (Math.abs(x - 22.4) < 1 && z > -7 && z < 1) continue; garden(x + unit2(i, 5) * 0.5, z + unit2(i, 6) * 0.5, 0.16 + 0.05 * unit2(i, 7), 2 + unit2(i, 8)) }
  yield 'town'

  // The country around it
  const places = findPlaces(land, { x: middle[0], z: middle[1] }, seed, 44)
  const roads = joinPlaces(land, [[middle[0], middle[1], size], ...places], seed)
  const inTown = [Infinity, Infinity, -Infinity, -Infinity]; for (const s of streets) if (s !== lane) for (const [x, z] of s.points) { inTown[0] = Math.min(inTown[0], x - 26); inTown[1] = Math.min(inTown[1], z - 26); inTown[2] = Math.max(inTown[2], x + 26); inTown[3] = Math.max(inTown[3], z + 26) }
  for (const road of roads) for (const way of [0, 1]) { // A road ends where the first street of the town begins
    const p = way ? road.points.slice().reverse() : road.points, stop = p.findIndex(q => q[0] > inTown[0] && q[0] < inTown[2] && q[1] > inTown[1] && q[1] < inTown[3] && streets.some(s => s !== lane && s.points.some(v => Math.hypot(v[0] - q[0], v[1] - q[1]) < 26)))
    if (stop <= 0 || Math.hypot(p[0][0] - middle[0], p[0][1] - middle[1]) < 700) continue
    const q = p[stop]
    let best = [1e9]
    for (const s of streets) for (const v of s.points) { const d = Math.hypot(v[0] - q[0], v[1] - q[1]); if (s !== lane && d < best[0]) best = [d, v] }
    road.points = [...p.slice(0, stop), best[1]]
  }
  const brooks = new Grid(close.n, close.cell, close.x0, close.z0, new Float32Array(close.n ** 2).fill(130))
  for (const line of rivers) trace(brooks, line, 130, (k, d, s) => { brooks.data[k] = Math.min(brooks.data[k], d - line[s][3]) })
  const country = [], open = { close, ground: { at: (x, z) => close.soft(x, z) }, wet: (x, z) => brooks.at(x, z) }
  open.sea = { at: (x, z) => close.soft(x, z) * 14 }
  for (const [x, z, reach] of places) {
    let first = null
    for (const road of roads) {
      const inside = road.points.filter(p => Math.hypot(p[0] - x, p[1] - z) < reach * 0.9)
      if (inside.length > (first?.length ?? 2)) first = inside
    }
    if (!first) continue
    const mid = first[first.length >> 1], ways = layStreets(open, mid, reach, evenly(first, 9), seed + Math.round(x))
    const spotted = new Taken(mid[0], mid[1], reach * 2.6), made = buildHouses(open, mid, reach, ways, spotted, seed + Math.round(z))
    houses.push(...made.houses); trees.push(...made.trees)
    country.push(...ways.slice(1)); lamps.push(...lightStreets(ways, reach > 250 ? 34 : 60, 5.4))
  }
  yield 'villages'

  // Farms: a house, two barns, a yard and trees, somewhere along a road or up its own track
  const roll = dice(seed + 9), farms = [], ofFarms = houses.length
  for (let tries = 0; farms.length < FARMS && tries < 6000; tries++) {
    const near = tries % 3 === 0, x = near ? TOWN[0] + (roll() - 0.5) * 14000 : close.x0 + roll() * 2 * rim, z = near ? TOWN[1] + (roll() - 0.5) * 14000 : close.z0 + roll() * 2 * rim, h = close.soft(x, z)
    if (h < 8 || h > 300) continue
    const s = close.slope(x, z, 60)
    if (Math.hypot(...s) > 0.12 || farms.some(f => Math.hypot(f[0] - x, f[1] - z) < 650) || Math.hypot(x - middle[0], z - middle[1]) < 900 || places.some(p => Math.hypot(p[0] - x, p[1] - z) < p[2] + 350)) continue
    let best = [1e9]
    for (const road of roads) for (let i = 0; i < road.points.length; i += 3) { const d = Math.hypot(road.points[i][0] - x, road.points[i][1] - z); if (d < best[0]) best = [d, road.points[i]] }
    if (best[0] < 60 || best[0] > 800) continue
    farms.push([x, z])
    const yaw = Math.floor(roll() * 8) * 0.785 + 0.2, c = Math.cos(yaw), q = Math.sin(yaw), put = (a, b, turn, w, d, high, look) => houses.push([x + a * c + b * q, z - a * q + b * c, yaw + turn, w, d, high, look, roll()])
    put(0, -13, 0, 12, 8, 5.2, roll() < 0.6 ? 0 : 2); put(17, 3, 1.57, 24, 11, 4.6, 7); put(-17, 4, 1.57, 17, 9, 4, roll() < 0.5 ? 7 : 2)
    if (roll() < 0.6) put(2, 21, 0, 28, 14, 5.5, 8)
    for (let i = 0; i < 7; i++) trees.push([x + (roll() - 0.5) * 70, z + (roll() - 0.5) * 24 - 34, 0.7 + 0.5 * roll(), roll()])
    lamps.push([x + 2 * c, z - 2 * q, 5, 1])
    const track = [], [px, pz] = best[1], turn = (roll() - 0.5) * 0.9
    for (let i = 0; i <= 8; i++) { const t = i / 8, w = Math.sin(t * Math.PI) * turn + 0.25 * Math.sin(t * 2 * Math.PI) * (turn > 0 ? 1 : -1); track.push([mix(px, x, t) - (z - pz) * w, mix(pz, z, t) + (x - px) * w]) }
    country.push({ points: evenly(rounded(track, 2), 16), half: 1.5 })
  }
  yield 'farms'

  // The hill that the display's own view stands on: high, some way behind the town, with town, bay and sea before it
  let hill = null
  for (let a = 0; a < 6.283; a += 0.05) for (let r = 1700; r < 4200; r += 60) {
    const x = middle[0] + Math.cos(a) * r, z = middle[1] + Math.sin(a) * r, h = close.soft(x, z)
    if (h < 40) continue
    const look = [middle[0] - x, middle[1] - z], west = -Math.cos(a) // it should look west
    let free = 0
    for (let t = 0.15; t < 1; t += 0.05) free = Math.max(free, close.soft(mix(x, middle[0], t), mix(z, middle[1], t)) - mix(h + 40, 10, t))
    const s = close.slope(x, z, 80), score = h * 0.012 - Math.max(free, -20) * 0.05 - Math.hypot(...s) * 3 - west * 1.1 - Math.abs(r - 2600) * 0.0004
    if (!hill || score > hill.score) hill = { score, x, z, look: Math.atan2(look[0], look[1]), h }
  }

  // Nothing grows where the flight to the house comes down
  const way = Array.from({ length: 60 }, (_, i) => journey(0.87 + 0.13 * i / 59, { home: { at: [home.x, 0, home.z], look: [home.look[0], 0, home.look[1]] }, town: { at: [middle[0], 0, middle[1]] } }).camera.position)
  for (let i = trees.length - 1; i >= 0; i--) { const [x, z] = trees[i], near = way.findIndex(p => Math.hypot(p[0] - x, p[2] - z) < 11); if (near >= 0) trees.splice(i, 1) }

  // The maps, from the town outwards
  const halfway = [(middle[0] + home.x) / 2 + harbour.out[0] * 160, (middle[1] + home.z) / 2 + harbour.out[1] * 160]
  const centres = [halfway, [middle[0] + 300, middle[1]], [middle[0] + 1500, middle[1] - 1500], [9000, -62000], [9000, -62000]]
  const ways = [...streets.map(s => ({ ...s, town: true })), ...country, ...roads], maps = []
  const edge = [...harbour.quay], back = harbour.quay.map(([x, z]) => { const g = [sea.at(x + 20, z) - sea.at(x - 20, z), sea.at(x, z + 20) - sea.at(x, z - 20)], l = Math.hypot(...g) || 1; return [x + g[0] / l * 62, z + g[1] / l * 62] })
  const yard = [...edge, ...back.reverse()]
  const insideYard = (x, z) => { let inside = false; for (let i = 0, j = yard.length - 1; i < yard.length; j = i++) if ((yard[i][1] > z) !== (yard[j][1] > z) && x < (yard[j][0] - yard[i][0]) * (z - yard[i][1]) / (yard[j][1] - yard[i][1]) + yard[i][0]) inside = !inside; return inside }
  for (let level = 0; level < CELLS.length; level++) {
    const cell = CELLS[level], map = Grid.around(n, cell * 1024 / n, ...centres[level]), size2 = n * n, step = map.cell
    const height = map.data
    for (let j = 0, k = 0; j < n; j++) for (let i = 0; i < n; i++, k++) height[k] = wild(map.x(i), map.z(j), step)
    yield 'map ' + level
    const shore = distances(map, height), water = shore
    if (level < 3) {
      // Cliffs where high land meets the open sea, and the quay's straight edge
      for (let j = 0, k = 0; j < n; j++) for (let i = 0; i < n; i++, k++) {
        if (shore[k] <= 0 || shore[k] > 420 || level > 1) continue
        const x = map.x(i), z = map.z(j), bold = smooth(0.1, 0.24, height[k] / (shore[k] + 24)) * smooth(-0.5, 0.3, noise(x / 260, z / 260, seed + 71) + 0.3) * smooth(330, 520, Math.hypot(x - middle[0], z - middle[1]))
        height[k] += bold * 13 * smooth(1, 15, shore[k] + 3 * noise(x / 17, z / 17, seed + 72)) * (1 - smooth(70, 420, shore[k]))
      }
      const reach = Math.max(60, step * 3)
      const near = new Float32Array(size2).fill(1e6)
      trace(map, [...yard, yard[0]], reach, (k, d) => { if (d < near[k]) near[k] = d })
      for (let k = 0; k < size2; k++) if (near[k] < 1e6) {
        const x = map.x(k % n), z = map.z(Math.floor(k / n)), inside = insideYard(x, z), d = inside ? near[k] : -near[k]
        water[k] = Math.max(water[k], d)
        if (inside) height[k] = mix(Math.max(height[k], QUAY), QUAY, smooth(62, 14, near[k]) * smooth(9, 3, height[k]))
        else if (water[k] > 0 && near[k] < 60) height[k] = Math.max(height[k], QUAY * smooth(50, 2, near[k]))
      }
    }
    // Rivers: the surface is the water's, and the bank is where it ends
    const bank = Math.max(130, 2.2 * step) // no distance is larger than this: a jump would look like a shore from afar
    for (const line of level < 3 ? rivers : level === 3 ? [...rivers, ...beyond] : beyond) trace(map, line, a => a[3] * 1.3 + bank, (k, d, s, t) => {
      const w = line[s][3] + (line[s + 1][3] - line[s][3]) * t, surface = line[s][2] + (line[s + 1][2] - line[s][2]) * t, off = d - w * (1 + (level < 3 ? 0.25 * noise(map.x(k % n) / 60, map.z((k / n) | 0) / 60, seed + 81) : 0))
      if (off < water[k]) { water[k] = off; if (off < step * 0.35 && height[k] > 0) height[k] = Math.min(height[k], surface) }
    })
    for (let k = 0; k < size2; k++) if (water[k] > bank) water[k] = bank
    for (let k = 0; k < size2; k++) if (water[k] < 0 && height[k] < 0.5) height[k] = 0; else if (height[k] < 0.25 && water[k] >= 0) height[k] = 0.25
    // What is paved
    const paved = new Float32Array(size2).fill(400)
    for (const { points, half, town } of level < 4 ? ways : roads) trace(map, points, half + Math.max(16, 2.5 * step), (k, d) => { if (d - half < paved[k]) paved[k] = d - half })
    if (level < 3) trace(map, front, 15, (k, d) => { if (d - 13 < paved[k]) paved[k] = d - 13 })
    // Where people live, and how much light their lamps throw on the ground
    const lived = new Float32Array(size2), lit = new Float32Array(size2)
    const splat = (x, z, reach, put) => {
      const i0 = Math.max(0, Math.ceil((x - reach - map.x0) / step)), i1 = Math.min(n - 1, Math.floor((x + reach - map.x0) / step)), j0 = Math.max(0, Math.ceil((z - reach - map.z0) / step)), j1 = Math.min(n - 1, Math.floor((z + reach - map.z0) / step))
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) put(j * n + i, Math.hypot(map.x(i) - x, map.z(j) - z))
    }
    if (level < 4) {
      const reach = Math.max(34, step * 1.5)
      houses.forEach((h, i) => splat(h[0], h[1], reach, (k, d) => { lived[k] = Math.max(lived[k], smooth(reach, 12, d) * (i < ofFarms ? 1 : 0.46)) })) // a farm is no village: below a half, nobody paints roofs there
      if (step < 20) for (const h of built.houses) splat(h[0], h[1], 84, (k, d) => { lived[k] = Math.max(lived[k], 0.56 * smooth(84, 50, d)) }) // greens between the streets, not corn
      const pool = Math.max(34, step * 1.4), even = Math.min(1, (26 / step) ** 2)
      for (const l of lamps) splat(l[0], l[1], pool, (k, d) => { lit[k] += (step > 10 ? even * Math.max(0, 1 - d / pool) : Math.max(0, 1 - d / pool) ** 1.5 / (1 + (d / 12) ** 2)) * (l[3] ? 0.6 : 1) })
    }
    // How high the houses stand, in steps of 12.5 cm, for the shadows they throw
    const tall = new Uint8Array(size2)
    const [lx, lz] = home.look, holy = church ? [[church.x, church.z, church.yaw, 24, 10.5, 6.5], [church.x - 15 * Math.cos(church.yaw), church.z + 15 * Math.sin(church.yaw), church.yaw, 7, 7, 17.5]] : []
    if (level < 2) for (const [x, z, yaw, w, d, high] of [...houses, ...holy, [home.x - lx, home.z - lz, home.yaw + Math.PI / 2, 12, 8, 3.75], [home.x + lz * 8.2 - lx * 3.6, home.z - lx * 8.2 - lz * 3.6, home.yaw, 8.6, 5.2, 3]]) {
      const c = Math.cos(yaw), q = Math.sin(yaw)
      splat(x, z, Math.hypot(w, d) / 2 + step, k => {
        const u = map.x(k % n) - x, v = map.z(Math.floor(k / n)) - z, a = Math.abs(u * c - v * q), b = Math.abs(u * q + v * c)
        const cover = clamp((w / 2 - a) / step + 0.5) * clamp((d / 2 - b) / step + 0.5)
        if (cover > 0) tall[k] = Math.max(tall[k], cover * (high + Math.max(0, d / 2 - b) * 0.8) * 8)
      })
    }
    // The ground under the house is level
    if (level < 2) splat(home.x, home.z, 30, (k, d) => { height[k] = mix(home.h, height[k], smooth(12, 29, d)) })
    maps.push({ cell: step, n, x0: map.x0, z0: map.z0, height, water, paved, lived, lit, tall })
    yield 'map ' + level + ' done'
  }

  const at = (x, z) => { for (const m of maps) { const g = new Grid(m.n, m.cell, m.x0, m.z0, m.height); if (g.holds(x, z, 6)) return g.at(x, z) } return 0 }
  const [lights, cities] = farLights(wide, close, seed)
  yield 'lights'
  return {
    seed, maps, cities, houses: flat(houses), trees: flat(trees), lamps: flat(lamps), lights, ways: ways.filter(w => lengthOf(w.points) > 120).map(w => ({ points: flat(evenly(w.points, 12)), half: w.half, town: !!w.town })),
    harbour: { quay: harbour.quay, pier: harbour.pier, stages: harbour.stages, top: QUAY, out: harbour.out }, church: church && { x: church.x, z: church.z, yaw: church.yaw, y: at(church.x, church.z) },
    home: { x: home.x, z: home.z, y: at(home.x, home.z), yaw: home.yaw, look: home.look }, hill: { x: hill.x, z: hill.z, y: at(hill.x, hill.z), look: hill.look }, town: { x: middle[0], z: middle[1], up: spot.up }, places,
  }
}

const flat = rows => Float32Array.from(rows.flat())

/** Lights of towns that are too far away to be built: [x, z, strength, tint] */
function farLights(wide, close, seed) {
  const roll = dice(seed + 77), out = [], cities = []
  for (let tries = 0; tries < 9000 && cities.length < 190; tries++) {
    const x = wide.x0 + roll() * wide.n * wide.cell, z = wide.z0 + roll() * wide.n * wide.cell, h = wide.at(x, z)
    if (h < 3 || h > 420 || close.holds(x, z, -4)) continue
    let shore = 0
    for (let a = 0; a < 8; a++) if (wide.at(x + Math.cos(a * 0.785) * 2600, z + Math.sin(a * 0.785) * 2600) < 0) shore++
    if (roll() > 0.15 + shore * 0.35 + smooth(160, 20, h) * 0.3) continue
    if (cities.some(c => Math.hypot(c[0] - x, c[1] - z) < 2600 + 1500 * c[2])) continue
    cities.push([x, z, 0.25 + 2.6 * roll() ** 4])
  }
  for (const [x, z, big] of cities) {
    const reach = 420 + 1500 * big, count = Math.round(26 + 240 * big), arms = 3 + Math.floor(4 * roll()), turn = roll() * 6.283
    for (let i = 0; i < count; i++) {
      let px, pz
      if (roll() < 0.45) { const a = turn + Math.floor(roll() * arms) / arms * 6.283, r = reach * 1.5 * Math.sqrt(roll()) * roll(), b = a + 0.5 * noise(r / 900, a, 3); px = x + Math.cos(b) * r; pz = z + Math.sin(b) * r } else {
        const g = 210, a = Math.sqrt(-2 * Math.log(roll() + 1e-6)) * reach * 0.42, b = roll() * 6.283; let u = Math.cos(b) * a, v = Math.sin(b) * a
        if (roll() < 0.5) u = Math.round(u / g) * g; else v = Math.round(v / g) * g
        px = x + u * Math.cos(turn) - v * Math.sin(turn); pz = z + u * Math.sin(turn) + v * Math.cos(turn)
      }
      if (wide.at(px, pz) < 1) continue
      out.push(px, pz, 0.5 + roll() * (roll() < 0.06 ? 5 : 1.2), roll())
    }
  }
  return [Float32Array.from(out), cities]
}
