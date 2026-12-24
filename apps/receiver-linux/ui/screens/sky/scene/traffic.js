// The aircraft and the trails they leave. Nothing is remembered from one frame to the next: which flights there are,
// where each one is and how old every part of its trail is all follow from the time and a number for the place. A
// display that has just been switched on therefore shows the same sky as one that has been watching all afternoon,
// old trails included, and nothing changes at midnight.
//
// A trail is laid on a flat layer far overhead (see camera.js), so it narrows towards the horizon, and an aircraft
// that flies away gets smaller and slower, as it does from the ground. Places on that layer are [east, north], so a
// trail stays where it is when the camera turns.
import { dice, mix } from './almanac.js'
import { layerSpot, onLayer, toWorld } from './camera.js'

const RAD = Math.PI / 180
// One flight comes into the picture in every stretch of this many seconds, and stays in it for at least STAY of them,
// so there is always an aircraft to be seen. Every second flight leaves a trail that outlasts the next two: that is
// the old, spread trail that is always there as well.
const EVERY = 160
const STAY = 1.45
const LEAD = 70                // seconds an aircraft has been flying before it reaches the start of its way
const BACK = 9                 // how many flights ago a trail can still be from
const KEPT = 28
const SHEAR = [Math.cos(0.7), Math.sin(0.7)]     // the wind a little further down blows this far round from the wind up there

/** Where a flight crosses the picture: two points, 0 to 1 from the top left. */
function course(roll) {
  const kind = roll(), flip = roll() < 0.5
  let from, to
  if (kind < 0.6) {
    // from one side of the picture to the other, well above the lower corners
    from = [-0.05, mix(0.1, 0.52, roll())]; to = [1.05, mix(0.06, 0.5, roll())]
    if (Math.abs(to[1] - from[1]) < 0.09) to[1] = from[1] > 0.3 ? from[1] - 0.14 : from[1] + 0.14
  } else if (kind < 0.8) {
    // in from the side and out through the top, which is overhead
    from = [-0.05, mix(0.2, 0.56, roll())]; to = [mix(0.35, 0.95, roll()), -0.05]
  } else {
    // out of the distance: it comes up from the horizon, where its trail narrows to a point, between the clock and
    // the right edge, and no part of its way lies behind the clock
    const low = mix(0.74, 0.84, roll())
    from = [mix(0.44, 0.9, roll()), low]; to = [mix(0.12, 0.9, roll()), -0.05]
    const reach = (low - 0.62) / (low + 0.05)
    if (from[0] + (to[0] - from[0]) * reach < 0.39) to[0] = from[0] + (0.39 - from[0]) / reach
    return roll() < 0.5 ? [from, to] : [to, from]
  }
  return flip ? [[1 - from[0], from[1]], [1 - to[0], to[1]]] : [from, to]
}

const kept = new Map()
/**
 * Flight number `k`: its way across the layer, when, how fast, and what its trail is like.
 * @param sky from almanac.js, worked out for the moment `sky.at` of the scene's clock: the camera's bearing when the
 *   flight is half way picks the patch of sky it crosses, so that it crosses the picture
 */
function flight(k, sky, aspect) {
  const key = `${k}|${sky.key}|${aspect.toFixed(3)}`
  let made = kept.get(key)
  if (made) return made
  const roll = dice(Math.imul(k + 20011, 2246822519) ^ sky.spot)
  const [a, b] = course(roll).map(([x, y]) => onLayer(x, y, aspect))
  const length = Math.hypot(b[0] - a[0], b[1] - a[1])
  // the part of its way on which it is in the picture, a little inside the edges
  let first = 1, last = 0
  for (let i = 0; i <= 64; i++) {
    const at = layerSpot([a[0] + (b[0] - a[0]) * i / 64, a[1] + (b[1] - a[1]) * i / 64], aspect)
    if (at && at[0] > 0.03 && at[0] < 0.97 && at[1] > 0.03 && at[1] < 0.9) { first = Math.min(first, i / 64); last = Math.max(last, i / 64) }
  }
  // as fast as aircraft are; one whose way is short flies it slowly enough to be seen for as long as the others
  const crossing = Math.max(length / mix(0.016, 0.022, roll()), STAY * EVERY / Math.max(0.2, last - first)), speed = length / crossing
  const enters = k * EVERY + (roll() - 0.5) * 0.3 * EVERY - first * crossing
  const bearing = sky.bearingIn(enters + crossing / 2 - sky.at) * RAD, turn = [Math.cos(bearing), Math.sin(bearing)]
  const start = toWorld(a, turn), end = toWorld(b, turn)
  made = {
    enters, start, heading: [(end[0] - start[0]) / length, (end[1] - start[1]) / length], speed, crossing,
    // most trails stay for minutes and spread; in dry air they are gone a few lengths behind the aircraft
    lasts: [roll(), roll(), roll()], spread: mix(0.75, 1.3, roll()), mark: roll() * 200,
  }
  if (kept.size >= KEPT) kept.delete(kept.keys().next().value)
  kept.set(key, made)
  return made
}
// The flights of the sky that is on the display, by their numbers: a frame asks for the same dozen again and again,
// and need not spell out what each is kept under.
const lately = new WeakMap()
function flightOf(k, sky, aspect) {
  let known = lately.get(sky)
  if (!known || known.aspect !== aspect) lately.set(sky, (known = { aspect, flights: new Map() }))
  let made = known.flights.get(k)
  if (!made) known.flights.set(k, (made = flight(k, sky, aspect)))
  return made
}

