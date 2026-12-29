// The kinds of thick cloud. A layer of cloud is a list of bodies, all measured in metres, in a piece of sky that repeats
// itself after `across` metres; some layers are a sheet besides. The card makes a volume of depths from them (volumes.js).
//
// A body is a tower: a cylinder with a round top that stands on the layer's base. If it has a `low` it is a cushion that
// hangs in the air between `low` and `high`, with its rim rounded by `edge`.

import { clamp, dice as chance, smooth as slope } from '../math.js'
const TURN = 6.283185307

// A cloud: a low, bent foot of a few lobes with a frayed edge, and heads that rise from it wherever the air rises just
// now, the tallest seldom in the middle. A head is a tower with smaller domes on its shoulders. `grow`: from 1, all heads
// boil, to 0, a cloud that has stopped, flat, smooth and torn.
function heap(bodies, random, x, z, wide, tall, { least = 110, lean = 0.12, grow = 1 } = {}) {
  const turn = random() * Math.PI, long = 1.15 + random() * 0.75, bent = (random() - 0.5) * 1.3, between = (a, b) => a + (b - a) * random()
  const cloud = bodies.clouds = (bodies.clouds ?? 0) + 1
  const put = (u, v, round, high, more) => bodies.push({ cloud, x: x + u * Math.cos(turn) - v * Math.sin(turn), z: z + u * Math.sin(turn) + v * Math.cos(turn), round, high, lean, ...more })
  const line = s => [(s - 0.5) * 2 * wide * long * 0.72, wide * bent * (0.25 - (2 * s - 1) ** 2)]   // the foot's middle line
  const lobes = Math.max(1, Math.round(1.4 + wide / 240)), girths = []
  for (let i = 0; i < lobes; i++) {
    const s = lobes > 1 ? i / (lobes - 1) : 0.5, [u, v] = line(s), round = girths[i] = Math.max(least, wide * between(0.36, 0.62) * (1 - 0.35 * Math.abs(2 * s - 1) ** 2))
    put(u + between(-0.1, 0.1) * wide, v + between(-0.22, 0.22) * wide, round, Math.min(tall * 0.42, round * between(0.42, 0.72)), { weak: 0.3 - 0.35 * grow + (grow < 0.2 ? 0.35 * random() : 0) })
  }
  for (let i = Math.round(2 + wide / 170); i > 0; i--) {
    const s = random(), [u, v] = line(s), side = random() < 0.5 ? -1 : 1, girth = girths[Math.min(lobes - 1, Math.floor(s * lobes))]
    put(u + between(-0.35, 0.35) * wide, v + side * girth * between(0.7, 1.15), Math.max(least * 0.85, wide * between(0.13, 0.26)), Math.max(least * 0.8, wide * between(0.09, 0.22)), { weak: between(0.35, 0.9) })
  }
  const heads = Math.max(1, Math.round((0.6 + wide / 300) * between(0.75, 1.35))), peak = between(0.12, 0.88)
  for (let g = 0; g < heads; g++) {
    const s = g ? random() : peak, [u, v] = line(s), off = Math.abs(s - peak), girth = girths[Math.min(lobes - 1, Math.floor(s * lobes))]
    const high = tall * (g ? Math.max(0.3, between(0.42, 0.98) - 0.5 * off) : 1), boils = grow * between(0.25, 1.1), cu = u, cv = v + between(-0.55, 0.55) * girth
    const round = Math.max(least * 1.3, Math.min(girth * 0.9, high * between(0.38, 0.62)))
    put(cu, cv, round, high, { weak: -boils })
    if (high < least * 2.2) continue
    // Domes on its shoulders, and a lower neighbour that it has grown out of.
    for (let k = Math.round(between(3, 6)); k > 0; k--) { const w = random() * TURN, up = between(-0.7, 0.5), r = round * between(0.42, 0.68), out = round * Math.sqrt(1 - Math.min(0.9, up * up)) * between(0.7, 0.95), y = Math.max(r * 0.6, high - round + up * round); put(cu + Math.cos(w) * out + lean * 0, cv + Math.sin(w) * out, r, y + r, { low: y - r, edge: r, weak: -boils }) }
    for (let k = 1 + Math.floor(high / 1100), w = random() * TURN; k > 0; k--, w += 2.1 + random()) { const r = round * between(0.7, 1.05); put(cu + Math.cos(w) * r * 1.05, cv + Math.sin(w) * r * 1.05, r, high * between(0.36, 0.72), { weak: 0.15 - 0.6 * boils }) }
  }
}

