// The shots that both engines film. Metres, y up, north is -z, east is +x.
import { weather } from './weather/index.js'

const RADIANS = Math.PI / 180
export const towards = (azimuth, elevation) => {
  const a = azimuth * RADIANS, e = elevation * RADIANS
  return [Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)]
}
const smooth = x => { x = Math.min(1, Math.max(0, x)); return x * x * x * (x * (x * 6 - 15) + 10) }
const mix = (a, b, x) => a + (b - a) * x

// The horizon lies 8 per cent of the picture above its foot.
const HOME = { fov: 60, pitch: Math.atan(0.84 * Math.tan(30 * RADIANS)) / RADIANS }

// Through points in time without a corner, never turning back: height and way of the dive.
export const along = (t, points) => {
  const n = points.length, slope = points.slice(1).map((p, i) => (p[1] - points[i][1]) / (p[0] - points[i][0]))
  const lean = points.map((_, i) => i === 0 || i === n - 1 ? 0 : slope[i - 1] * slope[i] <= 0 ? 0 : 2 * slope[i - 1] * slope[i] / (slope[i - 1] + slope[i]))
  t = Math.min(points[n - 1][0], Math.max(points[0][0], t))
  let i = 0; while (i < n - 2 && t > points[i + 1][0]) i++
  const h = points[i + 1][0] - points[i][0], x = (t - points[i][0]) / h, a = 1 - x
  return points[i][1] * (1 + 2 * x) * a * a + points[i + 1][1] * x * x * (3 - 2 * x) + h * x * a * (lean[i] * a - lean[i + 1] * x)
}

export const SHOTS = {
  'ground-noon': {
    sun: towards(118, 54), weather: { ...weather('fair', { seed: 28 }), icy: 0.3 },
    camera: () => ({ position: [0, 40, 0], azimuth: 0, ...HOME }),
  },
  'ground-evening': {
    exposure: 8.5, sun: towards(78, 4), weather: { ...weather('fair', { seed: 31 }), icy: 0.3 },
    camera: () => ({ position: [0, 40, 0], azimuth: 0, ...HOME }),
  },
  cruise: {
    sun: towards(62, 14), weather: weather('deck'),
    camera: t => ({ position: [0, 10600, -240 * t], azimuth: 0, pitch: -9, fov: 55 }),
  },
  dive: {
    sun: towards(62, 24), weather: weather('deck', { hero: { x: 0, z: -7600, wide: 1700, tall: 2700, seed: 8 } }),
    camera(t) {
      return {
        position: [0, along(t, [[0, 10600], [1.7, 6300], [3, 3950], [4.4, 1850], [6, 900]]), along(t, [[0, 0], [1.7, -4000], [3, -6850], [4.4, -9200], [6, -11200]])],
        azimuth: 0, pitch: along(t, [[0, -20], [2, -36], [4.2, -24], [6, -7]]), fov: 55,
      }
    },
  },
  close: {
    sun: towards(96, 32), weather: weather('large', { wind: [0, 0], hero: { x: 0, z: -3000, wide: 1500, tall: 2700, seed: 5 } }),
    // Along the flank of the large cloud, 150 m away from it at the start.
    prepare(depth) { let z = 0; while (depth(0, 2300, z) < -150 && z > -4000) z -= 5; this.z = z },
    camera(t) { return { position: [-60 + 30 * t, 2300, this.z ?? 0], azimuth: 24, pitch: 6, fov: 55 } },
  },
  // Two more than were asked for: into the sun, and the sun setting ahead.
  sun: {
    exposure: 3.6, sun: towards(8, 27), weather: { ...weather('fair', { seed: 7 }), icy: 0.3 },
    camera: () => ({ position: [0, 40, 0], azimuth: 0, ...HOME }),
  },
  // Clouds that come and go: two minutes in every second.
  living: {
    sun: towards(118, 54), weather: { ...weather('fair', { seed: 28, wind: [0.4, 0.1], living: true }), icy: 0.3 }, haste: 120,
    camera: () => ({ position: [0, 40, 0], azimuth: 0, ...HOME }),
  },
  // The same, as it is on a display that waits.
  waiting: {
    sun: towards(118, 54), weather: { ...weather('fair', { seed: 28, living: true }), icy: 0.3 },
    camera: () => ({ position: [0, 40, 0], azimuth: 0, ...HOME }),
  },
  // Other weather, from the ground.
  grey: { sun: towards(30, 38), weather: weather('rolls', { seed: 8 }), exposure: 5.5, camera: () => ({ position: [0, 40, 0], azimuth: 0, ...HOME }) },
  scraps: { sun: towards(118, 44), weather: { ...weather('scraps', { seed: 5 }), icy: 0.8 }, camera: () => ({ position: [0, 40, 0], azimuth: 0, ...HOME }) },
  dusk: {
    exposure: 6, sun: towards(12, 1.5), weather: { ...weather('fair', { seed: 5 }), icy: 0.4 },
    camera: () => ({ position: [0, 40, 0], azimuth: 0, ...HOME }),
  },
  night: {
    sun: towards(300, -40), moon: towards(18, 34), night: 1, exposure: 0.8, weather: { ...weather('fair', { seed: 7 }), icy: 0.3 },
    camera: () => ({ position: [0, 40, 0], azimuth: 0, ...HOME }),
  },
  // Any weather, from the ground: ?shot=any&sky=mackerel&sun=118,54&seed=3
  any: { sun: towards(118, 54), weather: weather('fair'), camera: () => ({ position: [0, 40, 0], azimuth: 0, ...HOME }) },
}
