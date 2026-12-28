// The places, weathers and flights that this draft is judged by.
const RAD = Math.PI / 180
const from = (high, around) => [Math.cos(high * RAD) * Math.sin(around * RAD), Math.sin(high * RAD), -Math.cos(high * RAD) * Math.cos(around * RAD)]   // degrees above the horizon, and to the right of north
const SUN = [3.05, 3.3, 3.6]
// The horizon 8 per cent from the foot of a picture that is 60 degrees high.
const PITCH = Math.atan(0.84 * Math.tan(30 * RAD)) / RAD

const HEAPS = { size: 32768, base: 1200, foot: 1120, roof: 3400, kinds: [{ count: 34, wide: [700, 1300], tall: [900, 1900], apart: 0.9 }, { count: 90, wide: [300, 700], tall: [300, 900], apart: 0.9 }, { count: 170, wide: [120, 280], tall: [100, 260], ragged: 0.75, apart: 1.2 }] }
const DECK = { size: 32768, base: 1500, foot: 1400, roof: 5400, gather: 0.8, kinds: [{ count: 34, wide: [1500, 3000], tall: [350, 800], apart: 0.5 }, { count: 16, wide: [800, 1500], tall: [2200, 3700], apart: 0.6 }, { count: 70, wide: [400, 900], tall: [500, 1500], apart: 0.62 }, { count: 90, wide: [160, 340], tall: [150, 380], ragged: 0.6, apart: 0.8 }] }

const TOWERS = { size: 32768, base: 1200, foot: 1120, roof: 5000, kinds: [{ count: 16, wide: [1200, 1900], tall: [2200, 3600], apart: 1.0 }, { count: 60, wide: [400, 900], tall: [500, 1300], apart: 0.9 }, { count: 170, wide: [120, 280], tall: [100, 260], ragged: 0.75, apart: 1.1 }] }

const unit = a => { const l = Math.hypot(...a); return a.map(v => v / l) }
/** Metres from a point to the nearest ball of the field. */
const away = (field, [x, y, z]) => {
  const { size } = field, half = size / 2, wrap = v => ((v + half) % size + size) % size - half
  let near = 1e9
  for (const ball of field.balls) near = Math.min(near, Math.hypot(wrap(x - ball[0]), y - ball[1], wrap(z - ball[2])) - ball[3])
  return near
}
const largest = field => field.clouds.reduce((a, b) => a.wide * a.tall > b.wide * b.tall ? a : b)
const once = make => { let made; return (...a) => made ??= make(...a) }
// Beside the largest cloud, two thirds up, as near as asked.
const beside = once((field, height, side, gap) => {
  const { x, z } = largest(field), out = [Math.sin(side), 0, Math.cos(side)]
  let r = 4000
  for (let i = 0; i < 60; i++) { const d = away(field, [x + out[0] * r, height, z + out[2] * r]) - gap; if (d < 2) break; r -= d * 0.8 }
  return { spot: [x + out[0] * r, height, z + out[2] * r], out }
})

/** A smooth way through points [when, where] that never overshoots them (Fritsch and Carlson). */
const path = (points, time) => {
  const n = points.length, slopes = points.slice(1).map(([t, v], i) => (v - points[i][1]) / (t - points[i][0]))
  const bend = points.map((_, i) => i === 0 ? slopes[0] * 0.3 : i === n - 1 ? slopes[n - 2] * 0.3 : slopes[i - 1] * slopes[i] <= 0 ? 0 : 2 / (1 / slopes[i - 1] + 1 / slopes[i]))
  const t = Math.min(points[n - 1][0], Math.max(points[0][0], time)), i = Math.min(n - 2, points.findLastIndex(p => p[0] <= t)), [a, from] = points[i], [b, to] = points[i + 1], w = b - a, s = (t - a) / w
  return from * (1 + 2 * s) * (1 - s) ** 2 + bend[i] * w * s * (1 - s) ** 2 + to * s * s * (3 - 2 * s) + bend[i + 1] * w * s * s * (s - 1)
}
const FALL = [[0, 10600], [1.6, 6900], [3, 4900], [3.9, 3500], [4.7, 1500], [6, 900]], AHEAD = [[0, 0], [3, 3600], [6, 7200]], TILT = [[0, -14], [1.8, -34], [3.6, -46], [4.6, -36], [6, -7]]

const steady = ({ position, high, around = 0, fov = 60, exposure = 1.4 }) => ({ position, forward: from(high, around), up: [0, 1, 0], fov: fov * RAD, near: 1, far: 4e5, exposure })
export const shots = {
  'ground-noon': { weather: HEAPS, seed: 5, at: time => ({ time, camera: steady({ position: [0, 40, 0], high: PITCH }), key: { towards: from(56, 215), light: SUN }, wind: [8, 0], place: [0, 0] }) },
  'ground-evening': { weather: HEAPS, seed: 5, at: time => ({ time, camera: steady({ position: [0, 40, 0], high: PITCH, exposure: 1.9 }), key: { towards: from(4, 62), light: SUN }, wind: [8, 0] }) },
  night: { weather: HEAPS, seed: 9, at: time => ({ time, camera: steady({ position: [0, 40, 0], high: PITCH + 4, exposure: 1 }), key: { towards: from(33, 16), light: [0.42, 0.5, 0.66] }, wind: [8, 0], place: [0, 0], ice: [0.25, 9000], night: 1, haze: 0.8 }) },
  cruise: { weather: DECK, seed: 3, at: time => ({ time, camera: steady({ position: [0, 10600, -240 * time], high: -12 }), key: { towards: from(14, 40), light: SUN }, wind: [12, 3], ice: [0.12, 11500] }) },
  close: { weather: TOWERS, seed: 11, at: (time, field) => {
    const { spot, out } = beside(field, 2700, 2.2, 150), along = [out[2], 0, -out[0]], go = time * 18
    return { time, camera: { position: [along[0] * go, 2700, along[2] * go], forward: unit([along[0] - out[0] * 0.32, 0.05, along[2] - out[2] * 0.32]), up: [0, 1, 0], fov: 60 * RAD, near: 1, far: 4e5, exposure: 1.4 }, key: { towards: unit([out[0] * 0.75 + along[0] * 0.5, 0.6, out[2] * 0.75 + along[2] * 0.5]), light: SUN }, wind: [0, 0], place: [-spot[0], -spot[2]] }
  } },
  dive: { weather: DECK, seed: 3, at: (time, field) => {
    const { x, z } = largest(field), y = path(FALL, time), go = path(AHEAD, time)
    return { time, camera: { position: [0, y, -go], forward: from(path(TILT, time), 0), up: [0, 1, 0], fov: 60 * RAD, near: 1, far: 4e5, exposure: 1.4 }, key: { towards: from(38, 60), light: SUN }, wind: [12, 3], place: [-x, -z - path(AHEAD, 3.6)], ice: [0.12, 11500] }
  } },
}