// A small one: a few shreds that hang together, hardly begun or nearly gone.
function scrap(bodies, random, x, z, wide, { least = 110, lean = 0.3 } = {}) {
  const turn = random() * 0.9 - 0.3, cloud = bodies.clouds = (bodies.clouds ?? 0) + 1, between = (a, b) => a + (b - a) * random(), whole = between(0.25, 0.7)
  for (let i = Math.round(3 + wide / 55); i > 0; i--) {
    const u = between(-1, 1) * (wide * 1.6 + 90), v = between(-1, 1) * wide * 0.75, out = Math.abs(u) / (wide * 1.6 + 90), round = Math.max(least * 0.68, wide * between(0.3, 0.55) * (1 - 0.35 * out)), low = between(-20, 90) + 60 * out
    bodies.push({ cloud, x: x + u * Math.cos(turn) - v * Math.sin(turn), z: z + u * Math.sin(turn) + v * Math.cos(turn), round, low, high: low + Math.max(90, round * between(0.7, 1.5)), edge: Math.min(round, 80), lean, weak: whole + 0.45 * out })
  }
}

// A thunderstorm: plumes that climb on each other's shoulders to ten kilometres and more, each a string of heads with
// smaller heads round them; the ice that spreads out under the warm air above and is carried off by the wind there; a wide
// dark foot; and young towers in line on the side the wind comes from.
function storm(bodies, random, x, z, { top = 10800, wide = 5200, away = [1, 0.25], anvil = 1 } = {}) {
  const long = Math.hypot(...away), ax = away[0] / long, az = away[1] / long, sx = -az, sz = ax, between = (a, b) => a + (b - a) * random()
  const cloud = bodies.clouds = (bodies.clouds ?? 0) + 1
  const put = (u, v, round, high, more = {}) => bodies.push({ cloud, x: x + u * ax + v * sx, z: z + u * az + v * sz, round, high, lean: 0, weak: 0, ...more })
  const head = (u, v, y, round) => { y = Math.min(y, top + 450 - round); put(u, v, round, y + round, { low: y - round, edge: round }) }   // nothing stands out of its volume
  const plume = (u, v, high, round) => {
    let y = round * 0.4, lean = between(0.05, 0.16)
    for (let i = 0; i < 24 && y + round < high; i++) {
      head(u, v, y, round)
      for (let k = 0; k < 6; k++) { const w = random() * TURN, up = between(-0.35, 0.95), flat = Math.sqrt(1 - up * up) * between(0.75, 0.95), r = round * between(0.34, 0.6); head(u + Math.cos(w) * flat * round, v + Math.sin(w) * flat * round, y + up * round * 0.9, r) }
      const step = round * between(0.55, 0.85); y += step; u += lean * step + between(-0.25, 0.25) * round; v += between(-0.25, 0.25) * round
      round = Math.max(700, round * between(0.88, 1.02))
    }
    // One great head at the top, and others about it.
    head(u, v, high - round, round * 1.1)
    for (let k = 0; k < 9; k++) { const w = random() * TURN, up = between(0, 1), flat = Math.sqrt(1 - up * up), r = round * between(0.35, 0.6); head(u + Math.cos(w) * flat * round, v + Math.sin(w) * flat * round, high - round + up * round * 0.85, r) }
  }
  // The foot.
  for (let i = 0; i < 46; i++) { const out = Math.sqrt(random()), way = random() * TURN; put(Math.cos(way) * out * wide * 1.15 - wide * 0.4, Math.sin(way) * out * wide * 0.9, between(700, 1300), between(600, 1500)) }
  // The pillar, and beside it the towers that are still growing, lower the farther they stand back.
  plume(0, 0, top + 250, 2300)
  for (let i = 0; i < 13; i++) { const w = i * 2.399, o = wide * between(0.42, 0.62) * Math.sqrt(0.3 + i / 6); plume(Math.cos(w) * o, Math.sin(w) * o * 1.15, top * between(0.78, 0.95), between(1350, 1900)) }
  // Under the ice, where the rain falls, the cloud is as deep as beside the pillar: from the side a storm is a mountain, and no stem.
  for (let i = 0; i < 9; i++) plume(wide * (0.55 + 0.17 * i + between(-0.06, 0.06)), wide * between(-0.55, 0.55), top * between(0.84, 0.92) * (1 - 0.012 * i), between(1500, 1950))
  for (const [back, side, high, round] of [[0.6, 0.15, 0.86, 2000], [0.75, -0.4, 0.74, 1900], [0.95, 0.4, 0.66, 1800], [1.15, -0.05, 0.58, 1700], [1.4, -0.35, 0.46, 1500], [1.5, 0.3, 0.4, 1400], [1.8, 0.05, 0.3, 1200], [2.1, -0.15, 0.22, 1000], [2.4, 0.1, 0.15, 800]]) plume(-wide * back + between(-300, 300), wide * side + between(-400, 400), top * high * between(0.92, 1.08), round)
  if (anvil) {
    // The ice: a fan with the wind, thick near the pillar and thin at the end, and a little of it against the wind too.
    // It is one sheet and not many clouds: broad cushions that lie deep in each other, and only its end and its rims are thin enough to come apart.
    const reach = wide * 7.2 * anvil, back = wide * 0.5, many = 520
    for (let i = 0; i < many; i++) {
      const s = i / many, u = -back + s * (reach + back), fan = wide * (0.9 + 2.4 * Math.sqrt(s)), v = (random() * 2 - 1) * fan, side = Math.abs(v) / fan, round = wide * between(0.5, 0.8) * (1 + 0.5 * s)
      // Flat on top, where the warm air holds it down; its underside rises towards the rims, so from the side it is a wedge.
      const rim = Math.max(slope(0.72, 1, side), slope(0.62, 1, s)), high = top + 80 - 100 * random() - 220 * s, thin = Math.max(360, 2900 * (1 - s) ** 1.15 * (1 - 0.7 * side * side) * between(0.88, 1) * slope(-0.25, 0.14, s))
      put(u, v, round, high, { low: high - thin, edge: Math.min(round, thin * 0.5), weak: 0.9 * rim, aloft: true })   // aloft: the rain falls under the towers, not under the middle of the ice
    }
    // The dome that the strongest air pushes through the lid.
    head(wide * 0.1, 0, top - 600, 1050)
  }
}

