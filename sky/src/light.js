// What a moment means for the light: how high sun and moon stand, which of them throws the shadows, how far a camera opens.
import { EARTH, heightOf, dot, mix, smooth, unit, upOf } from './math.js'
import { complete, coverOf } from './weather/weather.js'

/** Sunlight outside the air, on a film that is balanced for noon. All light in this sky is measured against it. */
export const SUN = [18.6, 20, 21.8]
/** The full moon is 400,000 times fainter. Eyes that are used to the dark make up for some of that, and so does this. */
const MOON = 1 / 9000
const DEGREES = 180 / Math.PI

/** How a camera opens for the light that a sun at this height over the horizon leaves, in degrees. */
const OPEN = [[-90, 190], [-18, 190], [-12, 140], [-8, 78], [-4.2, 27], [-2, 7.4], [0, 1.8], [3, 0.65], [8, 0.38], [14, 0.29], [30, 0.25], [90, 0.24]]
export function exposureFor(height) {
  let i = 1; while (OPEN[i][0] < height && i < OPEN.length - 1) i++
  const [a, b] = [OPEN[i - 1], OPEN[i]], t = Math.min(1, Math.max(0, (height - a[0]) / (b[0] - a[0])))
  return Math.exp(mix(Math.log(a[1]), Math.log(b[1]), t))
}

export function lightOf({ camera, sun, moon, exposure, weather }) {
  const up = upOf(camera.position), high = Math.max(heightOf(camera.position), 0), dip = Math.acos(EARTH / (EARTH + high)) * DEGREES
  const over = v => Math.asin(Math.min(1, Math.max(-1, dot(unit(v), up)))) * DEGREES, sunHigh = over(sun.towards), moonHigh = moon ? over(moon.towards) : -90
  const lit = moon ? (moon.lit ?? 1) ** 1.6 : 0, night = smooth(0, -9, sunHigh), moonLight = SUN.map(v => v * MOON * lit * mix(0.12, 1, smooth(-7, -14, sunHigh))) // while there is still more twilight than moonlight, clouds stand dark before it
  const sunNow = { towards: unit(sun.towards), light: SUN }, moonNow = { towards: unit(moon?.towards ?? [0, -1, 0]), light: night > 0 && moonHigh > -8 ? moonLight : [0, 0, 0] }
  // The clouds and everything that throws a shadow follow one of the two. They change places when neither shines on a cloud.
  const key = sunHigh > -5.5 || lit < 0.02 || moonHigh < 0 ? sunNow : moonNow
  // From outside, the rim of the earth is what the film is opened for.
  const dark = mix(2.4, 1, Math.min(1, lit * smooth(-2, 25, moonHigh))), found = exposureFor(sunHigh + dip * mix(0.85, 0.66, smooth(2e4, 1e5, high))) * mix(1, dark, smooth(-6, -14, sunHigh)) * mix(1, 0.4, smooth(5e4, 3e5, high))
  // Under a closed cover it is dark, the more the lower the sun stands. Whoever takes pictures then opens the lens, though not by as much.
  const { closed, leaks, low } = coverOf(complete(weather)), lift = high < low ? 1 + closed * (1 - 1.2 * leaks) * (0.25 + 0.85 * smooth(28, 2, sunHigh)) * (1 - 0.95 * night) : 1
  const golden = smooth(-11, -2, sunHigh) * smooth(17, 5, sunHigh) // the hour that film loves
  return { sun: sunNow, moon: moonNow, key, night, golden, sunHigh, exposure: exposure ?? found * lift }
}
