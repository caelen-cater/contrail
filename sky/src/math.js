// Vectors of three numbers, matrices of sixteen (column after column, as WebGL wants them), and luck.
export const EARTH = 6371000

export const add = (a, b, by = 1) => [a[0] + b[0] * by, a[1] + b[1] * by, a[2] + b[2] * by]
export const less = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const times = (a, by) => [a[0] * by, a[1] * by, a[2] * by]
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const long = a => Math.hypot(a[0], a[1], a[2])
export const unit = a => { const l = long(a) || 1; return [a[0] / l, a[1] / l, a[2] / l] }

export const mix = (a, b, t) => a + (b - a) * t
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t) }
/** What is left of x after whole turns of `by`, never negative. */
export const wrap = (x, by) => x - Math.floor(x / by) * by
/** Seconds after which the clock of the world's shaders begins anew, or numbers of 32 bits could not count them after some weeks. What swings there does so a whole number of times in it (rates of a thousandth), so nobody sees it. */
export const LAP = 2000 * Math.PI

/** A direction by its bearing (0 is north, which is -z, and 90 east, which is +x) and its height over the horizon, in degrees. */
export const towards = (bearing, height) => { const b = bearing * Math.PI / 180, h = height * Math.PI / 180; return [Math.sin(b) * Math.cos(h), Math.sin(h), -Math.cos(b) * Math.cos(h)] }

export function multiply(a, b) {
  const out = new Float64Array(16)
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) out[c * 4 + r] = a[r] * b[c * 4] + a[r + 4] * b[c * 4 + 1] + a[r + 8] * b[c * 4 + 2] + a[r + 12] * b[c * 4 + 3]
  return out
}
export function invert(m) {
  const a = Array.from({ length: 4 }, (_, r) => [...[0, 1, 2, 3].map(c => m[c * 4 + r]), ...[0, 1, 2, 3].map(c => +(c === r))])
  for (let i = 0; i < 4; i++) {
    let best = i; for (let r = i + 1; r < 4; r++) if (Math.abs(a[r][i]) > Math.abs(a[best][i])) best = r
    ;[a[i], a[best]] = [a[best], a[i]]
    const by = a[i][i]; for (let c = 0; c < 8; c++) a[i][c] /= by
    for (let r = 0; r < 4; r++) if (r !== i) { const f = a[r][i]; for (let c = 0; c < 8; c++) a[r][c] -= f * a[i][c] }
  }
  return Float64Array.from({ length: 16 }, (_, i) => a[i % 4][4 + (i >> 2)])
}
/** A camera at `eye` that looks `forward`. */
export function looking(eye, forward, up) {
  const f = unit(forward), r = unit(cross(f, up)), u = cross(r, f)
  return Float64Array.of(r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dot(r, eye), -dot(u, eye), dot(f, eye), 1)
}
/** `fov` from top to bottom, in radians. `piece` is [x, y, width, height] in shares of the picture, from the top left, to draw only a part of it. */
export function perspective(fov, aspect, near, far, piece = [0, 0, 1, 1]) {
  const t = near * Math.tan(fov / 2), l = -t * aspect + 2 * t * aspect * piece[0], r = l + 2 * t * aspect * piece[2], top = t - 2 * t * piece[1], low = top - 2 * t * piece[3]
  return Float64Array.of(2 * near / (r - l), 0, 0, 0, 0, 2 * near / (top - low), 0, 0, (r + l) / (r - l), (top + low) / (top - low), -(far + near) / (far - near), -1, 0, 0, -2 * far * near / (far - near), 0)
}
/** The view matrix without its place: everything is drawn from where the camera is, so that nothing trembles 100 km away. */
export const turned = view => { const o = Float64Array.from(view); o[12] = o[13] = o[14] = 0; return o }

/** How high a place is above the round earth, in metres. */
export const heightOf = ([x, y, z]) => { const q = x * x + y * y + z * z + 2 * EARTH * y; return q / (EARTH + Math.sqrt(EARTH * EARTH + q)) }
export const upOf = ([x, y, z]) => unit([x, y + EARTH, z])
/** How much lower than at the origin the sea is under a place, in metres (below 0). */
export const fallAt = (x, z) => { const r = x * x + z * z; return -r / (EARTH + Math.sqrt(EARTH * EARTH - r)) }

/** Luck that is the same everywhere: a function that gives one number after the other, 0 to 1. */
export const dice = seed => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
/** A number from 0 to 1 for a whole number and a seed. */
export function lot(i, seed = 0) {
  let h = Math.imul((i | 0) ^ Math.imul(seed | 0, 0x9e3779b1), 0x85ebca6b)
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16; h = Math.imul(h, 0x27d4eb2d); h ^= h >>> 15
  return (h >>> 0) / 4294967296
}
/** Wanders smoothly between -1 and 1 as x grows and is the same again after `round` whole steps. */
export function wander(x, seed, round = 0) {
  const i = Math.floor(x), f = x - i, at = k => lot(round ? wrap(k, round) : k, seed) * 2 - 1
  return mix(at(i), at(i + 1), f * f * f * (f * (f * 6 - 15) + 10))
}
/** Through points in time without a corner and never further than they say (Fritsch and Carlson). */
export function along(t, points) {
  const n = points.length, slope = points.slice(1).map((p, i) => (p[1] - points[i][1]) / (p[0] - points[i][0]))
  const lean = points.map((_, i) => i === 0 || i === n - 1 ? 0 : slope[i - 1] * slope[i] <= 0 ? 0 : 2 * slope[i - 1] * slope[i] / (slope[i - 1] + slope[i]))
  t = clamp(t, points[0][0], points[n - 1][0])
  let i = 0; while (i < n - 2 && t > points[i + 1][0]) i++
  const h = points[i + 1][0] - points[i][0], x = (t - points[i][0]) / h, a = 1 - x
  return points[i][1] * (1 + 2 * x) * a * a + points[i + 1][1] * x * x * (3 - 2 * x) + h * x * a * (lean[i] * a - lean[i + 1] * x)
}
/** Whether a ball of radius r around a place (seen from the eye) can be in the picture whose sides are `planes`. */
export const inside = (planes, x, y, z, r) => { for (let i = 0; i < 4; i++) { const n = planes[i]; if (x * n[0] + y * n[1] + z * n[2] < -r) return false } return true }
