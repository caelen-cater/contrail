// The one camera of the scene: it stands on the ground and looks up, and it can turn on its heel (almanac.js says
// which way it looks at any moment). The horizon lies just above the bottom edge of the picture. The shaders and
// everything that places a thing in the sky use these same numbers.
//
// Two sets of directions are in use. The camera's own: across to the right, up, and away from the viewer. And the
// world's: east, up, north. Clouds and trails live on flat layers overhead, each one unit up in its own measure, and
// a place on such a layer is written [east, north] in the world's directions, so that it stays where it is while the
// camera turns.

export const TILT = 25.8 * Math.PI / 180                // how far up the camera looks
export const HALF = Math.tan(28 * Math.PI / 180)        // half the height of the picture, one unit in front of the lens
const S = Math.sin(TILT), C = Math.cos(TILT)
export const CAMERA = [S, C]
/** How far up from the foot of the picture the horizon lies, as a share of its height. */
export const HORIZON = 0.5 - S / C / (2 * HALF)

/** The direction a point of the picture looks in, in the camera's own directions. x and y run from 0 to 1, from the top left. */
export function ray(x, y, aspect) {
  const across = (2 * x - 1) * HALF * aspect, up = (1 - 2 * y) * HALF
  const d = [across, S + up * C, C - up * S], length = Math.hypot(d[0], d[1], d[2])
  return [d[0] / length, d[1] / length, d[2] / length]
}

/** Where one of the camera's own directions lands in the picture, 0 to 1 from the top left, or null when it is behind the camera. */
export function spot([x, y, z], aspect) {
  const depth = y * S + z * C
  if (depth < 1e-4) return null
  return [0.5 + x / depth / (2 * HALF * aspect), 0.5 - (y * C - z * S) / depth / (2 * HALF)]
}

/** A direction from a bearing (0 is straight ahead, positive to the right) and a height above the horizon, in radians. */
export const towards = (bearing, height) => [Math.cos(height) * Math.sin(bearing), Math.sin(height), Math.cos(height) * Math.cos(bearing)]

/** Where a point of the picture meets a layer overhead, in the camera's own directions: across, and away. */
export function onLayer(x, y, aspect) {
  const d = ray(x, y, aspect)
  return [d[0] / d[1], d[2] / d[1]]
}

// `turn` is [cosine, sine] of the bearing the camera looks along, counted from north through east
/** A place on a layer in the world's directions, from the camera's own. */
export const toWorld = ([x, z], [c, s]) => [x * c + z * s, z * c - x * s]
/** And back. */
export const toCamera = ([e, n], [c, s]) => [e * c - n * s, e * s + n * c]

/** Where a place on a layer (the camera's own directions) lands in the picture, 0 to 1 from the top left, or null behind the camera. */
export function layerSpot([x, z], aspect) {
  const depth = S + z * C
  if (depth < 1e-4) return null
  return [0.5 + x / depth / (2 * HALF * aspect), 0.5 - (C - z * S) / depth / (2 * HALF)]
}
