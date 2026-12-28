import { makeTarget, makeTexture, Pass } from './card.js'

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

// The towers flow into each other: what is added up for a place is e to the power of the depth in each of them.
const MELT = 35, FAR = 420, LESS = 22
const girth = (round, high, y) => round * (1 + 0.15 * Math.exp(-((y - 0.25 * high) ** 2) / (0.06 * high * high + 1)))
const weak = high => Math.min(1, Math.max(0, (420 - high) / 260))

// `hero` is a cloud that has to be in a certain place, for a camera that flies along it or through it.
export function makeTowers(scene, seed = 11, hero = null) {
  const { across, base } = scene
  const towers = scene.fill(chance(seed)).filter(t => !hero || Math.hypot(t.x - hero.x, t.z - hero.z) > hero.wide * 1.5 + 300)
  if (hero) cumulus(towers, chance(hero.seed ?? 5), hero.x, hero.z, hero.wide, hero.tall, hero.lean ?? 0.1)
  const wrap = v => ((v % across) + across) % across
  for (const t of towers) { t.x = wrap(t.x); t.z = wrap(t.z); t.straight = Math.max(0, t.high - t.round); t.weak = weak(t.high) }
  return {
    scene, towers,
    // How deep a place lies inside a cloud, as the volume says it, for a camera's path.
    depth(x, y, z) {
      y -= base; let sum = 0
      for (const t of towers) {
        if (y > t.high + FAR) continue
        const half = across / 2, dx = wrap(x - t.x - t.lean * Math.max(0, y) + half) - half, dz = wrap(z - t.z + half) - half, above = Math.max(0, y - t.straight)
        const d = girth(t.round, t.high, y) - Math.sqrt(dx * dx + dz * dz + above * above * 1.05)
        if (d > -FAR) sum += Math.exp(Math.min(d, 300) / MELT)
      }
      return Math.min(sum > 0 ? MELT * Math.log(sum) - LESS : -FAR, y * 1.1 + 25)
    },
  }
}

// The volume before it is bent. r: the sum over the towers, g: the same, but of how torn each is.
export function makeShell(gl, { scene, towers }) {
  const { across, bottom, top, base, grid, floors } = scene, list = []
  for (const t of towers) {
    const reach = t.round * 1.15 + FAR
    for (const ox of [-across, 0, across]) for (const oz of [-across, 0, across]) {
      const x = t.x + ox, z = t.z + oz
      if (x + reach + t.lean * t.high > 0 && x - reach < across && z + reach > 0 && z - reach < across) list.push([x, z, t.round, t.high, t.lean, t.weak, 0, 0])
    }
  }
  const rows = Math.ceil(list.length / 256) * 2, data = new Float32Array(256 * rows * 4)
  list.forEach((t, i) => { data.set(t.slice(0, 4), ((i >> 8) * 512 + (i & 255)) * 4); data.set(t.slice(4), ((i >> 8) * 512 + 256 + (i & 255)) * 4) })
  const given = { list: makeTexture(gl, { width: 256, height: rows, format: 'rgba32f', data, smooth: false }), box: [across, bottom, top, base], layer: 0 }
  const target = makeTarget(gl, { width: grid, height: grid, depth: floors, format: 'rg16f', wrap: 'sides' })
  const pass = new Pass('Shell', `
    uniform vec4 box; uniform float layer; flat in vec4 one; flat in vec2 two; in vec2 at; layout(location = 0) out vec4 sum;
    void main() {
      float y = mix(box.y, box.z, layer) - box.w, high = one.w, above = max(0.0, y - max(0.0, high - one.z)), low = y - 0.25 * high;
      float girth = one.z * (1.0 + 0.15 * exp(-low * low / (0.06 * high * high + 1.0)));
      float depth = girth - sqrt(dot(at, at) + above * above * 1.05);
      if (depth < -${FAR}.0) discard;
      float share = exp(min(depth, 300.0) / ${MELT}.0);
      sum = vec4(share, share * two.y, 0.0, 0.0);
    }`, given, {}, {
    many: list.length,
    vertex: `
    uniform sampler2D list; uniform vec4 box; uniform float layer; flat out vec4 one; flat out vec2 two; out vec2 at;
    void main() {
      ivec2 i = ivec2(gl_InstanceID & 255, (gl_InstanceID >> 8) * 2);
      one = texelFetch(list, i, 0); two = texelFetch(list, i + ivec2(0, 1), 0).xy;
      float y = mix(box.y, box.z, layer) - box.w, reach = y > one.w + ${FAR}.0 ? 0.0 : one.z * 1.15 + ${FAR}.0;
      at = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * reach;
      gl_Position = vec4((one.xy + vec2(two.x * max(0.0, y), 0.0) + at) / box.x * 2.0 - 1.0, 0.0, 1.0);
    }`,
  })
  for (let i = 0; i < floors; i++) { gl.bindFramebuffer(gl.FRAMEBUFFER, target.buffer); gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, target.texture.texture, 0, i); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT) }
  Pass.adding = true; pass.fill(gl, target); Pass.adding = false
  pass.dispose(gl); given.list.dispose()
  return target.texture
}
export const depthOf = 'max(-' + FAR + '.0, ' + MELT + '.0 * log(max(s.r, 1e-6)) - ' + LESS + '.0)'
