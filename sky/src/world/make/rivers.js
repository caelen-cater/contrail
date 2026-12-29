// Rivers and brooks, from what drains where. A river is a line of [x, z, level, half its width].
import { clamp, noise, smooth } from './noise.js'
import { evenly, relaxed, rounded, trace } from './lines.js'

const half = area => 1.2 + 0.00095 * Math.sqrt(area)

/** Every river of a grid that drains more than `least` square metres, from its source to the sea or to a larger one. */
export function findRivers(grid, water, least, seed, keep = () => true) {
  const { n, data } = grid, { down, area, order } = water, size = n * n
  const fed = new Uint8Array(size), used = new Int32Array(size).fill(-1), rivers = []
  for (let i = 0; i < size; i++) { const k = order[i]; if (area[k] > least && down[k] !== k) fed[down[k]] = 1 }
  const heads = []
  for (let k = 0; k < size; k++) if (area[k] > least && !fed[k] && data[k] > 0) heads.push(k)
  // The one that drains most goes first and keeps its name to the sea
  const longest = heads.map(k => { let count = 0, q = k; while (down[q] !== q && data[q] > 0 && count < 4000) { q = down[q]; count++ } return [count, k] }).sort((a, b) => b[0] - a[0])
  for (const [, head] of longest) {
    const line = []
    let k = head, level = 1e9
    for (;;) {
      const x = grid.x(k % n), z = grid.z(Math.floor(k / n))
      level = Math.min(level, data[k])
      line.push([x, z, Math.max(level, 0), half(area[k])])
      if (used[k] >= 0 || down[k] === k || data[k] <= -2) break
      used[k] = rivers.length
      k = down[k]
    }
    if (line.length < 6 || !keep(line)) continue
    const cell = grid.cell
    let bent = evenly(rounded(relaxed(line, 3), 1), cell * 0.7)
    // Where the land is flat a river wanders
    bent = bent.map(([x, z, h, w], i) => {
      const a = bent[Math.max(0, i - 3)], b = bent[Math.min(bent.length - 1, i + 3)], along = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
      const flat = smooth(0.012, 0.002, Math.abs(a[2] - b[2]) / along) * smooth(0, 6, Math.min(i, bent.length - 1 - i)) * (h > 0.4 ? 1 : 0.2)
      const wide = 26 + w * 2.4, turn = (noise(i * cell * 0.7 / (wide * 7), 7.3, seed + 3) + 0.6 * noise(i * cell * 0.7 / (wide * 3.4), 1.3, seed + 4)) * wide * 1.7 * flat
      return [x - (b[1] - a[1]) / along * turn, z + (b[0] - a[0]) / along * turn, h, w]
    })
    rivers.push(evenly(rounded(bent, 1), Math.max(10, cell * 0.3)))
  }
  return rivers
}

/** Makes room for the rivers: a flat floor beside them, a little above the water. */
export function layFloors(grid, rivers) {
  const near = new Float32Array(grid.n ** 2).fill(1e9), level = new Float32Array(grid.n ** 2)
  for (const line of rivers) trace(grid, line, (a) => a[3] * 9 + 110 + grid.cell, (k, d, s, t) => {
    const w = line[s][3], share = Math.max(d - w, 0) / (w * 8 + 110)
    if (share < near[k]) { near[k] = share; level[k] = line[s][2] + (line[s + 1][2] - line[s][2]) * t }
  })
  for (let k = 0; k < near.length; k++) if (near[k] < 1 && grid.data[k] > -1) {
    const floor = level[k] + 0.9 + near[k] * 5
    grid.data[k] = floor + (grid.data[k] - floor) * smooth(0.1, 1, near[k])
  }
}
