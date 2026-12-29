// The places of the world that a camera may want to go to, in metres of the picture.
import { fallAt } from './math.js'

/** Where they lie on the map of the world that grows out of the number 7: known before that world is there. */
const SEVEN = {
  home: { x: 4825.02, z: -26018.21, y: 25.163, look: [-0.785879, 0.61838] }, hill: { x: 7315.97, z: -27392.72, y: 88.998 }, town: { x: 4178.553, z: -26306.901, y: 11 },
  window: [4821.09, 26.933, -26015.115],
}
const stand = (x, z, high) => [x, fallAt(x, z) + high, z]

/** `at` is the place, `bearing` the way that a camera there looks, in degrees from north through east. */
export function placesOf({ home, hill, town, window } = SEVEN) {
  return {
    /** The display's own view: over town, bay and sea. */
    hill: { at: stand(hill.x, hill.z, hill.y + 40), bearing: Math.atan2(town.x - hill.x, hill.z - town.z) * 180 / Math.PI + 6 },
    /** High over the coast, with the sea to the left. */
    above: { at: [-1500, 10600, 0], bearing: 8 },
    home: { at: stand(home.x, home.z, home.y), look: [home.look[0], 0, home.look[1]], window: stand(window[0], window[2], window[1]) },
    town: { at: stand(town.x, town.z, Math.max(town.y, 0)) }, bay: { at: stand(town.x - 1700, town.z + 350, 0) },
  }
}
