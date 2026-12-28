// The shots that both engines film. Metres, y up, north is -z, east is +x.
const RADIANS = Math.PI / 180
export const towards = (azimuth, elevation) => {
  const a = azimuth * RADIANS, e = elevation * RADIANS
  return [Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)]
}
const smooth = x => { x = Math.min(1, Math.max(0, x)); return x * x * x * (x * (x * 6 - 15) + 10) }
const mix = (a, b, x) => a + (b - a) * x

// The horizon lies 8 per cent of the picture above its foot.
const HOME = { fov: 60, pitch: Math.atan(0.84 * Math.tan(30 * RADIANS)) / RADIANS }

export const SHOTS = {
  'ground-noon': {
    sun: towards(118, 54), wind: [8, 1.5], scene: 'fair',
    camera: () => ({ position: [0, 40, 0], azimuth: 0, ...HOME }),
  },
  'ground-evening': {
    sun: towards(78, 4), wind: [8, 1.5], scene: 'fair',
    camera: () => ({ position: [0, 40, 0], azimuth: 0, ...HOME }),
  },
  cruise: {
    sun: towards(62, 14), wind: [8, 1.5], scene: 'deck',
    camera: t => ({ position: [0, 10600, -240 * t], azimuth: 0, pitch: -9, fov: 55 }),
  },
  dive: {
    sun: towards(62, 24), wind: [8, 1.5], scene: 'deck',
    camera: t => {
      const s = smooth(t / 6)
      return { position: [0, mix(10600, 900, s), -9000 * s], azimuth: 0, pitch: mix(-34, -6, smooth((t - 3) / 3)), fov: 55 }
    },
  },
  close: {
    sun: towards(96, 32), wind: [0, 0], scene: 'large', hero: { x: 0, z: -3000, wide: 1500, tall: 2700, seed: 5 },
    // Along the flank of the large cloud, 150 m away from it at the start.
    prepare(shell) { let z = 0; while (shell.depth(0, 2300, z) < -150 && z > -4000) z -= 5; this.z = z },
    camera(t) { return { position: [-60 + 30 * t, 2300, this.z ?? 0], azimuth: 24, pitch: 6, fov: 55 } },
  },
  night: {
    sun: towards(300, -40), moon: towards(18, 34), night: 1, wind: [8, 1.5], scene: 'fair',
    camera: () => ({ position: [0, 40, 0], azimuth: 0, ...HOME }),
  },
}
