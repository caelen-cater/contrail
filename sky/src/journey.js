// The flight of the landing page: from the edge of space, where the sun is not up yet, down through the clouds, over the
// coast and the town, to the window of the house at dusk. One number says how far one has come, and everything follows
// from it: the way, the sun, the hour. So it can hang on a scroll bar, stand still anywhere and go backwards.
import { placesOf } from './places.js'
import { add, along, clamp, fallAt, less, mix, smooth, towards, unit } from './math.js'

const DEGREES = 180 / Math.PI

/** Where what is: shares of the whole way at which a page may want to say something. */
export const STATIONS = { rim: 0, air: 0.16, beside: 0.34, deck: 0.5, coast: 0.64, town: 0.8, house: 0.93, window: 1 }

// Height over the ground in metres, how far away from the house over the ground, and where the sun stands, by the way that one has come.
const HIGH = [[0, 4e5], [0.05, 3.4e5], [0.16, 1.2e5], [0.26, 24000], [0.33, 11200], [0.40, 10400], [0.47, 6200], [0.52, 3300], [0.57, 1500], [0.66, 760], [0.78, 330], [0.88, 60], [0.95, 9], [1, 3.4]]
const FAR = [[0, 27000], [0.26, 27000], [0.40, 24500], [0.52, 14500], [0.66, 6400], [0.78, 2300], [0.88, 560], [0.95, 105], [1, 27]]
// It crosses the south while the camera is in the clouds: before and after that it shines from the side, and clouds and land have a light and a dark one.
const SUN = [[0, -23], [0.07, -19.5], [0.16, -9], [0.26, 4], [0.33, 13], [0.49, 21], [0.57, 25], [0.64, 21], [0.78, 7], [0.86, 0.5], [0.93, -3.4], [1, -4.6]]
const HOUR = [[0, 66], [0.16, 74], [0.33, 92], [0.49, 100], [0.57, 236], [0.64, 244], [0.78, 270], [1, 290]]
const PITCH = [[0, -17.2], [0.05, -17.6], [0.16, -15], [0.26, -9], [0.36, -9], [0.47, -21], [0.52, -19], [0.60, -9], [0.68, -7]]
const FOV = [[0, 50], [0.33, 50], [0.6, 52], [0.88, 44], [1, 38]]
const log = points => points.map(([u, v]) => [u, Math.log(v)])
const HIGH_LOG = log(HIGH), FAR_LOG = log(FAR)

/**
 * @param {number} u how far one has come, 0 to 1
 * @param {object} places `sky.places`
 * @returns the camera, the sun and the time of a moment
 */
export function journey(u, places, { time = 0 } = {}) {
  u = clamp(u)
  const home = (places ??= placesOf()).home, town = places.town.at, [hx, , hz] = home.at, high = Math.exp(along(u, HIGH_LOG)), far = Math.exp(along(u, FAR_LOG))
  // Round the house from the south to the side that its window looks to.
  const start = Math.atan2(-hx, hz) * DEGREES, end = Math.atan2(home.look[0], -home.look[2]) * DEGREES, turn = ((end - start + 540) % 360) - 180, round = towards(start + turn * smooth(0.5, 0.95, u), 0)
  const x = hx + round[0] * far, z = hz + round[2] * far, low = smooth(0.62, 0.86, u), at = [x, fallAt(x, z) + high, z]
  if (high > 5e4) at[1] = high                                    // up there the way goes straight down
  const ground = home.at[1] - fallAt(hx, hz); at[1] += ground * low
  // The camera looks where the sun will come, then along the coast, then more and more at the town and the window.
  const free = towards(along(u, [[0, 70], [0.16, 62], [0.33, 12], [0.5, 8], [0.62, 14]]), along(u, PITCH)), goal = add(mixed(add(town, [0, 20, 0]), add(home.at, [home.look[0] * 5, 1.7, home.look[2] * 5]), smooth(0.70, 0.90, u)), [0, 0, 0])
  const aim = unit(less(goal, at)), k = smooth(0.50, 0.74, u), forward = unit([0, 1, 2].map(i => mix(free[i], aim[i], k)))
  return { time: time + u * 40, camera: { position: at, forward, up: [0, 1, 0], fov: along(u, FOV) }, sun: { towards: towards(along(u, HOUR), along(u, SUN)) }, moon: { towards: towards(100, 28), lit: 0.85 } }
}
const mixed = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)]
