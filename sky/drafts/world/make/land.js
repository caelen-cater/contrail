// The lie of the land: where the sea is, how high the hills rise, and what water makes of it.
import { Grid, erode } from './erode.js'
import { clamp, mix, noise, smooth, waves } from './noise.js'

/** Where the town is meant to be: 26 km ahead of the place over which a flight starts. The town looks for its own spot nearby. */
export const TOWN = [3200, -26000]
/** How far the sea has risen into the valleys since they were cut. It makes the inlets and the long mouths of rivers. */
const DROWNED = 19

const bump = (x, z, cx, cz, r) => Math.exp(-((x - cx) ** 2 + (z - cz) ** 2) / (2 * r * r))

/** Metres inland (positive) or out at sea (negative), roughly: the coast before water has worked on it. */
export function inland(x, z, seed) {
  const [tx, tz] = TOWN
  const calm = 1 - 0.8 * bump(x, z, tx, tz, 5200)
  const u = x + 2600 * noise(x / 11000, z / 11000, seed + 7) * calm, v = z + 2600 * noise(x / 11000, z / 11000, seed + 8) * calm
  let c = u - 1500
  c -= calm * (12500 * noise(v / 61000, 0.3, seed) + 7200 * noise(v / 21000, 4.7, seed + 1))
  c += calm * (5200 * noise(u / 15000, v / 15000, seed + 2) + 2600 * noise(u / 5600, v / 5600, seed + 3)) + 900 * noise(u / 2300, v / 2300, seed + 4) + 420 * noise(x / 900, z / 900, seed + 5)
  // The bay: open to the west, with a headland on either side, and narrower where the river comes in
  c -= 5600 * bump(x, z, tx - 1700, tz + 350, 1350) + 2300 * bump(x, z, tx + 100, tz + 420, 800)
  c += 4200 * bump(x, z, tx - 2300, tz - 2500, 1050) + 3600 * bump(x, z, tx - 1900, tz + 3500, 1100)
  // A small island in the mouth of the bay, and a larger one further out
  const rough = 1 + 0.8 * noise(x / 700, z / 700, seed + 6) + 0.6 * noise(x / 2300, z / 2300, seed + 9)
  return Math.max(c, 1500 * rough * bump(x, z, tx - 5600, tz + 300, 420) - 1000, 9000 * rough * bump(x, z, tx - 19000, tz - 21000, 2600) - 5200)
}

/** The river's bed before there was a river: from the hills down to the bay. 0 in the middle, 1 at the sides of its valley. */
function valley(x, z) {
  const [tx, tz] = TOWN, along = clamp((x - tx) / 46000, 0, 1)
  const course = tz + 420 + 2300 * Math.sin(along * 9) * smooth(0, 0.12, along) - 9000 * along * along
  return x < tx - 900 ? 1 : smooth(0, 1, Math.abs(z - course) / (650 + 2600 * along))
}

/** The land as it was before water cut into it: rolling heights that end at the sea, hills behind them, mountains far away. */
function before(x, z, c, seed) {
  const [tx, tz] = TOWN
  const broad = noise(x / 21000, z / 21000, seed + 11), fine = noise(x / 4300, z / 4300, seed + 12), small = noise(x / 1300, z / 1300, seed + 14)
  let h = 96 + 0.0034 * Math.max(c, 0) + 52 * broad + 72 * fine + 34 * small
  const ridge = 1 - Math.abs(noise(x / 17000, z / 26000, seed + 15))
  h += smooth(5000, 21000, c + 9000 * broad) * (120 + 520 * ridge * ridge)
  h += smooth(38000, 90000, c + 16000 * noise(x / 40000, z / 40000, seed + 16)) * (300 + 950 * ridge)
  h += 120 * bump(x, z, tx + 300, tz - 2100, 850) + 105 * bump(x, z, tx + 900, tz + 2500, 900) + 60 * bump(x, z, tx - 2300, tz - 2500, 700)
  h = mix(12 + 0.004 * Math.max(x - tx, 0), h, mix(0.06, 1, valley(x, z)))
  return mix(-DROWNED, h, smooth(-700, 650 - 330 * fine, c))
}

/** The coast before erosion, in cells of 512 m (wide) or 256 m (near): finer grids look it up there. */
function shoreOf(grid, seed) {
  const shore = new Grid(grid.n, grid.cell, grid.x0, grid.z0)
  for (let j = 0, k = 0; j < grid.n; j++) for (let i = 0; i < grid.n; i++, k++) shore.data[k] = inland(grid.x(i), grid.z(j), seed)
  return shore
}

