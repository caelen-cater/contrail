import { ClampToEdgeWrapping, Data3DTexture, FloatType, LinearFilter, RedFormat, RepeatWrapping } from 'three'

// Weather is a list of towers. Every cloud is a handful of them, standing on one flat base; a tower is a cylinder with a
// round top. From the list comes the shell: a volume that says for every place how deep inside a cloud it is, in metres.
// The volume repeats itself after `across` metres, so the whole sky is made of it.

const chance = seed => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }

function cumulus(towers, random, x, z, wide, tall, lean = 0.12) {
  const turn = random() * Math.PI, long = 1 + random() * 0.7, many = Math.round(4 + wide / 95 * (0.8 + random() * 0.5))
  for (let i = 0; i < many; i++) {
    const out = Math.sqrt(random()) * 0.94, way = random() * Math.PI * 2
    const u = Math.cos(way) * out * wide * long, v = Math.sin(way) * out * wide / long
    const high = tall * (1 - 0.82 * Math.pow(out, 1.5)) * (0.55 + 0.6 * random())
    const round = Math.max(95, wide * (0.2 + 0.24 * random()) * (1.12 - 0.5 * out))
    towers.push({ x: x + u * Math.cos(turn) - v * Math.sin(turn), z: z + u * Math.sin(turn) + v * Math.cos(turn), round: Math.min(round, high * 0.95 + 60), high, lean })
  }
}

export const SCENES = {
  // Fair weather cumulus from 1200 m.
  fair: {
    across: 32000, bottom: 1150, top: 2750, base: 1200, grid: 320, floors: 40,
    fill(random) {
      const towers = [], cell = 3200, n = this.across / cell
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        const x = (i + 0.5 + (random() - 0.5) * 0.9) * cell, z = (j + 0.5 + (random() - 0.5) * 0.9) * cell, luck = random()
        if (luck < 0.24) continue
        const wide = luck > 0.86 ? 950 + 450 * random() : luck > 0.55 ? 480 + 380 * random() : 190 + 220 * random()
        cumulus(towers, random, x, z, wide, Math.min(1380, wide * (0.8 + 0.45 * random())))
        for (let k = Math.floor(random() * 4); k > 0; k--) {
          const way = random() * 6.28, far = wide * 1.5 + random() * 900, small = 110 + 150 * random()
          cumulus(towers, random, x + Math.cos(way) * far, z + Math.sin(way) * far, small, small * (0.6 + 0.4 * random()))
        }
      }
      return towers
    },
  },
  // A broken deck, tops between 2500 and 5000 m.
  deck: {
    across: 48000, bottom: 1550, top: 5150, base: 1600, grid: 384, floors: 48,
    fill(random) {
      const towers = [], cell = 2400, n = this.across / cell
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        const x = (i + 0.5 + (random() - 0.5)) * cell, z = (j + 0.5 + (random() - 0.5)) * cell, luck = random()
        const open = Math.sin(x / this.across * 6.2832 * 2 + 1) + Math.sin(z / this.across * 6.2832 * 3 + 2 + Math.sin(x / this.across * 6.2832) * 1.4)
        if (luck < 0.3 + 0.24 * open) continue
        const wide = 420 + 800 * random() * random() + (luck > 0.9 ? 700 : 0)
        cumulus(towers, random, x, z, wide, luck > 0.9 ? 2300 + 1000 * random() : 700 + wide * (0.5 + 0.7 * random()), 0.16)
      }
      return towers
    },
  },
}

export function makeShell(scene, seed = 11, hero = null) {
  const { across, bottom, top, base, grid, floors } = scene
  const towers = scene.fill(chance(seed)).filter(t => !hero || Math.hypot(t.x - hero.x, t.z - hero.z) > hero.wide * 1.5 + 300)
  if (hero) cumulus(towers, chance(hero.seed ?? 5), hero.x, hero.z, hero.wide, hero.tall, hero.lean ?? 0.1)
  const FAR = -420, data = new Float32Array(grid * grid * floors).fill(FAR)
  const side = across / grid, floor = (top - bottom) / floors, soft = 90
  for (const { x, z, round, high, lean } of towers) {
    const reach = round * 1.15 - FAR
    const x0 = Math.floor((x - reach) / side), x1 = Math.ceil((x + reach + lean * high) / side), z0 = Math.floor((z - reach) / side), z1 = Math.ceil((z + reach) / side)
    const straight = Math.max(0, high - round)
    for (let k = 0; k < floors; k++) {
      const y = bottom + (k + 0.5) * floor - base
      if (y > high - FAR) break
      const above = Math.max(0, y - straight), tilt = lean * Math.max(0, y)
      // A tower is a little wider low down than at the base and in the middle.
      const girth = round * (1 + 0.15 * Math.exp(-((y - 0.25 * high) ** 2) / (0.06 * high * high + 1)))
      for (let j = z0; j <= z1; j++) {
        const dz = (j + 0.5) * side - z, row = (((j % grid) + grid) % grid) * grid + k * grid * grid
        for (let i = x0; i <= x1; i++) {
          const dx = (i + 0.5) * side - x - tilt
          const depth = girth - Math.sqrt(dx * dx + dz * dz + above * above * 1.05)
          if (depth <= FAR) continue
          const at = row + ((i % grid) + grid) % grid, was = data[at], h = Math.max(soft - Math.abs(was - depth), 0) / soft
          data[at] = Math.max(was, depth) + h * h * soft * 0.25
        }
      }
    }
  }
  for (let k = 0; k < floors; k++) {
    const y = bottom + (k + 0.5) * floor - base
    for (let i = k * grid * grid, end = i + grid * grid; i < end; i++) data[i] = Math.min(data[i], y * 1.1 + 25)
  }
  const texture = new Data3DTexture(data, grid, grid, floors)
  texture.format = RedFormat; texture.type = FloatType; texture.internalFormat = 'R16F'
  texture.minFilter = texture.magFilter = LinearFilter
  texture.wrapS = texture.wrapT = RepeatWrapping; texture.wrapR = ClampToEdgeWrapping
  texture.unpackAlignment = 4
  texture.needsUpdate = true
  return { texture, towers, scene }
}