// How closed the sky is at a place, from waves that fit into the piece that repeats.
const swell = (across, a = 0) => { const t = TURN / across; return (x, z) => (Math.sin(x * t * 2 + 1 + a + 1.3 * Math.sin(z * t * 3)) + Math.sin(z * t * 3 + 2 + 1.6 * Math.sin(x * t * 2 + 4 + a)) + 0.8 * Math.sin((x + 2 * z) * t * 3 + a)) / 2.8 }

/**
 * Every kind: how large the piece of sky is, where the layer lies above its base, how many floors its volume has, and
 * `cover` how closed it is and how much light seeps through where it is, `mean` how much of the sky is cloud, `keeps` how much
 * of a cloud is left when those that live are at their weakest, and
 * `form`: `size` of its heads against those of a fair cumulus, `push` how far they stand out, `soft` its rims, `torn` how
 * much it is in shreds, `thick` how much light it takes in a metre, `deep` how well light seeps through all of it,
 * `flat` whether it stands on a level base, `ice` the height from which on it is ice, `wide` how many metres the large waves of the sky take from it here and there.
 */
export const KINDS = {
  // Fair weather. amount: from a few scraps (0) to a sky that is half covered (1); tall: 0.5 flat, 1 fair, 2 heaped up.
  cumulus: {
    base: 1200, across: 32000, form: { size: 1, push: 1.2, soft: 0.7, torn: 0, thick: 0.17, deep: 1, flat: 1, wide: 60 },
    cover: ({ amount = 0.5 }) => [0.45 * amount, 0.35],
    mean: ({ amount = 0.5 }) => 0.1 + 0.5 * amount,
    shape: ({ tall = 1 }) => ({ below: 50, above: Math.round(1550 * Math.max(0.6, tall)), floors: Math.round(40 * Math.max(0.6, tall)) }),
    fill(random, { across, amount = 0.5, tall = 1 }) {
      const bodies = [], cell = 3200, n = across / cell, empty = 0.62 - 0.84 * amount, large = 0.98 - 0.28 * amount
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        const x = (i + 0.5 + (random() - 0.5) * 0.9) * cell, z = (j + 0.5 + (random() - 0.5) * 0.9) * cell, luck = random()
        if (luck < empty) continue
        const wide = luck > large ? 950 + 650 * random() : luck > 0.62 - 0.34 * amount ? 420 + 480 * random() ** 1.3 : 210 + 210 * random(), grow = random() < 0.22 ? 0 : 0.35 + 0.75 * random()
        if (wide < 330) scrap(bodies, random, x, z, wide)
        else heap(bodies, random, x, z, wide, Math.min(1350 * tall, (130 + wide * (0.5 + 0.4 * random()) * (0.45 + 0.55 * Math.min(1, grow * 1.6))) * tall), { grow })
        for (let k = Math.floor(random() * 1.9); k > 0; k--) {
          const way = random() * 6.28, far = wide * 1.7 + random() * 900
          scrap(bodies, random, x + Math.cos(way) * far, z + Math.sin(way) * far, 130 + 190 * random())
        }
      }
      return bodies
    },
  },
  // Rolls and flakes with light between them. amount 0.5: a broken field, 1: nearly closed.
  stratocumulus: {
    base: 900, across: 32000, form: { size: 1, push: 0.85, soft: 1, torn: 0, thick: 0.15, deep: 1.7, flat: 1, wide: 40 },
    cover: ({ amount = 0.8 }) => [slope(0.35, 1, amount) * 0.9, 0.24],
    mean: ({ amount = 0.8 }) => 0.35 + 0.5 * amount,
    keeps: 0.55,
    shape: () => ({ below: 50, above: 1050, floors: 32 }),
    fill(random, { across, amount = 0.8 }) {
      const bodies = [], cell = 1000, n = across / cell, turn = TURN / across, open = swell(across, 2)
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        const x = (i + 0.5 + (random() - 0.5)) * cell, z = (j + 0.5 + (random() - 0.5)) * cell
        const roll = Math.sin((x * 9 + z * 4) * turn + 1.7 * Math.sin((z * 3 - x) * turn)) + 0.8 * Math.sin((x - z * 3) * turn * 2 + 2)
        if (random() < 0.16 - 0.2 * roll + (1 - amount) * (0.75 + 0.6 * open(x, z))) continue
        const cloud = bodies.clouds = (bodies.clouds ?? 0) + 1
        for (let k = 0; k < 4; k++) bodies.push({ cloud, x: x + (random() - 0.5) * cell, z: z + (random() - 0.5) * cell, round: 330 + 330 * random(), high: 260 + 240 * random() + 130 * Math.max(0, roll), lean: 0.05 })
      }
      return bodies
    },
  },
  // A low grey ceiling without a gap. amount: how even it is.
  stratus: {
    base: 420, across: 32000, form: { size: 1, push: 0.3, soft: 2.2, torn: 0.25, thick: 0.06, deep: 6.2, flat: 0, wide: 0 },
    cover: () => [1, 0.27],
    mean: () => 1,
    shape: () => ({ below: 170, above: 560, floors: 24 }), sheet: { low: 0, high: 380, uneven: 95, swell: 130, cells: [2, 5, 11] },
  },
  // The cloud of a rainy day: thick, dark, and only its underside is ever seen.
  nimbostratus: {
    base: 750, across: 32000, form: { size: 1, push: 0.5, soft: 2.6, torn: 0.35, thick: 0.05, deep: 3.6, flat: 0, wide: 0 },
    cover: () => [1, 0.155],
    mean: () => 1,
    shape: () => ({ below: 260, above: 1500, floors: 32 }), sheet: { low: 0, high: 1250, uneven: 230, swell: 460, cells: [2, 5, 9] },
  },
  // Shreds that a wet wind drives along below a rain cloud.
  scud: {
    base: 330, across: 32000, form: { size: 1, push: 1, soft: 2.4, torn: 0.9, thick: 0.035, deep: 4, flat: 0, wide: 90 },
    cover: ({ amount = 0.5 }) => [0.25 * amount, 0.7],
    mean: () => 0.2,
    shape: () => ({ below: 130, above: 420, floors: 20 }),
    fill(random, { across, amount = 0.5 }) {
      const bodies = [], cell = 1600, n = across / cell, open = swell(across, 5)
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        const x = (i + random()) * cell, z = (j + random()) * cell
        if (random() > amount * (0.75 + 0.7 * open(x, z))) continue
        const cloud = bodies.clouds = (bodies.clouds ?? 0) + 1, turn = random() * 0.9, long = 260 + 620 * random()
        for (let k = Math.round(4 + 6 * random()); k > 0; k--) { const o = random() * 2 - 1, u = o * long, v = (random() - 0.5) * 260, round = (120 + 130 * random()) * (1.1 - 0.5 * o * o), low = 60 * random() - 50; bodies.push({ cloud, x: x + u * Math.cos(turn) - v * Math.sin(turn), z: z + u * Math.sin(turn) + v * Math.cos(turn), round, low, high: low + 90 + 190 * random(), edge: 60, lean: 0.35, weak: 0.75 + 0.25 * random() }) }
      }
      return bodies
    },
  },
  // A mackerel sky: thousands of flakes in ripples, in patches with blue between.
  altocumulus: {
    base: 3800, across: 16000, form: { size: 0.25, push: 0.9, soft: 1.5, torn: 0.1, thick: 0.05, deep: 2.5, flat: 0, wide: 210 },
    cover: ({ amount = 0.6 }) => [0.45 * amount, 0.65],
    mean: ({ amount = 0.6 }) => 0.7 * amount,
    keeps: 0.3,
    shape: () => ({ below: 60, above: 330, floors: 20 }),
    fill(random, { across, amount = 0.6 }) {
      const bodies = [], step = 320, row = 400, n = Math.round(across / step), m = Math.round(across / row), open = swell(across, 1), t = TURN / across
      for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) {
        let x = (i + 0.5 * (j % 2) + (random() - 0.5) * 0.5) * across / n, z = (j + (random() - 0.5) * 0.34) * across / m
        const gap = open(x, z), size = clamp(0.35 + 1.25 * (amount - 0.42) + 0.42 * gap + 0.3 * (random() - 0.5), 0, 1)
        if (size < 0.22) continue
        // The ripples bend with the wind.
        z += 340 * Math.sin(x * t * 2 + 1) + 190 * Math.sin(x * t * 5 + z * t * 2)
        x += 260 * Math.sin(z * t * 3)
        const round = 95 + 95 * size, cloud = bodies.clouds = (bodies.clouds ?? 0) + 1, high = 95 + 120 * size
        for (let k = 0; k < 2; k++) bodies.push({ cloud, x: x + (k - 0.5) * round * 1.1, z: z + (random() - 0.5) * 60, round: round * (0.8 + 0.3 * random()), low: 10 + 30 * random(), high: high * (0.8 + 0.4 * random()), edge: 70, lean: 0, weak: 0.55 - 0.5 * size })
      }
      return bodies
    },
  },
  // Thunderstorms, with fair clouds about them.
  storm: {
    base: 900, across: 64000, form: { size: 2, push: 0.8, soft: 1, torn: 0, thick: 0.12, deep: 1.4, flat: 1, wide: 0, ice: 7300 },
    cover: () => [0.12, 0.2],
    mean: () => 0.3,
    keeps: 0.85,
    shape: ({ top = 10800 }) => ({ below: 100, above: top + 650, floors: 72 }),
    fill(random, { across, x = -22300, z = -19800, top = 10900, away = [0.3, -1], anvil = 1 }) { // seen from the hill it stands out over the sea, left of the middle, and its ice is drawn out to the right and a little this way, over half the sky
      const bodies = []
      storm(bodies, random, x, z, { top, away, anvil })
      for (let i = 0; i < 34; i++) {
        const u = random() * across, v = random() * across, half = across / 2, from = (a, b) => Math.hypot(((u - a) % across + across * 1.5) % across - half, ((v - b) % across + across * 1.5) % across - half)
        if (from(x, z) < 15000 || from(7300, -27400) < 13000 || from(7300 + (x - 7300) * 0.55, -27400 + (z + 27400) * 0.55) < 11000) continue // none stands over the hill or before the storm
        const wide = 900 + 1500 * random() ** 2
        heap(bodies, random, u, v, wide, wide * (0.7 + 0.9 * random()), { least: 260 })
      }
      return bodies
    },
  },
  // A broken deck with high tops, to fly above.
  deck: {
    base: 1600, across: 48000, form: { size: 1, push: 1, soft: 1, torn: 0, thick: 0.15, deep: 1, flat: 1, wide: 0 },
    cover: () => [0.4, 0.35],
    mean: () => 0.65,
    keeps: 0.4,
    shape: () => ({ below: 50, above: 3550, floors: 48 }),
    fill(random, { across }) {
      const bodies = [], cell = 2400, n = across / cell, open = swell(across), rises = swell(across, 3), more = { least: 150, lean: 0.16 }
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        const x = (i + 0.5 + (random() - 0.5)) * cell, z = (j + 0.5 + (random() - 0.5)) * cell, luck = random(), gap = open(x, z), lift = rises(x, z)
        // Broad, calm sheets that have spread out under warmer air, shreds in the gaps, and towers, more of them where all of the air rises.
        if (luck > 0.16 + 0.42 * gap) for (let k = 0; k < 4; k++) { const cloud = bodies.clouds = (bodies.clouds ?? 0) + 1, round = 520 + 620 * random(), high = 300 + 260 * random() + 160 * Math.max(0, lift); bodies.push({ cloud, x: x + (random() - 0.5) * cell * 1.15, z: z + (random() - 0.5) * cell * 1.15, round, high, low: 20 + 60 * random(), edge: Math.min(round * 0.5, high * 0.48), lean: 0, weak: 0.05 + 0.4 * random() }) }
        else if (random() < 0.7) for (let k = Math.floor(2 + 4 * random()); k > 0; k--) { const cloud = bodies.clouds = (bodies.clouds ?? 0) + 1, round = 150 + 260 * random(), low = 120 + 320 * random(); bodies.push({ cloud, x: x + (random() - 0.5) * cell, z: z + (random() - 0.5) * cell, round, low, high: low + 120 + 170 * random(), edge: 90, lean: 0.4, weak: 0.7 + 0.3 * random() }) }
        const up = random() - 0.30 * lift + 0.55 * Math.max(0, gap)
        if (up < 0.13) heap(bodies, random, x, z, 1350 + 900 * random(), 1500 + 1450 * random(), { ...more, grow: 0.7 + 0.4 * random() })
        else if (up < 0.42) heap(bodies, random, x, z, 700 + 800 * random(), 750 + 700 * random(), { ...more, grow: 0.3 + 0.7 * random() })
        else if (up < 0.62) heap(bodies, random, x, z, 420 + 500 * random(), 420 + 380 * random(), { ...more, grow: 0.6 * random() })
      }
      return bodies
    },
  },
}