// what trafficAt gives back: the same lists and the same entries every time, filled in anew
const found = { trails: [], craft: [] }, spare = { trails: [], craft: [] }

/**
 * Every flight whose trail can still be seen at a moment.
 * @param t the scene's clock, in seconds
 * @param sky from almanac.js: its spot picks the flights, its stream moves the trails, its damp says how long they last
 * @returns {{ trails: Array, craft: Array }} places are [east, north] on the layer. The lists are the same ones on
 *   every call, written over: whoever wants to keep one copies it
 */
export function trafficAt(t, sky, aspect) {
  const slot = Math.floor(t / EVERY), { trails, craft } = found
  let trailCount = 0, craftCount = 0
  // seen from below, a trail is drawn out towards the side the wind beneath it blows to
  const wind = Math.hypot(sky.stream[0], sky.stream[1]) || 1
  const leeEast = (sky.stream[0] * SHEAR[0] - sky.stream[1] * SHEAR[1]) / wind, leeNorth = (sky.stream[0] * SHEAR[1] + sky.stream[1] * SHEAR[0]) / wind
  for (let k = slot + 1; k >= slot - BACK; k--) {
    const f = flightOf(k, sky, aspect)
    const lasting = k % 2 === 0 || f.lasts[0] < 0.2 + sky.damp * 0.5
    const life = lasting ? EVERY * (k % 2 === 0 ? mix(3, 3.8, f.lasts[1]) : mix(1.4, 2.8, f.lasts[1])) * (0.85 + 0.3 * sky.damp) : mix(14, 42, f.lasts[2])
    const flown = t - f.enters                                    // seconds since the start of its way
    if (flown < -LEAD || flown > f.crossing + life + 40) continue
    const east = f.start[0] + f.heading[0] * f.speed * flown, north = f.start[1] + f.heading[1] * f.speed * flown
    // each part of the trail stays in the air it was left in, and that air moves: seen from the aircraft the trail
    // streams away along its own line, a little off the line of flight
    const awayEast = f.heading[0] * f.speed - sky.stream[0], awayNorth = f.heading[1] * f.speed - sky.stream[1], pace = Math.hypot(awayEast, awayNorth)
    const trail = (trails[trailCount] = spare.trails[trailCount] ??= { id: 0, head: [0, 0], axis: [0, 0], lee: [0, 0], pace: 0, age: 0, life: 0, spread: 0, mark: 0, lasting: false })
    trailCount++
    trail.id = k; trail.head[0] = east; trail.head[1] = north; trail.axis[0] = awayEast / pace; trail.axis[1] = awayNorth / pace
    trail.lee[0] = leeEast; trail.lee[1] = leeNorth
    trail.pace = pace; trail.age = flown + LEAD; trail.life = life; trail.spread = f.spread; trail.mark = f.mark; trail.lasting = lasting
    if (flown > -8 && flown < f.crossing + 8) {
      const one = (craft[craftCount] = spare.craft[craftCount] ??= { id: 0, at: [0, 0], heading: f.heading, speed: 0, beat: 0 })
      craftCount++
      // every aircraft blinks to its own count
      one.id = k; one.at[0] = east; one.at[1] = north; one.heading = f.heading; one.speed = f.speed; one.beat = f.mark * 37 % 1300 / 1300
    }
  }
  trails.length = trailCount; craft.length = craftCount
  return found
}
