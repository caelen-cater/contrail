import { ClampToEdgeWrapping, Data3DTexture, FloatType, LinearFilter, RepeatWrapping, RGFormat } from 'three'

// Weather is a list of towers. Every cloud is a handful of them, standing on one flat base; a tower is a cylinder with a
// round top. From the list comes the shell: a volume that says for every place how deep inside a cloud it is, in metres.
// The volume repeats itself after `across` metres, so the whole sky is made of it.

const chance = seed => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }

// A cloud is a low plate with an uneven edge, and on it towers in groups, the highest near the middle.
function cumulus(towers, random, x, z, wide, tall, lean = 0.12) {
  const least = towers.least ?? 110
  const turn = random() * Math.PI, long = 1 + random() * 0.8
  const put = (u, v, round, high) => towers.push({ x: x + u * Math.cos(turn) - v * Math.sin(turn), z: z + u * Math.sin(turn) + v * Math.cos(turn), round, high, lean })
  const plate = Math.round(5 + wide / 130)
  for (let i = 0; i < plate; i++) {
    const out = Math.sqrt(random()), way = random() * 6.2832, round = Math.max(least, wide * (0.22 + 0.2 * random()))
    put(Math.cos(way) * out * wide * 1.05 * long, Math.sin(way) * out * wide * 1.05 / long, round, Math.min(tall * 0.5, round * (0.55 + 0.5 * random())))
  }
  const groups = Math.max(1, Math.round(wide / 330 * (0.7 + 0.6 * random())))
  for (let g = 0; g < groups; g++) {
    const out = g ? 0.25 + 0.55 * random() : 0.12, way = random() * 6.2832, cu = Math.cos(way) * out * wide * long, cv = Math.sin(way) * out * wide / long
    const high = tall * (g ? 0.4 + 0.45 * random() : 1), across = Math.max(least * 1.2, wide * (0.28 + 0.16 * random()), high * 0.34)
    for (let i = 0, many = Math.round(3 + across / 70); i < many; i++) {
      const o = Math.sqrt(random()), w = random() * 6.2832, round = Math.max(least, across * (0.4 + 0.3 * random()) * (1.05 - 0.4 * o))
      put(cu + Math.cos(w) * o * across, cv + Math.sin(w) * o * across, round, Math.max(round * 0.7, high * (1 - 0.55 * o * o) * (0.72 + 0.28 * random())))
    }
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
        if (luck < 0.2) continue
        const wide = luck > 0.84 ? 1000 + 500 * random() : luck > 0.45 ? 480 + 420 * random() : 190 + 220 * random()
        cumulus(towers, random, x, z, wide, Math.min(1350, 130 + wide * (0.6 + 0.45 * random())))
        for (let k = Math.floor(random() * 4); k > 0; k--) {
          const way = random() * 6.28, far = wide * 1.5 + random() * 900, small = 110 + 150 * random()
          cumulus(towers, random, x + Math.cos(way) * far, z + Math.sin(way) * far, small, small * (0.6 + 0.4 * random()))
        }
      }
      return towers
    },
  },
  // The same with one large cloud, to fly along.
  large: {
    across: 32000, bottom: 1150, top: 4150, base: 1200, grid: 320, floors: 64,
    fill(random) { return SCENES.fair.fill.call(this, random) },
  },
  // A broken deck, tops between 2500 and 5000 m.
  deck: {
    across: 48000, bottom: 1550, top: 5150, base: 1600, grid: 384, floors: 48,
    fill(random) {
      const towers = Object.assign([], { least: 150 }), cell = 2400, n = this.across / cell, turn = 6.2832 / this.across
      // Where the deck is closed and where it opens.
      const open = (x, z) => Math.sin(x * turn * 2 + 1 + 1.3 * Math.sin(z * turn * 3)) + Math.sin(z * turn * 3 + 2 + 1.6 * Math.sin(x * turn * 2 + 4)) + 0.8 * Math.sin((x + 2 * z) * turn * 3)
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        const x = (i + 0.5 + (random() - 0.5)) * cell, z = (j + 0.5 + (random() - 0.5)) * cell, luck = random(), gap = open(x, z)
        if (luck < 0.18 + 0.27 * gap) { if (random() < 0.35) cumulus(towers, random, x, z, 260 + 260 * random(), 220 + 250 * random()); continue }
        const large = luck > 0.93 - 0.05 * gap
        const wide = large ? 1300 + 700 * random() : 700 + 900 * random()
        cumulus(towers, random, x, z, wide, large ? 1900 + 1400 * random() : 420 + wide * (0.35 + 0.45 * random()), 0.16)
      }
      return towers
    },
  },
}

