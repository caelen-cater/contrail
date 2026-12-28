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
  // Heads on the shoulders of a ball, and smaller ones on theirs.
  const crown = (x, y, z, r, kind, count, low) => {
    for (let k = 0; k < count; k++) {
      const up = between(low, 1), side = roll() * TAU, flat = Math.sqrt(Math.max(0, 1 - up * up)), hr = r * between(0.32, 0.6)
      const hx = x + Math.cos(side) * flat * r * 0.86, hy = y + up * r * 0.86, hz = z + Math.sin(side) * flat * r * 0.86
      put(hx, hy, hz, hr, kind)
      if (hr > 95) crown(hx, hy, hz, hr, kind, 4, -0.1)
    }
  }
  for (const cloud of clouds) {
    const { x, z, wide, tall, ragged } = cloud, sheet = tall < wide * 0.45
    const turn = roll() * TAU, long = between(1.1, 1.9), plumes = Math.round(sheet ? between(9, 13) + wide / 160 : between(5, 8) + wide / 210)
    for (let i = 0; i < plumes; i++) {
      // The first plume stands near the middle and is the tallest, the others lean on it.
      const out = i ? Math.sqrt(between(0.03, 1)) * 0.9 : between(0, 0.3), side = i * 2.39996 + between(-0.7, 0.7)
      const dx = Math.cos(side) * out * wide * Math.sqrt(long), dz = Math.sin(side) * out * wide / Math.sqrt(long)
      const px = x + dx * Math.cos(turn) - dz * Math.sin(turn), pz = z + dx * Math.sin(turn) + dz * Math.cos(turn)
      const head = tall * (sheet ? between(0.55, 1) : i ? (1 - 0.78 * out * out) * between(0.35, 1.05) : 1), thick = Math.min(wide * between(0.27, 0.42), head * 0.62 + 50)
      let r = thick, y = base + thick * between(0.1, 0.35), sx = px, sz = pz
      for (let level = 0; level < 12; level++) {
        put(sx, y, sz, r, ragged)
        crown(sx, y, sz, r, ragged, level ? 7 : 6, level ? -0.25 : 0.05)
        if (y + r >= base + head) break
        const step = r * between(0.5, 0.8)
        y += step
        sx += lean[0] * step + between(-0.28, 0.28) * r; sz += lean[1] * step + between(-0.28, 0.28) * r
        r *= between(0.8, 1.0)
        if (y + r > base + head) y = Math.max(y - step * 0.6, base + head - r)
      }
    }
    // Shreds around its foot, which come and go.
    for (let i = 0; i < 2 + wide / 200; i++) {
      const side = roll() * TAU, out = wide * between(1.05, 1.5), r = between(35, 85), y = base + between(0.2, 1.4) * r
      const sx = x + Math.cos(side) * out, sz = z + Math.sin(side) * out
      for (let k = 0; k < 4; k++) put(sx + between(-1.6, 1.6) * r, y + between(-0.3, 0.5) * r, sz + between(-1.6, 1.6) * r, r * between(0.5, 1), 0.9)
    }
  }
  return { size, base, clouds, balls }
}
