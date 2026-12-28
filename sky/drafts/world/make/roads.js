// Villages where people would settle, and the roads between them: each takes the way that costs least to build.
import { clamp, dice, noise, unit2 } from './noise.js'
import { evenly, relaxed, rounded } from './lines.js'

/** Places for villages and small towns: low, level, near water, not too close to each other. [x, z, size] */
export function findPlaces(land, town, seed, count) {
  const roll = dice(seed + 5), { close } = land, tries = []
  for (let i = 0; i < 2600; i++) {
    const x = close.x0 + (0.04 + 0.92 * roll()) * close.cell * close.n, z = close.z0 + (0.04 + 0.92 * roll()) * close.cell * close.n, h = close.at(x, z)
    if (h < 4 || h > 260) continue
    const s = close.slope(x, z, 200), steep = Math.hypot(s[0], s[1])
    if (steep > 0.075) continue
    let sea = 0, low = 0
    for (let a = 0; a < 8; a++) { const c = Math.cos(a * 0.785), q = Math.sin(a * 0.785); if (close.at(x + c * 700, z + q * 700) < 0) sea++; if (close.at(x + c * 450, z + q * 450) > h + 9) low++ }
    tries.push([low * 0.16 + (sea > 0 && sea < 4 ? 1 : 0) - steep * 9 - h * 0.002 + 0.7 * roll(), x, z])
  }
  tries.sort((a, b) => b[0] - a[0])
  const places = []
  for (const [, x, z] of tries) {
    if (places.length >= count) break
    if (Math.hypot(x - town.x, z - town.z) < 3000 || places.some(p => Math.hypot(p[0] - x, p[1] - z) < 2900)) continue
    places.push([x, z, places.length < 9 ? 520 - 34 * places.length : 140 + 150 * roll() * roll()])
  }
  return places
}

/** A network of roads that joins all the places, on a coarse map, then smoothed. The first place is the town. */
export function joinPlaces(land, places, seed) {
  const n = 256, { close } = land, cell = close.cell * close.n / n, size = n * n, h = new Float32Array(size), taste = new Float32Array(size)
  for (let j = 0, k = 0; j < n; j++) for (let i = 0; i < n; i++, k++) { const x = close.x0 + i * cell, z = close.z0 + j * cell; h[k] = close.soft(x, z); taste[k] = 1 + 0.5 * noise(x / 1900, z / 1900, seed + 41) }
  const at = (x, z) => clamp(Math.round((z - close.z0) / cell), 0, n - 1) * n + clamp(Math.round((x - close.x0) / cell), 0, n - 1)
  const built = new Uint8Array(size), cost = new Float32Array(size), from = new Int32Array(size), heap = new Int32Array(size * 4), key = new Float32Array(size * 4)
  built[at(places[0][0], places[0][1])] = 1
  const roads = []
  const lay = (start, joins) => {
    cost.fill(1e9)
    let count = 0
    const push = (k, v) => { let i = ++count; while (i > 1 && key[i >> 1] > v) { heap[i] = heap[i >> 1]; key[i] = key[i >> 1]; i >>= 1 } heap[i] = k; key[i] = v }
    cost[start] = 0; from[start] = start; push(start, 0)
    while (count) {
      const k = heap[1], v = key[1], last = heap[count], lv = key[count--]
      if (count) { let i = 1; for (;;) { let c = i * 2; if (c > count) break; if (c < count && key[c + 1] < key[c]) c++; if (key[c] >= lv) break; heap[i] = heap[c]; key[i] = key[c]; i = c } heap[i] = last; key[i] = lv }
      if (v > cost[k]) continue
      if (k !== start && joins(k)) {
        const line = []
        let q = k
        while (q !== start) { line.push(q); q = from[q] }
        line.push(start)
        return line
      }
      const x = k % n, y = (k / n) | 0
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        if (!a && !b || x + a < 1 || y + b < 1 || x + a > n - 2 || y + b > n - 2) continue
        const q = k + a + b * n
        if (h[q] < 1.5) continue
        const l = a && b ? 1.4142 : 1, steep = Math.abs(h[q] - h[k]) / (l * cell)
        const c = v + l * (1 + (steep * 16) ** 2) * taste[q] * (built[q] && built[k] ? 0.3 : 1)
        if (c < cost[q]) { cost[q] = c; from[q] = k; push(q, c) }
      }
    }
    return null
  }
  const add = (cells, wide) => {
    if (!cells || cells.length < 2) return
    // Only what is not built yet, and one cell more so that it meets the others
    let run = []
    const end = () => { if (run.length > 1) roads.push({ points: run.map(k => [close.x0 + (k % n) * cell, close.z0 + Math.floor(k / n) * cell]), half: wide }); run = [] }
    for (let i = 0; i < cells.length; i++) {
      run.push(cells[i])
      if (i && built[cells[i]] && built[cells[i - 1]]) { run.pop(); end(); run = [cells[i]] }
    }
    end()
    for (const k of cells) built[k] = 1
  }
  const order = places.slice(1).sort((a, b) => Math.hypot(a[0] - places[0][0], a[1] - places[0][1]) - Math.hypot(b[0] - places[0][0], b[1] - places[0][1]))
  for (const p of order) add(lay(at(p[0], p[1]), k => built[k]), p[2] > 250 ? 3.9 : 2.7)
  // A few more, so that there is a way round
  for (let i = 0; i < order.length; i += 3) {
    const p = order[i], q = order[(i * 5 + 4) % order.length], goal = at(q[0], q[1])
    if (p !== q && Math.hypot(p[0] - q[0], p[1] - q[1]) < 16000) add(lay(at(p[0], p[1]), k => k === goal), 2.9)
  }
  return roads.map(r => {
    const bent = r.points.map(([x, z], i) => i === 0 || i === r.points.length - 1 ? [x, z] : [x + 90 * noise(x / 500, z / 500, seed + 51), z + 90 * noise(x / 500, z / 500, seed + 52)])
    return { ...r, points: evenly(rounded(relaxed(bent, 2), 3), 24) }
  })
}