export function makeShell(scene, seed = 11, hero = null) {
  const { across, bottom, top, base, grid, floors } = scene
  const towers = scene.fill(chance(seed)).filter(t => !hero || Math.hypot(t.x - hero.x, t.z - hero.z) > hero.wide * 1.5 + 300)
  if (hero) cumulus(towers, chance(hero.seed ?? 5), hero.x, hero.z, hero.wide, hero.tall, hero.lean ?? 0.1)
  const FAR = -420, data = new Float32Array(grid * grid * floors).fill(FAR), torn = new Float32Array(data.length).fill(0.5), pull = new Float32Array(data.length)
  const side = across / grid, floor = (top - bottom) / floors, soft = 90
  for (const { x, z, round, high, lean } of towers) {
    const reach = round * 1.15 - FAR
    const x0 = Math.floor((x - reach) / side), x1 = Math.ceil((x + reach + lean * high) / side), z0 = Math.floor((z - reach) / side), z1 = Math.ceil((z + reach) / side)
    const straight = Math.max(0, high - round), weak = Math.min(1, Math.max(0, (420 - high) / 260))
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
          const force = Math.exp(depth / 60)
          torn[at] = (torn[at] * pull[at] + weak * force) / (pull[at] + force); pull[at] += force
        }
      }
    }
  }
  for (let k = 0; k < floors; k++) {
    const y = bottom + (k + 0.5) * floor - base
    for (let i = k * grid * grid, end = i + grid * grid; i < end; i++) data[i] = Math.min(data[i], y * 1.1 + 25)
  }
  // r: the depth, g: how torn the cloud is there, 0 for large ones and 1 for scraps.
  const both = new Float32Array(data.length * 2)
  for (let i = 0; i < data.length; i++) { both[2 * i] = data[i]; both[2 * i + 1] = torn[i] }
  const texture = new Data3DTexture(both, grid, grid, floors)
  texture.format = RGFormat; texture.type = FloatType; texture.internalFormat = 'RG16F'
  texture.minFilter = texture.magFilter = LinearFilter
  texture.wrapS = texture.wrapT = RepeatWrapping; texture.wrapR = ClampToEdgeWrapping
  texture.unpackAlignment = 4
  texture.needsUpdate = true
  // What the volume says, for the camera's path.
  const depth = (x, y, z) => {
    const at = (v, n, wrap) => { v -= 0.5; const i = Math.floor(v), f = v - i, c = j => wrap ? ((j % n) + n) % n : Math.min(n - 1, Math.max(0, j)); return [c(i), c(i + 1), f] }
    const [i0, i1, fi] = at(x / side, grid, true), [j0, j1, fj] = at(z / side, grid, true), [k0, k1, fk] = at((y - bottom) / floor, floors, false)
    const v = (i, j, k) => data[k * grid * grid + j * grid + i], mix = (a, b, f) => a + (b - a) * f
    return mix(mix(mix(v(i0, j0, k0), v(i1, j0, k0), fi), mix(v(i0, j1, k0), v(i1, j1, k0), fi), fj), mix(mix(v(i0, j0, k1), v(i1, j0, k1), fi), mix(v(i0, j1, k1), v(i1, j1, k1), fi), fj), fk)
  }
  return { texture, towers, scene, depth }
}
