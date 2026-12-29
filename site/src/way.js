// The way the landing page flies: what the living sky draws at each place of the flight. The score is flight.json:
// for every station how far along the sky's own journey it lies (`u`: 0 at the edge of space before sunrise, 1 in
// front of the house at nightfall, 2 in its room), which way the camera is turned there, and how wide it looks.
// Nothing here knows about the page, so the tool that draws the stills takes the same moments from it.

/**
 * @typedef {{ id: string, u: number, drift: number, turn: { wide: [number, number], tall: [number, number] }, fov: { wide: number, tall: number }, exposure?: number }} Station
 * @typedef {{ from: number, to: number, mix: number, through(station: number): number, tall: boolean }} State
 * @typedef {{ u: number, turn: [number, number], fov: number, fovs?: [number, number, number] | null, exposure: number }} View
 */

const mix = (a, b, t) => a + (b - a) * t
const smooth = t => t * t * (3 - 2 * t)
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))

/** The display on the wall of the room, in metres of the house: left, foot, right, top, and how far the wall is behind the middle of the house. */
export const DISPLAY = [-0.98, 1.44, 0.98, 2.54, -1.775]
/** Where the right edge of the display is in a wide window, as a share of its width: the right edge of the page's column. */
const EDGE = 0.895

/**
 * Where the camera stands in the room, in metres of the house (to the side, up, and out from the middle of the house
 * towards the window), square before the wall. In a wide window the display takes the right half and leaves the wall
 * beside it to the box for the code. In a narrower one it stands in the middle, and the box under it: in an
 * upright one in the upper part of the window.
 * @param {number} aspect the window's width over its height
 * @param {number} fov degrees from the top of the window to its foot
 */
export function roomCamera(aspect, fov) {
  const beside = aspect >= 1.4, share = beside ? Math.min(0.48, 1.1 / aspect) : Math.min(0.86, Math.max(0.58, 1.05 - 0.34 * aspect))
  const wide = DISPLAY[2] - DISPLAY[0], across = wide / share, far = across / (2 * Math.tan(fov * Math.PI / 360) * aspect)
  // In an upright window the camera stands lower, so that the display hangs in the upper part and the box has the rest.
  const lower = beside ? 0 : Math.min(0.2, Math.max(0, (1 / aspect - 1.2) * 0.25)) * across / aspect
  return [beside ? -(EDGE - share / 2 - 0.5) * across : 0, (DISPLAY[1] + DISPLAY[3]) / 2 - lower, DISPLAY[4] + far]
}

/** Where the display is in a picture taken from there: left, top, width and height as shares of the picture. */
export function displayIn(aspect, fov) {
  const [x, y, z] = roomCamera(aspect, fov), far = z - DISPLAY[4], high = 2 * far * Math.tan(fov * Math.PI / 360), across = high * aspect
  return [0.5 + (DISPLAY[0] - x) / across, 0.5 - (DISPLAY[3] - y) / high, (DISPLAY[2] - DISPLAY[0]) / across, (DISPLAY[3] - DISPLAY[1]) / high]
}

/**
 * The view between two stations.
 * @param {Station[]} stations
 * @param {State} state
 * @returns {View}
 */
export function viewAt(stations, state) {
  const form = state.tall ? 'tall' : 'wide'
  const one = index => {
    const station = stations[index]
    return { u: station.u + station.drift * (state.through(index) - 0.5), turn: station.turn[form], fov: station.fov[form], exposure: station.exposure ?? 0 }
  }
  const a = one(state.from), b = one(state.to), t = state.mix
  // A camera that sets its own light and one that is told how bright to be do not mix: the told one holds until the other is there.
  const exposure = a.exposure && b.exposure ? Math.exp(mix(Math.log(a.exposure), Math.log(b.exposure), t)) : t < 0.5 ? a.exposure : b.exposure
  // An angle of 0 stands for the journey's own, which is only known where the moment is made: both ends go along.
  return { u: mix(a.u, b.u, t), turn: [mix(a.turn[0], b.turn[0], t), mix(a.turn[1], b.turn[1], t)], fov: a.fov === b.fov ? a.fov : 0, fovs: a.fov === b.fov ? null : [a.fov, b.fov, t], exposure }
}

/**
 * A place of the house in metres of the world, where the sky draws it. The land is laid round the earth: what stands
 * at a height is drawn a little further out from the middle of the world than the map says (11 cm at the house), and
 * a camera that is to stand square before a wall has to know.
 */
const ROUND = 6371000
export function inHouse(home, [x, y, z]) {
  const [q, , c] = home.look, px = home.at[0] + x * c + z * q, pz = home.at[2] - x * q + z * c
  const r = px * px + pz * pz, s = Math.sqrt(ROUND * ROUND - r), drop = -r / (ROUND + s), high = home.at[1] + y - drop
  return [px * (1 + high / ROUND), drop + high * s / ROUND, pz * (1 + high / ROUND)]
}

