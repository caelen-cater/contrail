// Grows a field of clouds as heaps of balls. Every cloud stands on the height where the water of the air condenses,
// is made of a few plumes that rose beside each other, and every plume carries smaller heads on its shoulders, which
// carry smaller ones again. The field repeats in both directions after `size` metres.

export const dice = seed => () => {
  seed = (seed + 0x6D2B79F5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const TAU = Math.PI * 2

export function grow({ size, base, seed, kinds, lean = [0, 0], gather = 1 }) {
  const roll = dice(seed), between = (a, b) => a + (b - a) * roll()
  // Where the ground sends up warm air: a few waves that fit into the field, so that clouds stand in groups with gaps.
  const waves = Array.from({ length: 9 }, (_, i) => ({ x: Math.round(between(-1, 1) * (2 + i * 0.6)), z: Math.round(between(-1, 1) * (2 + i * 0.6)), at: roll() * TAU }))
  const warm = (x, z) => waves.reduce((sum, wave) => sum + Math.sin((wave.x * x + wave.z * z) / size * TAU + wave.at), 0) / 3 * gather
  const away = (a, b) => { const x = Math.abs(a.x - b.x), z = Math.abs(a.z - b.z); return Math.hypot(Math.min(x, size - x), Math.min(z, size - z)) }

  const clouds = [], balls = []
  for (const { count, wide, tall, ragged = 0, apart = 0.8 } of kinds) {
    for (let i = 0, tries = 0; i < count && tries < count * 60; tries++) {
      const share = roll() ** 1.6, cloud = { x: roll() * size, z: roll() * size, wide: wide[0] + (wide[1] - wide[0]) * share, tall: tall[0] + (tall[1] - tall[0]) * Math.min(1, share * between(0.7, 1.4)), ragged }
      if (warm(cloud.x, cloud.z) < between(-0.9, 0.9)) continue
      if (clouds.some(other => away(cloud, other) < (cloud.wide + other.wide) * apart)) continue
      clouds.push(cloud); i++
    }
  }

  const put = (x, y, z, r, kind) => balls.push([x, y, z, r, kind])
  for (const cloud of clouds) {
    const { x, z, wide, tall, ragged } = cloud
    const turn = roll() * TAU, long = between(1, 1.7), plumes = Math.round(between(4, 6) + wide / 330)
    for (let i = 0; i < plumes; i++) {
      // The first plume stands in the middle and is the tallest, the others lean on it.
      const out = i ? Math.sqrt(between(0.06, 1)) * 0.78 : 0, side = i * 2.39996 + between(-0.6, 0.6)
      const dx = Math.cos(side) * out * wide * long, dz = Math.sin(side) * out * wide / long
      const px = x + dx * Math.cos(turn) - dz * Math.sin(turn), pz = z + dx * Math.sin(turn) + dz * Math.cos(turn)
      const head = tall * (1 - 0.72 * out * out) * (i ? between(0.55, 1.02) : 1), thick = Math.min(wide * between(0.34, 0.5), head * 0.62 + 60)
      let r = thick, y = base + thick * between(0.15, 0.4), sx = px, sz = pz
      for (let level = 0; level < 9; level++) {
        put(sx, y, sz, r, ragged)
        const heads = level ? 7 : 5
        for (let k = 0; k < heads; k++) {
          const up = between(level ? -0.25 : 0.05, 1), around = roll() * TAU, flat = Math.sqrt(Math.max(0, 1 - up * up)), hr = r * between(0.34, 0.6)
          const hx = sx + Math.cos(around) * flat * r * 0.84, hy = y + up * r * 0.84, hz = sz + Math.sin(around) * flat * r * 0.84
          put(hx, hy, hz, hr, ragged)
          if (hr < 95) continue
          for (let j = 0; j < 4; j++) {
            const up = between(-0.1, 1), around = roll() * TAU, flat = Math.sqrt(Math.max(0, 1 - up * up))
            put(hx + Math.cos(around) * flat * hr * 0.86, hy + up * hr * 0.86, hz + Math.sin(around) * flat * hr * 0.86, hr * between(0.36, 0.58), ragged)
          }
        }
        if (y + r >= base + head) break
        const step = r * between(0.5, 0.8)
        y += step
        sx += lean[0] * step + between(-0.28, 0.28) * r; sz += lean[1] * step + between(-0.28, 0.28) * r
        r *= between(0.8, 1.0)
        if (y + r > base + head) y = Math.max(y - step * 0.6, base + head - r)
      }
    }
    cloud.top = tall
  }
  return { size, base, clouds, balls }
}
