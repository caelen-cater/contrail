/** A repeatable random number source (mulberry32), seeded with a string. */
export function random(seed) {
  let a = 2166136261
  for (const char of seed) a = Math.imul(a ^ char.codePointAt(0), 16777619)
  return (low = 0, high = 1) => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return low + (high - low) * (((t ^ (t >>> 14)) >>> 0) / 4294967296)
  }
}

/** Smooth gradient noise, roughly -1 to 1, with features about one unit wide. */
export function noise(rnd) {
  const size = 32
  const angles = Array.from({ length: size * size }, () => rnd(0, Math.PI * 2))
  const slopes = angles.map(angle => [Math.cos(angle), Math.sin(angle)])
  const fade = t => t * t * t * (t * (t * 6 - 15) + 10)
  const pull = (ix, iy, dx, dy) => {
    const [gx, gy] = slopes[(iy & (size - 1)) * size + (ix & (size - 1))]
    return gx * dx + gy * dy
  }
  return (x, y) => {
    const ix = Math.floor(x), iy = Math.floor(y)
    const dx = x - ix, dy = y - iy
    const u = fade(dx), v = fade(dy)
    const top = pull(ix, iy, dx, dy) * (1 - u) + pull(ix + 1, iy, dx - 1, dy) * u
    const bottom = pull(ix, iy + 1, dx, dy - 1) * (1 - u) + pull(ix + 1, iy + 1, dx - 1, dy - 1) * u
    return (top * (1 - v) + bottom * v) * 1.5
  }
}

/**
 * Samples `height(x, y)` over a box and returns `trace(level)`, which gives the
 * contour at that level as an SVG path of closed loops. The rim of the grid is
 * sunk below every level so that no loop is left open and all of them can be filled.
 */
export function contours(height, { left, top, right, bottom, step }) {
  const columns = Math.ceil((right - left) / step) + 1
  const rows = Math.ceil((bottom - top) / step) + 1
  const grid = new Float32Array(columns * rows)
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < columns; i++) {
      const rim = i === 0 || j === 0 || i === columns - 1 || j === rows - 1
      grid[j * columns + i] = rim ? -99 : height(left + i * step, top + j * step)
    }
  }

  // The corners of a cell clockwise from top left, and the edge that follows each.
  // An edge is numbered 2n when it runs right from grid point n, 2n + 1 when it runs down.
  const corners = [0, 1, columns + 1, columns]
  const edges = [0, 3, 2 * columns, 1]

  const point = (edge, level) => {
    const a = edge >> 1
    const across = edge % 2 === 0
    const b = a + (across ? 1 : columns)
    const along = Math.min(1, Math.max(0, (level - grid[a]) / (grid[b] - grid[a])))
    const i = a % columns + (across ? along : 0)
    const j = Math.floor(a / columns) + (across ? 0 : along)
    return [left + i * step, top + j * step]
  }

  return level => {
    const next = new Map()
    for (let j = 0; j < rows - 1; j++) {
      for (let i = 0; i < columns - 1; i++) {
        const cell = j * columns + i
        let high = 0
        for (let k = 0; k < 4; k++) if (grid[cell + corners[k]] >= level) high |= 1 << k
        if (high === 0 || high === 15) continue
        const isHigh = k => high >> (k & 3) & 1
        for (let k = 0; k < 4; k++) {
          if (isHigh(k) || !isHigh(k + 1)) continue
          let m = k + 1
          while (isHigh(m + 1)) m++
          next.set(2 * cell + edges[m & 3], 2 * cell + edges[k])
        }
      }
    }
    let path = ''
    for (const first of next.keys()) {
      const loop = []
      for (let edge = first; next.has(edge); ) {
        loop.push(point(edge, level))
        const following = next.get(edge)
        next.delete(edge)
        edge = following
      }
      if (loop.length > 9) path += smooth(loop)
    }
    return path
  }
}

function smooth(loop) {
  const middle = ([ax, ay], [bx, by]) => `${((ax + bx) / 2).toFixed(2)} ${((ay + by) / 2).toFixed(2)}`
  let path = `M${middle(loop.at(-1), loop[0])}`
  loop.forEach((at, n) => {
    path += `Q${at[0].toFixed(2)} ${at[1].toFixed(2)} ${middle(at, loop[(n + 1) % loop.length])}`
  })
  return `${path}Z`
}