// Bodies flow into each other: what is added up for a place is e to the power of the depth in each of them. For clouds of size 1.
export const MELT = 35, FAR = 420, LESS = 22
const girth = (round, high, y) => { const slim = slope(1, 2, high / Math.max(round, 1)); return round * ((1 - slim) * (1 + 0.15 * Math.exp(-((y - 0.25 * high) ** 2) / (0.06 * high * high + 1))) + slim * (1.15 - 0.4 * clamp(y / Math.max(high, 1), 0, 1))) }

/**
 * What a layer is made of. `layer`: { kind, seed, base, amount, tall, living, hero, … }; `hero` is a cloud that has to be
 * in a certain place, for a camera that flies along it. Where the layer is `living`, every cloud grows, stands and
 * dissolves in its own time, a quarter of an hour to three quarters.
 */
export function makePlan(layer) {
  const kind = KINDS[layer.kind], { seed = 11, hero = null, living = false } = layer, across = layer.across ?? kind.across, base = layer.base ?? kind.base, form = { ...kind.form, ...layer.form }
  const { keeps = 0 } = kind, { below, above, floors } = kind.shape(layer), scene = { across, base, bottom: base - below, top: base + Math.max(above, hero ? hero.tall * 1.12 + 100 : 0), floors: Math.round(floors * Math.max(1, hero ? (hero.tall * 1.12 + 100) / above : 1)) }, size = form.size
  const all = kind.fill?.(chance(seed), { across, ...layer }) ?? [], bodies = all.filter(b => !hero || Math.hypot(b.x - hero.x, b.z - hero.z) > hero.wide * 1.5 + 300)
  bodies.clouds = all.clouds
  if (hero) heap(bodies, chance(hero.seed ?? 5), hero.x, hero.z, hero.wide, hero.tall, { lean: hero.lean ?? 0.1 })
  const wrap = v => ((v % across) + across) % across, luck = chance(seed * 31 + 7), lives = Array.from({ length: (bodies.clouds ?? 0) + 2 }, () => [900 + 1800 * luck(), luck()])
  // Every cloud as a whole: its middle, how wide it is and how tall, for the rain that falls out of the large ones.
  const heaps = new Map()
  for (const b of bodies) { const h = heaps.get(b.cloud) ?? { x: b.x, z: b.z, sum: 0, u: 0, v: 0, tall: 0, wide: 0 }, w = b.aloft ? 1 : b.round * b.round; heaps.set(b.cloud, h); h.u += w * b.x; h.v += w * b.z; h.sum += w; h.tall = Math.max(h.tall, b.high) }
  for (const h of heaps.values()) { h.x = h.u / h.sum; h.z = h.v / h.sum }
  for (const b of bodies) if (b.low === undefined) { const h = heaps.get(b.cloud); h.wide = Math.max(h.wide, Math.hypot(b.x - h.x, b.z - h.z) * 0.75 + b.round * 0.6) }
  for (const b of bodies) { b.x = wrap(b.x); b.z = wrap(b.z) }
  const plan = {
    layer, heaps: [...heaps.values()].sort((a, b) => b.tall - a.tall), kind: layer.kind, scene, form, bodies, living, sheet: kind.sheet ? { ...kind.sheet, ...layer.sheet } : null, seed,
    // What the bodies are at a time: `r` and `h` are round and high as they are then, `weak` how torn.
    at(time) {
      for (const b of bodies) {
        b.r = b.round; b.h = b.high; b.torn = Math.max(b.weak ?? 0, b.low === undefined ? 1 - slope(90 * size, 330 * size, b.high) : -1)
        if (living) {
          const [long, start] = lives[b.cloud], x = (time / long + start) % 1, life = slope(0, 0.32, x) * (1 - slope(0.6, 1, x)), strong = keeps + (1 - keeps) * life, less = 260 * size
          b.r = (b.round + less) * Math.sqrt(strong) - less; b.h = (b.low ?? 0) + (b.high - (b.low ?? 0)) * (0.3 + 0.7 * strong)
          b.torn = Math.max(b.torn, (1 - strong) * (x > 0.5 ? 1 : 1 - 0.6 * slope(0, 0.15, x))) - 0.5 * life * (1 - slope(0.2, 0.6, x))
        }
      }
      return plan
    },
    // How deep a place lies inside a cloud, before the shell is bent.
    straight(x, y, z) {
      y -= base; let sum = 0; const melt = MELT * size, far = FAR * size
      for (const b of bodies) {
        if (y > b.h + far) continue
        const half = across / 2, dx = wrap(x - b.x - b.lean * Math.max(0, y) + half) - half, dz = wrap(z - b.z + half) - half, out = Math.hypot(dx, dz)
        let d
        if (b.low === undefined) { const up = Math.max(0, y - Math.max(0, b.h - Math.max(0, b.r))); d = girth(b.r, b.h, y) - Math.sqrt(out * out + up * up * 1.05) }
        else { const e = b.edge, a = out - b.r + e, v = Math.abs(y - (b.low + b.h) / 2) - (b.h - b.low) / 2 + e; d = e - Math.hypot(Math.max(a, 0), Math.max(v, 0)) - Math.min(Math.max(a, v), 0) }
        if (d > -far) sum += Math.exp(Math.min(d, 300 * size) / melt)
      }
      return sum > 0 ? melt * Math.log(sum) - LESS * size : -far
    },
  }
  return plan.at(0)
}