function start(grid, shore, seed, from, fresh) {
  const { n, data } = grid, fixed = new Uint8Array(n * n), up = new Float32Array(n * n)
  for (let j = 0, k = 0; j < n; j++) for (let i = 0; i < n; i++, k++) {
    const x = grid.x(i), z = grid.z(j), c = shore.at(x, z)
    if (c <= -700) { fixed[k] = 1; data[k] = -DROWNED + Math.max(-70, (c + 700) * 0.009); continue }
    up[k] = 24 + 100 * smooth(9000, 60000, c)
    if (fresh) data[k] = before(x, z, c, seed)
    if (from && (i === 0 || j === 0 || i === n - 1 || j === n - 1)) { fixed[k] = 1; data[k] = from.soft(x, z) }
  }
  return { fixed, lift: up }
}

/** Twice as fine, and a little bent: straight valleys are a habit of the grid, not of water. */
function finer(grid, seed) {
  const { n, cell } = grid, next = new Grid(n * 2, cell / 2, grid.x0 - cell / 4, grid.z0 - cell / 4)
  for (let j = 0, k = 0; j < next.n; j++) for (let i = 0; i < next.n; i++, k++) {
    const x = next.x(i), z = next.z(j), u = x / cell / 7, v = z / cell / 7
    next.data[k] = grid.soft(x + 1.6 * cell * noise(u, v, seed + 31), z + 1.6 * cell * noise(u, v, seed + 32)) + cell * 0.006 * noise(x / cell, z / cell, seed + 33)
  }
  return next
}

/** The wide land (262 km) and the near one (65 km) in finer cells, both with their rivers. */
export function shapeLand(seed, { far = 512, near = 1024, say = () => {} } = {}) {
  let wide = null, wideWater = null
  const wideShore = shoreOf(Grid.around(far, 262144 / far, 9000, -62000), seed), nearShore = shoreOf(Grid.around(near / 4, 65536 / (near / 4), TOWN[0] + 1500, TOWN[1] - 14000), seed)
  for (let n = far / 8, level = 0; n <= far; n *= 2, level++) {
    wide = level ? finer(wide, seed + level) : Grid.around(n, 262144 / n, 9000, -62000)
    const { fixed, lift } = start(wide, wideShore, seed, null, !level)
    wideWater = erode(wide, { fixed, lift, steps: [30, 14, 10, 8][level], pace: [0.11, 0.12, 0.12, 0.12][level], gentle: 60000, creep: 0.1 })
    say('wide', n)
  }
  let close = null, water = null
  for (let n = near / 4, level = 0; n <= near; n *= 2, level++) {
    if (level) close = finer(close, seed + 5 + level)
    else {
      close = Grid.around(n, 65536 / n, TOWN[0] + 1500, TOWN[1] - 14000)
      for (let j = 0, k = 0; j < n; j++) for (let i = 0; i < n; i++, k++) close.data[k] = mix(before(close.x(i), close.z(j), inland(close.x(i), close.z(j), seed), seed), wide.soft(close.x(i), close.z(j)), 0.9)
    }
    const { fixed, lift } = start(close, nearShore, seed, wide, false)
    water = erode(close, { fixed, lift, inflow: rainFromOutside(close, wide, wideWater), steps: [12, 6, 4][level], pace: [0.2, 0.14, 0.07][level], gentle: 40000, creep: 0.16 })
    say('near', n)
  }
  return { wide, wideWater, close, closeWater: water }
}

/** What drains into the near land from outside, put into the cells of its rim. */
function rainFromOutside(close, wide, water) {
  const inflow = new Float32Array(close.n ** 2), m = wide.n
  for (let k = 0; k < m * m; k++) {
    const to = water.down[k]
    if (to === k) continue
    const x = wide.x(k % m), z = wide.z(Math.floor(k / m)), u = wide.x(to % m), v = wide.z(Math.floor(to / m))
    if (close.holds(x, z) || !close.holds(u, v, 1)) continue
    const i = clamp(Math.round((u - close.x0) / close.cell), 1, close.n - 2), j = clamp(Math.round((v - close.z0) / close.cell), 1, close.n - 2)
    inflow[j * close.n + i] += water.area[k]
  }
  return inflow
}
