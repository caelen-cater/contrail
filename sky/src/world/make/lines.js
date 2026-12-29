// Lines on the land (rivers, roads, streets, quays) and how far things are from them.
import { clamp } from './noise.js'

/** Cuts the corners of a line [[x, z, ...more]], ends stay. */
export function rounded(line, times = 2) {
  for (let t = 0; t < times; t++) {
    const next = [line[0]]
    for (let i = 0; i < line.length - 1; i++) {
      const a = line[i], b = line[i + 1]
      if (i > 0) next.push(a.map((v, k) => v * 0.75 + b[k] * 0.25))
      if (i < line.length - 2) next.push(a.map((v, k) => v * 0.25 + b[k] * 0.75))
    }
    next.push(line[line.length - 1])
    line = next
  }
  return line
}

/** Pulls every point towards the middle of its neighbours, ends stay. */
export function relaxed(line, times) {
  for (let t = 0; t < times; t++) line = line.map((p, i) => i === 0 || i === line.length - 1 ? p : p.map((v, k) => v * 0.5 + (line[i - 1][k] + line[i + 1][k]) * 0.25))
  return line
}

export function lengthOf(line) { let sum = 0; for (let i = 1; i < line.length; i++) sum += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]); return sum }

/** The same line with a point every `step` metres. */
export function evenly(line, step) {
  const whole = lengthOf(line), count = Math.max(1, Math.round(whole / step)), out = []
  let i = 0, done = 0
  for (let k = 0; k <= count; k++) {
    const want = whole * k / count
    let span = 0
    for (;;) {
      span = Math.hypot(line[i + 1][0] - line[i][0], line[i + 1][1] - line[i][1])
      if (done + span >= want || i >= line.length - 2) break
      done += span; i++
    }
    const t = span ? clamp((want - done) / span) : 0
    out.push(line[i].map((v, q) => v + (line[i + 1][q] - v) * t))
  }
  return out
}

/** The distance to a stretch a-b, and how far along the nearest point is (0 to 1). */
export function toStretch(x, z, a, b) {
  const dx = b[0] - a[0], dz = b[1] - a[1], t = clamp(((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1))
  return [Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t), t]
}

/** Calls put(k, distance, stretch, t) for every cell of a square map that lies within `reach` of a stretch of the line. */
export function trace(map, line, reach, put) {
  const { n, cell, x0, z0 } = map
  for (let s = 0; s < line.length - 1; s++) {
    const a = line[s], b = line[s + 1], r = typeof reach === 'function' ? reach(a, b) : reach
    const i0 = Math.max(0, Math.ceil((Math.min(a[0], b[0]) - r - x0) / cell)), i1 = Math.min(n - 1, Math.floor((Math.max(a[0], b[0]) + r - x0) / cell))
    const j0 = Math.max(0, Math.ceil((Math.min(a[1], b[1]) - r - z0) / cell)), j1 = Math.min(n - 1, Math.floor((Math.max(a[1], b[1]) + r - z0) / cell))
    const dx = b[0] - a[0], dz = b[1] - a[1], square = dx * dx + dz * dz || 1
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = x0 + i * cell - a[0], z = z0 + j * cell - a[1]
      let t = (x * dx + z * dz) / square
      t = t < 0 ? 0 : t > 1 ? 1 : t
      const u = x - dx * t, v = z - dz * t, d = Math.sqrt(u * u + v * v)
      if (d <= r) put(j * n + i, d, s, t)
    }
  }
}

/** How far each cell is from the line where `value` is zero: positive where it is positive. Exact near the line. */
export function distances({ n, cell }, value) {
  const size = n * n, px = new Float32Array(size), pz = new Float32Array(size), best = new Float32Array(size).fill(1e18)
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i, v = value[k]
    for (let side = 0; side < 4; side++) {
      const a = i + (side === 0) - (side === 1), b = j + (side === 2) - (side === 3)
      if (a < 0 || b < 0 || a >= n || b >= n) continue
      const w = value[b * n + a]
      if ((v > 0) === (w > 0)) continue
      // The nearest point of the line, from the slope around this cell
      const l = value[k - (i > 0)], r = value[k + (i < n - 1)], u = value[k - (j > 0 ? n : 0)], d = value[k + (j < n - 1 ? n : 0)]
      let gx = (r - l) / 2, gz = (d - u) / 2
      const square = gx * gx + gz * gz
      let t = v / (v - w), x = i + (a - i) * t, z = j + (b - j) * t
      if (square > 1e-12) { const q = v / square, cx = gx * q, cz = gz * q; if (Math.hypot(cx, cz) < t) { x = i - cx; z = j - cz } }
      const far = (x - i) ** 2 + (z - j) ** 2
      if (far < best[k]) { best[k] = far; px[k] = x; pz[k] = z }
    }
  }
  const look = (k, i, j, q) => {
    if (best[q] > 1e17) return
    const far = (px[q] - i) ** 2 + (pz[q] - j) ** 2
    if (far < best[k]) { best[k] = far; px[k] = px[q]; pz[k] = pz[q] }
  }
  for (let turn = 0; turn < 2; turn++) {
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) { const k = j * n + i; if (i) look(k, i, j, k - 1); if (j) { look(k, i, j, k - n); if (i) look(k, i, j, k - n - 1); if (i < n - 1) look(k, i, j, k - n + 1) } }
      for (let i = n - 2; i >= 0; i--) look(j * n + i, i, j, j * n + i + 1)
    }
    for (let j = n - 1; j >= 0; j--) {
      for (let i = n - 1; i >= 0; i--) { const k = j * n + i; if (i < n - 1) look(k, i, j, k + 1); if (j < n - 1) { look(k, i, j, k + n); if (i) look(k, i, j, k + n - 1); if (i < n - 1) look(k, i, j, k + n + 1) } }
      for (let i = 1; i < n; i++) look(j * n + i, i, j, j * n + i - 1)
    }
  }
  const out = new Float32Array(size)
  for (let k = 0; k < size; k++) out[k] = Math.sqrt(Math.min(best[k], 1e10)) * cell * (value[k] > 0 ? 1 : -1)
  return out
}
