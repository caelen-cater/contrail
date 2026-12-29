// Land that water has shaped. Rain runs downhill cell by cell, every cell knows how much land drains through it, and
// the land sinks where much water runs over a steep place while the whole rises from below. The step in time is solved
// from the mouths upwards (Braun and Willett, 2013, "A very efficient O(n), implicit and parallel method to solve the
// stream power equation"), so that thirty large steps are enough for valleys, spurs and rivers that all lead to the sea.

import { hash2, unit2 } from './noise.js'

const SQ = Math.SQRT2
const DX = [1, 1, 0, -1, -1, -1, 0, 1], DY = [0, 1, 1, 1, 0, -1, -1, -1], FAR = [1, SQ, 1, SQ, 1, SQ, 1, SQ]

/** A grid of heights: n by n cells of `cell` metres, the middle of cell 0,0 at x0, z0. */
export class Grid {
  constructor(n, cell, x0, z0, data = new Float32Array(n * n)) { Object.assign(this, { n, cell, x0, z0, data }) }
  static around(n, cell, x, z) { return new Grid(n, cell, x - (n - 1) / 2 * cell, z - (n - 1) / 2 * cell) }
  x(i) { return this.x0 + i * this.cell }
  z(j) { return this.z0 + j * this.cell }
  holds(x, z, rim = 0) {
    const u = (x - this.x0) / this.cell, v = (z - this.z0) / this.cell
    return u >= rim && v >= rim && u <= this.n - 1 - rim && v <= this.n - 1 - rim
  }
  /** Straight lines between the cells. */
  at(x, z) {
    const { n, data } = this
    const u = Math.min(Math.max((x - this.x0) / this.cell, 0), n - 1.001), v = Math.min(Math.max((z - this.z0) / this.cell, 0), n - 1.001)
    const i = u | 0, j = v | 0, s = u - i, t = v - j, k = j * n + i
    return (data[k] * (1 - s) + data[k + 1] * s) * (1 - t) + (data[k + n] * (1 - s) + data[k + n + 1] * s) * t
  }
  /** A soft curve through the neighbourhood (cubic B-spline), without the creases of `at`. */
  soft(x, z) {
    const { n, data } = this
    const u = Math.min(Math.max((x - this.x0) / this.cell, 1), n - 2.001), v = Math.min(Math.max((z - this.z0) / this.cell, 1), n - 2.001)
    const i = u | 0, j = v | 0, s = u - i, t = v - j
    const p = 1 - s, a0 = p * p * p / 6, a1 = (3 * s * s * s - 6 * s * s + 4) / 6, a3 = s * s * s / 6, a2 = 1 - a0 - a1 - a3
    const q = 1 - t, b0 = q * q * q / 6, b1 = (3 * t * t * t - 6 * t * t + 4) / 6, b3 = t * t * t / 6, b2 = 1 - b0 - b1 - b3
    const k = j * n + i - 1, a = k - n, c = k + n, d = c + n // written out, because this is asked millions of times
    return b0 * (a0 * data[a] + a1 * data[a + 1] + a2 * data[a + 2] + a3 * data[a + 3]) + b1 * (a0 * data[k] + a1 * data[k + 1] + a2 * data[k + 2] + a3 * data[k + 3])
      + b2 * (a0 * data[c] + a1 * data[c + 1] + a2 * data[c + 2] + a3 * data[c + 3]) + b3 * (a0 * data[d] + a1 * data[d + 1] + a2 * data[d + 2] + a3 * data[d + 3])
  }
  /** The slope, dh/dx and dh/dz. */
  slope(x, z, reach = this.cell) {
    return [(this.soft(x + reach, z) - this.soft(x - reach, z)) / (2 * reach), (this.soft(x, z + reach) - this.soft(x, z - reach)) / (2 * reach)]
  }
}

/** Opens every hollow: from its floor, the lowest way out is looked for and cut, so that all water reaches the sea. */
function open(h, n, fixed) {
  const size = n * n, seen = new Int32Array(size), from = new Int32Array(size)
  let heap = new Int32Array(4096), stamp = 0
  for (let k = n + 1; k < size - n - 1; k++) {
    if (fixed[k]) continue
    const floor = h[k]
    if (h[k - 1] < floor || h[k + 1] < floor || h[k - n] < floor || h[k + n] < floor || h[k - n - 1] < floor || h[k - n + 1] < floor || h[k + n - 1] < floor || h[k + n + 1] < floor) continue
    let count = 0, end = -1
    stamp++
    const push = q => {
      if (count + 2 > heap.length) { const more = new Int32Array(heap.length * 2); more.set(heap); heap = more }
      let i = ++count
      while (i > 1 && h[heap[i >> 1]] > h[q]) { heap[i] = heap[i >> 1]; i >>= 1 }
      heap[i] = q
    }
    seen[k] = stamp; from[k] = k; push(k)
    while (count) {
      const q = heap[1], last = heap[count--]
      if (count) {
        let i = 1
        for (;;) { let c = i * 2; if (c > count) break; if (c < count && h[heap[c + 1]] < h[heap[c]]) c++; if (h[heap[c]] >= h[last]) break; heap[i] = heap[c]; i = c }
        heap[i] = last
      }
      if (q !== k && (h[q] < floor || fixed[q])) { end = q; break }
      const x = q % n, y = (q / n) | 0
      if (x === 0 || y === 0 || x === n - 1 || y === n - 1) { end = q; break }
      for (let d = 0; d < 8; d++) { const p = q + DX[d] + DY[d] * n; if (seen[p] !== stamp) { seen[p] = stamp; from[p] = q; push(p) } }
    }
    if (end < 0) continue
    let length = 0
    for (let q = end; q !== k; q = from[q]) length++
    const low = Math.min(h[end], floor - 1e-3), drop = (floor - low) / length
    let i = 1
    for (let q = from[end]; q !== k; q = from[q], i++) h[q] = Math.min(h[q], low + drop * i)
  }
}