/** The weather on the way: a closed deck below until the camera is through it, then a fair evening. */
let deck = null, fair = null
function weatherAt(lib, u) {
  deck ??= lib.weather('deck', { seed: 11 })
  fair ??= lib.weather('fair', { seed: 28 })
  const share = clamp((u - 0.5) / 0.1)
  return share <= 0 ? deck : share >= 1 ? fair : lib.change(deck, fair, share)
}

/**
 * The aircraft of the flight. They are in the world and not before the camera: one crosses ahead above the clouds
 * while the four lines are told, and others pass high over the town in the evening. Moving down the page moves them on, and so
 * does time.
 */
const SPEED = 236, PACE = 1500
const CROSSINGS = [
  { at: 0.35, from: 0.24, to: 0.5, ahead: 10500, above: 1500, aside: -20, heading: 104, seed: 3, until: 260, bold: 0 },
]
let crossings = null, over = null
function flightsAt(lib, places, u, clock) {
  crossings ??= CROSSINGS.map(one => {
    const { position, forward } = lib.journey(one.at, places).camera, bearing = Math.atan2(forward[0], -forward[2]) * 180 / Math.PI
    const out = lib.towards(bearing + one.aside, 0)
    return { ...one, middle: [position[0] + out[0] * one.ahead, position[1] + one.above, position[2] + out[2] * one.ahead], forward: lib.towards(bearing + one.heading, 0) }
  })
  const flights = []
  for (const one of crossings) {
    if (u < one.from || u > one.to) continue
    const gone = SPEED * (clock + (u - one.at) * PACE)
    flights.push({ position: one.middle.map((v, i) => v + one.forward[i] * gone), forward: one.forward, speed: SPEED, seed: one.seed, until: one.until, ...(one.bold ? { bold: one.bold } : {}) })
  }
  // Below the clouds the sky has the traffic of an evening, over the town and not over the camera.
  if (u > 0.55 && u < 1.3) {
    const { position, forward } = (over ??= lib.journey(0.8, places).camera)
    flights.push(...lib.traffic(2400 + clock + u * PACE, { at: position, bearing: Math.atan2(forward[0], -forward[2]) * 180 / Math.PI, seed: 7, from: 'ground', wind: [8, 1.5], most: 2 }))
  }
  return flights
}

/**
 * The moment that the sky draws for a view.
 * @param {View} view
 * @param {{ journey: Function, towards: Function, weather: Function, change: Function, traffic: Function }} lib the sky's own functions
 * @param {object | null} places `sky.places`
 * @param {{ clock?: number, aspect?: number }} [how] `clock`: seconds that have passed while the page was looked at; `aspect`: the picture's width over its height
 */
export function momentOf(view, lib, places, { clock = 0, aspect = 16 / 9 } = {}) {
  const u = clamp(view.u, 0, 2), on = lib.journey(Math.min(u, 1), places, { time: 100 + clock })
  let { position, forward, fov } = on.camera
  const angle = view.fovs ? mix(view.fovs[0] || fov, view.fovs[1] || fov, view.fovs[2]) : view.fov || fov
  if (u > 1 && places) {
    // From in front of the house through its window to the place in the room, in one straight line.
    const t = smooth(u - 1), home = places.home, to = inHouse(home, roomCamera(aspect, view.fovs ? view.fovs[1] || fov : view.fov || fov)), into = [-home.look[0], 0, -home.look[2]]
    position = position.map((v, i) => mix(v, to[i], t))
    const k = smooth(clamp((u - 1) / 0.6))
    forward = forward.map((v, i) => mix(v, into[i], k))
  }
  const far = Math.hypot(forward[0], forward[2]) || 1
  const bearing = Math.atan2(forward[0], -forward[2]) * 180 / Math.PI + view.turn[0], height = Math.atan2(forward[1], far) * 180 / Math.PI + view.turn[1]
  const moment = {
    time: on.time, sun: on.sun, moon: on.moon,
    camera: { position, forward: lib.towards(bearing, height), up: [0, 1, 0], fov: angle },
    weather: weatherAt(lib, u),
    flights: flightsAt(lib, places, u, clock),
  }
  if (view.exposure) moment.exposure = view.exposure
  return moment
}

/** The corners of the display in the room, in metres of the world: top left, top right, bottom right, bottom left. */
export function displayCorners(places) {
  const [left, foot, right, top, back] = DISPLAY
  return [[left, top], [right, top], [right, foot], [left, foot]].map(([x, y]) => inHouse(places.home, [x, y, back]))
}
