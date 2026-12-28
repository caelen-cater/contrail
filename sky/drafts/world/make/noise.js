// Numbers that only depend on a seed: hashes and smooth noise, the same on every machine.

export const mix = (a, b, t) => a + (b - a) * t
export const clamp = (x, low = 0, high = 1) => x < low ? low : x > high ? high : x
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t) }

/** A 32 bit hash of two whole numbers. ground.js has the same one in GLSL. */
export function hash2(x, y) {
  let h = Math.imul(x | 0, 0x9e3779b1) ^ Math.imul(y | 0, 0x85ebca77)
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39)
  return (h ^ (h >>> 15)) >>> 0
}
export const unit2 = (x, y) => hash2(x, y) / 4294967296

/** A row of random numbers, 0 to 1. */
export function dice(seed) {
  let s = hash2(seed, 0x51ab)
  return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

const TURNS = 256, COS = new Float64Array(TURNS), SIN = new Float64Array(TURNS)
for (let i = 0; i < TURNS; i++) { COS[i] = 1.6 * Math.cos(i / TURNS * 2 * Math.PI); SIN[i] = 1.6 * Math.sin(i / TURNS * 2 * Math.PI) }
const corner = (i, j) => { let h = Math.imul(i, 0x9e3779b1) ^ Math.imul(j, 0x85ebca77); h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); return (h ^ (h >>> 13)) & 255 }

/** Gradient noise around 0, about -1 to 1, one wave per unit. */
export function noise(x, y, seed = 0) {
  const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, a = i + seed * 7919 | 0, b = j - seed * 10473 | 0
  const p = corner(a, b), q = corner(a + 1, b), r = corner(a, b + 1), w = corner(a + 1, b + 1)
  const s = u * u * u * (u * (u * 6 - 15) + 10), t = v * v * v * (v * (v * 6 - 15) + 10)
  const top = (COS[p] * u + SIN[p] * v) * (1 - s) + (COS[q] * (u - 1) + SIN[q] * v) * s
  const low = (COS[r] * u + SIN[r] * (v - 1)) * (1 - s) + (COS[w] * (u - 1) + SIN[w] * (v - 1)) * s
  return top + (low - top) * t
}

export function waves(x, y, octaves, seed = 0, fall = 0.5) {
  let sum = 0, size = 1
  for (let o = 0; o < octaves; o++) {
    sum += size * noise(x, y, seed + o)
    const nx = 1.6 * x - 1.2 * y, ny = 1.2 * x + 1.6 * y
    x = nx + 17.3; y = ny - 9.1; size *= fall
  }
  return sum
}