/**
 * Lets water work on `grid`.
 *   fixed   1 where the height is given: the sea, and the rim
 *   lift    how fast each cell rises, over how easily it wears: the slope of a brook that drains a square metre
 *   inflow  land beyond the rim that drains into a cell, in square metres, or null
 *   gentle  land in square metres that counts as drained everywhere: large makes round hills, small makes sharp ones
 * Returns { down, area, order }: the cell each cell drains to, the land behind it, and the cells from the mouths upwards.
 */
export function erode(grid, { fixed, lift, inflow, steps, pace, gentle, creep = 0.1, openEvery = 4 }) {
  const { n, cell, data: h } = grid, size = n * n
  const down = new Int32Array(size), far = new Float32Array(size), area = new Float32Array(size), order = new Int32Array(size)
  const count = new Int32Array(size + 1), givers = new Int32Array(size), stack = new Int32Array(size), other = new Float32Array(size)
  const land = cell * cell
  // Water does not know about our grid: each cell prefers some directions a little, so that valleys do not run along rows
  const taste = new Float32Array(256 * 8)
  for (let i = 0; i < taste.length; i++) taste[i] = (0.72 + 0.56 * unit2(i, 77)) / FAR[i & 7]
  const own = new Uint16Array(size), off = Int32Array.from(DX, (x, d) => x + DY[d] * n), wide = Float32Array.from(FAR, f => f * cell)
  for (let k = 0; k < size; k++) own[k] = (hash2(k, 5) & 255) * 8
  for (let step = 0; step <= steps; step++) {
    if (step % openEvery === 0 || step === steps) open(h, n, fixed)
    for (let k = 0; k < size; k++) {
      down[k] = k
      if (fixed[k]) continue
      const here = h[k], mine = own[k], x = k % n, rim = k < n || k >= size - n || x === 0 || x === n - 1
      let best = 0, to = -1
      for (let d = 0; d < 8; d++) {
        if (rim && (x + DX[d] < 0 || x + DX[d] >= n || k + DY[d] * n < 0 || k + DY[d] * n >= size)) continue
        const s = (here - h[k + off[d]]) * taste[mine + d]
        if (s > best) { best = s; to = d }
      }
      if (to >= 0) { down[k] = k + off[to]; far[k] = wide[to] }
    }
    count.fill(0)
    for (let k = 0; k < size; k++) if (down[k] !== k) count[down[k] + 1]++
    for (let k = 0; k < size; k++) count[k + 1] += count[k]
    for (let k = 0; k < size; k++) other[k] = count[k]
    for (let k = 0; k < size; k++) if (down[k] !== k) givers[other[down[k]]++] = k
    let put = 0
    for (let root = 0; root < size; root++) {
      if (down[root] !== root) continue
      let top = 0
      stack[top++] = root
      while (top) {
        const k = stack[--top]
        order[put++] = k
        for (let g = count[k]; g < count[k + 1]; g++) stack[top++] = givers[g]
      }
    }
    for (let k = 0; k < size; k++) area[k] = land + (inflow ? inflow[k] : 0)
    for (let i = size - 1; i >= 0; i--) { const k = order[i]; if (down[k] !== k) area[down[k]] += area[k] }
    if (step === steps) break
    for (let i = 0; i < size; i++) {
      const k = order[i]
      if (fixed[k] || down[k] === k) { if (!fixed[k]) h[k] += lift[k] * pace * 0.2; continue }
      const f = pace * Math.sqrt(area[k] + gentle) / far[k]
      h[k] = (h[k] + lift[k] * pace + f * h[down[k]]) / (1 + f)
    }
    if (creep) {
      for (let y = 1; y < n - 1; y++) for (let x = 1; x < n - 1; x++) { const k = y * n + x; other[k] = h[k] + creep * (0.25 * (h[k - 1] + h[k + 1] + h[k - n] + h[k + n]) - h[k]) }
      for (let y = 1; y < n - 1; y++) for (let x = 1; x < n - 1; x++) { const k = y * n + x; if (!fixed[k]) h[k] = other[k] }
    }
  }
  return { down, area, order }
}
