// Aircraft that cross a view now and then, and the trails of those that crossed before. Which there are follows from the
// time and a seed alone: whoever looks at any moment sees a sky in which this has been going on all along.
import { EARTH, fallAt, less, towards, unit } from '../math.js'

const SPEED = 236                                       // metres a second through the air
const SEEN = 230_000                                    // metres: farther away a trail is lost in the haze over the horizon
const NEAR = 95_000                                     // metres: farther away nobody makes out an aircraft, coming or going
/** How long trails last, in seconds. Only a few lengths, because each has a table of its own. */
const LIVES = [260, 620, 1250, 2100]
/** How the wind draws old ones out: across the trail and along it, for each metre higher up. */
const SHEARS = [[0.0027, 0.0068], [-0.0019, 0.0074], [0.0034, -0.0058], [-0.0025, -0.0066]]
/**
 * The airways, as seen from the camera. `aside`: where on the horizon the middle of the way lies, in degrees to the right
 * of the way the camera looks, `far`: how far away that is, `way`: where the aircraft fly to, in the same degrees,
 * `high`: over the sea, `every`: seconds between two chances of an aircraft, `chance`.
 */
const WAYS = {
  ground: [
    { aside: 6, far: 15500, way: 71, high: 10650, every: 1260, chance: 0.62, bold: 1.25 },
    { aside: -16, far: 19000, way: 14, high: 11250, every: 1740, chance: 0.6, bold: 1.25 },
    { aside: 14, far: 31000, way: 277, high: 11850, every: 1120, chance: 0.55, bold: 1.25 },
    { aside: -4, far: 27000, way: 212, high: 10050, every: 2300, chance: 0.5, bold: 1.25 },
  ],
  above: [
    { aside: 6, far: 30000, way: 97, high: 10400, every: 1700, chance: 0.42, strength: 0.4 },
    { aside: -14, far: 52000, way: 247, high: 10900, every: 2100, chance: 0.36, strength: 0.4 },
  ],
  // The display on its hill. A trail there is one quiet event in a wide sky: it arches across the upper half of the picture, far
  // enough to be a thread, and often there is none. Nothing flies overhead, where an old band would be a chalk stroke.
  hill: [
    { aside: 6, far: 17000, way: 96, high: 10650, every: 1700, chance: 0.42, strength: 0.4 },
    { aside: -20, far: 29000, way: 250, high: 11400, every: 2100, chance: 0.36, strength: 0.4 },
  ],
}

/** A number from 0 to 1 that is always the same for the same whole numbers. */
export function luck(...numbers) {
  let h = 0x9E3779B9
  for (const n of numbers) { h = Math.imul(h ^ (n | 0), 0x85EBCA6B); h = Math.imul(h ^ (h >>> 13), 0xC2B2AE35); h ^= h >>> 16 }
  return (h >>> 0) / 4294967296
}

/**
 * @param {number} time seconds
 * @param {object} view
 * @param {number[]} view.at where the camera is
 * @param {number} view.bearing which way it looks, in degrees
 * @param {number} [view.seed]
 * @param {'ground' | 'above' | 'hill'} [view.from] hill: what a display sees all day, fewer and farther
 * @param {number[]} [view.wind] at the height of the aircraft, metres a second to the east and to the south: it carries the trails off
 * @param {number} [view.damp] how long trails last in this air, 0 to 1
 * @param {number} [view.most] so many trails at once
 * @returns {import('../../index').Flight[]} the farthest first
 */
export function traffic(time, { at, bearing, seed = 7, from = 'ground', wind = [0, 0], damp = 0.6, most = from === 'ground' ? 3 : 2 }) {
  const flights = []
  WAYS[from].forEach(({ aside, far, way, high, every, chance, bold, strength }, n) => {
    const out = towards(bearing + aside, 0), x = at[0] + out[0] * far, z = at[2] + out[2] * far, middle = [x, fallAt(x, z) + high, z]
    const flat = towards(bearing + way, 0), longest = LIVES.at(-1) + SEEN / SPEED
    for (let k = Math.floor((time - longest) / every) - 1; k <= Math.ceil((time + NEAR / SPEED) / every); k++) {
      if (luck(seed, n, k, 1) > chance) continue
      const since = time - (k + 0.5 + 0.7 * (luck(seed, n, k, 2) - 0.5)) * every, life = LIVES[Math.min(LIVES.length - 1, Math.floor((damp * 0.75 + luck(seed, n, k, 3) * 0.4) * LIVES.length))]
      const gone = SPEED * since, begins = Math.max(0.13, (gone - SEEN) / SPEED), ends = Math.min(life, (gone + SEEN) / SPEED)
      if (gone < -NEAR || begins >= ends) continue
      // It keeps its height over an earth that is round: far off it flies lower and downwards, or its trail would sink as it goes.
      const forward = unit([flat[0], -gone / EARTH, flat[2]])
      // The trail lies still in the air, and the air moves.
      const position = middle.map((v, i) => v + [flat[0], -gone / (2 * EARTH), flat[2]][i] * gone + [wind[0], 0, wind[1]][i] * since)
      const side = less(middle, at), past = [side[0] + wind[0] * since, 0, side[2] + wind[1] * since], along = past[0] * flat[0] + past[2] * flat[2]
      flights.push({ position, forward, speed: SPEED, seed: 1 + Math.floor(luck(seed, n, k, 4) * 6), from: begins, until: ends, life, shear: SHEARS[Math.floor(luck(seed, n, k, 5) * SHEARS.length)], bold, strength, unseen: Math.abs(gone) > NEAR, since, near: Math.hypot(past[0] - flat[0] * along, past[2] - flat[2] * along) })
    }
  })
  // The youngest are kept. In a list that is drawn from the front, the farthest has to come first.
  return flights.sort((a, b) => a.since - b.since).slice(0, most).sort((a, b) => b.near - a.near)
}
