// What the display is told, put into the words of the sky: which moment it is, where, under which weather, seen from where.
import { bearingAt, gapOf, modelMoment, placeOfZone, sunAt } from './bearing.js'

const RAD = Math.PI / 180
const HALF_HOUR = 1_800_000
export const VIEWS = ['ground', 'above']

/** How each view is taken: the height of the picture in degrees. */
const FOV = { ground: 58, above: 50 }
/** Under a closed sky there is little to see overhead. The camera looks lower then, by these shares of the height: at the land, and at what falls between it and the clouds. */
const LOWER = { overcast: 0.14, rain: 0.2, snow: 0.2, fog: 0.16 }

/** The sky's name for a WMO weather code. */
export function kindOf(report) {
  const code = report?.code
  if (!Number.isFinite(code)) return 'fair'
  if (code >= 95) return 'thunder'
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow'
  if (code >= 51) return 'rain'
  if (code === 45 || code === 48) return 'fog'
  const cloud = Number.isFinite(report.cloud) ? report.cloud : [3, 20, 50, 100][code] ?? 30
  return cloud > 84 ? 'overcast' : cloud < 12 ? 'clear' : 'fair'
}

/** What the pictures and the sky alike have to know of the world, worked out from what the screen is given. */
export function whenAndWhere(world, aspect, gap = null) {
  const model = Number.isFinite(world.hour), now = world.now ?? new Date()
  const given = world.place && Number.isFinite(world.place.lat) && Number.isFinite(world.place.lon) ? { lat: world.place.lat, lon: world.place.lon } : null
  const { place, at } = model ? modelMoment(world.hour, given?.lat < 0) : { place: given ?? placeOfZone(now), at: now.getTime() }
  const view = VIEWS.includes(world.view) ? world.view : world.view === 'turns' ? VIEWS[Math.floor(now.getTime() / HALF_HOUR) % 2] : 'ground'
  const { fov, horizon } = lensOf(view, aspect), weather = kindOf(world.weather)
  // The low sun stands in the gap that the face leaves, and the camera looks as far beside it as that takes
  const aside = Math.atan((0.5 - (gap ?? gapOf(aspect))) * 2 * Math.tan(fov * RAD / 2) * aspect) / RAD
  return { at, place, view, fov, horizon: horizon + (view === 'ground' ? (LOWER[weather] ?? 0) * Math.min(1, aspect) : 0), aside, sun: sunAt(at, place), weather }
}

/**
 * How a view is taken: `fov`, the height of the picture in degrees, and `horizon`, how far up from its foot the horizon
 * lies, as a share. From the ground the lowest words of the face stand on it: its edge is seven hundredths of the
 * display's shorter side. An upright display sees more of the height, or the sky on it would be a slit.
 */
export function lensOf(view, aspect) {
  const fov = aspect < 1 ? Math.min(82, FOV[view] * (1 + (1 / aspect - 1) * 0.45)) : FOV[view]
  return { fov, horizon: view === 'ground' ? 0.07 * Math.min(1, aspect) + 0.003 : 0.56 }
}

/** How far up the camera looks, in degrees, for the horizon to lie at its share of the height. */
export const pitchFor = (fov, horizon) => Math.atan((1 - 2 * horizon) * Math.tan(fov * RAD / 2)) / RAD

/** Turns a direction about the vertical, by degrees. */
export function turn([x, y, z], by) {
  const c = Math.cos(by * RAD), s = Math.sin(by * RAD)
  return [x * c - z * s, y, x * s + z * c]
}
/** The heavens of the almanac, all turned by one angle. */
export function turned({ sun, moon, stars, planets }, by) {
  const way = v => turn(v, by)
  return {
    sun: { ...sun, towards: way(sun.towards) }, moon: { ...moon, towards: way(moon.towards), ...(moon.north && { north: way(moon.north) }) },
    ...(stars && { stars: Float32Array.from([0, 3, 6].flatMap(i => way(stars.slice(i, i + 3)))) }), ...(planets && { planets: planets.map(planet => ({ ...planet, towards: way(planet.towards) })) }),
  }
}

/** A level direction of this length. */
export const outOf = (bearing, long) => [Math.sin(bearing * RAD) * long, 0, -Math.cos(bearing * RAD) * long]
const ABOVE = 6200
/** Where each view is taken from, and which way it looks. */
export function standAt(view, { hill, above }) {
  // A little to the left of the town, so that the bay opens in the middle, between two headlands, where the low sun stands
  if (view === 'ground') return { at: hill.at, bearing: hill.bearing - 12 }
  // Lower than aircraft fly: the towers stand close by, and the thin clouds and the trails lie overhead
  return { at: [above.at[0], ABOVE, above.at[2]], bearing: above.bearing }
}
export { bearingAt }
