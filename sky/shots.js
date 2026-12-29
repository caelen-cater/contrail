// The views that the sky is judged by. Each turns a second into a moment. Bearings: 0 is north (-z), 90 east (+x).
import { journey } from './src/journey.js'
import { add, along, EARTH, fallAt, less, mix, smooth, times, towards, unit, upOf } from './src/math.js'
import { almanac } from './src/weather/almanac.js'
import { change, weather, WEATHERS } from './src/weather/weather.js'

const FAIR = { scene: 'fair', seed: 28, wind: [8, 1.5], ice: 0.35 }, DECK = { scene: 'deck', seed: 11, wind: [8, 1.5], ice: 0.2 }
const MOON = { towards: towards(76, 31), lit: 0.9 }
const HIGH = 10600, SPEED = 236

/** How fast the camera moves, from where it is a sixtieth of a second later. */
const moving = shot => (t, sky) => { const a = shot(t, sky), b = shot(t + 1 / 60, sky); a.camera.moves = times(less(b.camera.position, a.camera.position), 60); return a }

const hill = (bearing, height, weather, more = {}) => (t, sky) => {
  const { hill } = sky.places
  return { time: 700 + t, camera: { position: hill.at, forward: towards(hill.bearing, 25.8), fov: 56 }, sun: { towards: towards(bearing, height) }, moon: MOON, weather, flights: [crossing(700 + t, hill.at, hill.bearing)], ...more }
}
/** An aircraft that crosses the view of the hill, high up, with the trail behind it. */
const crossing = (time, from, bearing) => {
  const ahead = towards(bearing + 72, 0), middle = add(add(from, towards(bearing - 6, 0), 13500), [0, 1, 0], HIGH - from[1])
  return { position: add(middle, ahead, SPEED * (time - 702)), forward: ahead, speed: SPEED, seed: 5, until: 200, bold: 1.2 }
}

const flight = (t, more = {}) => ({ position: [-1500, HIGH, -9000 - SPEED * t], forward: [0, 0, -1], speed: SPEED, seed: 3, ...more })

/** The real sky over a place: ?shot=heaven&date=2026-08-12T22:00Z&lat=52&lon=0&look=180,30&fov=70 */
const heaven = t => {
  const ask = new URLSearchParams(location.search), list = (name, or) => (ask.get(name) ?? or).split(',').map(Number), sky = almanac(Date.parse(ask.get('date') ?? '2026-08-12T22:00Z') + t * 1000, +(ask.get('lat') ?? 48), +(ask.get('lon') ?? 0))
  return { time: +(ask.get('time') ?? 40) + t, camera: { position: [0, +(ask.get('high') ?? 60), 0], forward: towards(...list('look', '180,25')), fov: +(ask.get('fov') ?? 60) }, ...sky, weather: { scene: ask.get('weather') ?? 'scraps', seed: 5 }, exposure: ask.has('exposure') ? +ask.get('exposure') : undefined }
}

/**
 * Every kind of weather, from the hill: ?shot=w-storm&hour=noon|evening|dusk|night. `&to=rain` turns one into another
 * within four seconds, `&look=bearing,height&fov=` looks elsewhere, `&report={"code":61,…}` takes the numbers of a service.
 */
const HOURS = { noon: [168, 48], morning: [96, 24], evening: [250, 5], low: [262, 1.5], dusk: [262, -5], night: [300, -24] }
const under = name => (t, sky) => {
  const ask = new URLSearchParams(location.search), { hill } = sky.places ?? { hill: { at: [7316, 66, -27393], bearing: -103 } }, sun = ask.has('sun') ? ask.get('sun').split(',').map(Number) : HOURS[ask.get('hour') ?? 'noon'], look = ask.has('look') ? ask.get('look').split(',').map(Number) : [hill.bearing + 6, 13]
  const options = { seed: +(ask.get('seed') ?? 28), living: ask.has('living') }, one = weather(ask.has('report') ? JSON.parse(ask.get('report')) : ask.get('kind') ?? name, options)
  return {
    time: +(ask.get('time') ?? 700) + t, camera: { position: hill.at, up: upOf(hill.at), forward: towards(...look), fov: +(ask.get('fov') ?? 56) }, sun: { towards: towards(...sun) }, moon: MOON,
    weather: ask.has('to') ? change(one, weather(ask.get('to'), options), smooth(0.3, 3.7, t)) : one,
  }
}

// Above, a deck of cloud; while one comes out of it, it opens for the sun of the evening.
const opening = u => change(weather('deck', { seed: 11 }), weather('fair', { seed: 28 }), Math.min(1, Math.max(0, (u - 0.5) / 0.1)))
let closest = null
export const SHOTS = {
  ...Object.fromEntries(WEATHERS.map(name => ['w-' + name, under(name)])),
  /** All of them after each other, a second for each: for a sheet. */
  'w-all': (t, sky) => under(WEATHERS[Math.floor(t) % WEATHERS.length])(t, sky),
  heaven,
  /** From the edge of space, before the sun is there. */
  rim: t => ({ time: t, camera: { position: [0, 4e5, 0], forward: towards(70, -17.5 + 0.15 * t), fov: 50 }, sun: { towards: towards(66, -23) }, moon: MOON, weather: DECK }),
  fall: t => {
    const high = Math.exp(along(t, [[0, Math.log(4e5)], [1.5, Math.log(2.6e5)], [4.5, Math.log(2.4e4)], [6, Math.log(11000)]])), e = t / 6
    return { time: 4 + t, camera: { position: [0, high, 12000 * (1 - e)], forward: towards(mix(70, 10, smooth(0, 1, e)), along(t, [[0, -17.3], [2, -26], [4, -22], [6, -14]])), fov: 50 }, sun: { towards: towards(66, mix(-22.9, 14, smooth(0, 1, e))) }, moon: MOON, weather: DECK }
  },
  beside: moving(t => {
    const it = flight(t), a = 70 + t * 5, eye = add(add(it.position, times(towards(180 - a, 0), 88)), [0, 8 + t * 0.6, 4])
    return { time: 40 + t, camera: { position: eye, forward: less(add(it.position, [0, -9, 30 - 2 * t]), eye), fov: 48 }, sun: { towards: towards(24, 27) }, weather: DECK, flights: [it] }
  }),
  along: moving(t => {
    const it = flight(t), back = it.position[2] + SPEED * 120 + SPEED * t
    return { time: 40 + t, camera: { position: [-1100, HIGH - 70, back - 150 * t], forward: [-460, -70, -330], fov: 50 }, sun: { towards: towards(342, 26) }, weather: DECK, flights: [it] }
  }),
  /** Down through the deck to the coast. */
  through: moving((t, sky) => {
    const { town } = sky.places, x = along(t, [[0, -9000], [6, town.at[0] - 5200]]), z = along(t, [[0, -9000], [6, town.at[2] + 5200]]), y = along(t, [[0, 9000], [1.7, 6000], [3, 3900], [4.4, 1850], [6, 900]])
    return { time: 60 + t, camera: { position: [x, y + fallAt(x, z), z], forward: towards(along(t, [[0, 30], [6, 48]]), along(t, [[0, -20], [2, -34], [4.2, -24], [6, -9]])), fov: 55 }, sun: { towards: towards(300, 26) }, weather: DECK }
  }),
  bay: moving((t, sky) => {
    const { town } = sky.places, eye = add(town.at, [-1380 + 78 * t, 300 - town.at[1] + fallAt(...[town.at[0], town.at[2]]), 980 - 42 * t]), to = add(town.at, [250, 10, -150])
    return { time: 148 + t, camera: { position: eye, forward: less(to, eye), fov: 45 }, sun: { towards: towards(262, 22) }, weather: FAIR }
  }),
  dusk: moving((t, sky) => {
    const { town } = sky.places, eye = add(town.at, [-2150 + 60 * t, 900 - 14 * t, 940 - 20 * t]), to = add(town.at, [900, 200, -250])
    return { time: 500 + t, camera: { position: eye, forward: less(to, eye), fov: 46 }, sun: { towards: towards(300, -3.6 - 0.35 * t) }, moon: MOON, weather: FAIR }
  }),
  /** The last approach to the house. */
  window: moving((t, sky) => {
    const { home } = sky.places, [lx, , lz] = home.look, u = Math.max(t, 0) / 4, e = u * u * (3 - 2 * u) * 0.5 + u * 0.5, far = mix(120, 25, e ** 0.8), side = mix(26, 3.5, e), up = mix(24, 3.6, e)
    const eye = add(home.at, [lx * (far + 5) + lz * side, up, lz * (far + 5) - lx * side]), to = add(home.at, [lx * 5, mix(3.2, 2.5, e), lz * 5])
    return { time: 400 + t, camera: { position: eye, forward: less(to, eye), fov: 42 }, sun: { towards: towards(288, -4.4) }, moon: MOON, weather: FAIR }
  }),
  'hill-noon': hill(178, 52, FAIR),
  'hill-evening': hill(244, 4, FAIR),
  'hill-night': hill(330, -24, FAIR),
  /** The landing page's flight, all of it in 20 seconds. */
  journey: moving((t, sky) => ({ ...journey(t / 20, sky.places, { time: 100 + t }), weather: opening(t / 20), flights: [] })),
  /** Along the flank of a large cloud, a stone's throw away from it. */
  close: moving((t, sky) => {
    const moment = { time: 300, weather: { scene: 'heaped', seed: +(new URLSearchParams(location.search).get('seed') ?? 3), wind: [0, 0], ice: 0.3 } }, high = 2600
    if (closest === null) for (let r = 0; closest === null && r < 24000; r += 25) for (let k = 0; k < 8; k++) { const [x, , z] = towards(k * 45, 0).map(v => v * r); if (sky.depth(moment, [x, high, z]) > -150) { closest = [x, z, k * 45]; break } }
    const [x, z, way] = closest ?? [0, 0, 0], side = towards(way + 90, 0), at = add([x, high + fallAt(x, z), z], side, -220 + 26 * t)
    return { ...moment, time: 300 + t, camera: { position: at, forward: towards(way + 62, 7), fov: 55 }, sun: { towards: towards(way + 150, 34) }, flights: [] }
  }),
  /**
   * A trail of any age, seen from the hill: ?shot=trail&age=600&away=14000&way=80&look=-97,34&fov=40&sun=178,52. `age`: seconds since the
   * aircraft was where the camera looks, `away`: how far off that is over the ground, `way`: where it flew to, in degrees from the look.
   */
  trail: (t, sky) => {
    const ask = new URLSearchParams(location.search), list = (name, or) => (ask.get(name) ?? or).split(',').map(Number), { hill } = sky.places, [bearing] = list('look', '-97'), age = +(ask.get('age') ?? 600), away = +(ask.get('away') ?? 14000), high = +(ask.get('high') ?? 10650)
    const flat = towards(bearing + +(ask.get('way') ?? 80), 0), gone = SPEED * (age + t), ahead = unit([flat[0], -gone / EARTH, flat[2]]), [x, , z] = add(hill.at, towards(bearing, 0), away), look = ask.has('look') && list('look', '').length > 1 ? list('look', '') : [bearing, Math.atan2(high, away) * 57.3]
    return {
      time: 700 + t, camera: { position: hill.at, up: upOf(hill.at), forward: towards(...look), fov: +(ask.get('fov') ?? 40) }, sun: { towards: towards(...list('sun', '178,52')) }, moon: MOON, weather: { scene: ask.get('weather') ?? 'clear', seed: 5, wind: [8, 1.5], ...(ask.has('ice') ? { ice: +ask.get('ice') } : { ice: 0 }) },
      flights: [{ position: add([x, fallAt(x, z) + high, z], [flat[0], -gone / (2 * EARTH), flat[2]], gone), forward: ahead, speed: SPEED, seed: +(ask.get('seed') ?? 5), until: age + 420, from: Math.max(0.13, age - 420), life: +(ask.get('life') ?? 1500), bold: +(ask.get('bold') ?? 1.25), unseen: age > 420 }],
    }
  },
  /** Beside an aircraft or behind it, over the clouds: ?shot=flight&from=right,above,behind&to=right,above,behind (metres from the aircraft)&sun=24,27 */
  flight: moving((t, sky) => {
    const ask = new URLSearchParams(location.search), list = (name, or) => (ask.get(name) ?? or).split(',').map(Number), it = flight(t), [x, y, z] = list('from', '45,12,160'), [u, v, w] = list('to', '0,-3,0'), eye = add(it.position, [x, y, z])
    return { time: 40 + t, camera: { position: eye, forward: less(add(it.position, [u, v, w]), eye), fov: +(ask.get('fov') ?? 48) }, sun: { towards: towards(...list('sun', '24,27')) }, moon: MOON, weather: { ...DECK, ...(ask.has('weather') ? { scene: ask.get('weather') } : {}) }, flights: [it] }
  }),
  /** For looking around: ?shot=free&at=x,height,z (metres from the town, height over the ground)&look=bearing,height&fov=50&sun=bearing,height&weather=fair */
  free: (t, sky) => {
    const ask = new URLSearchParams(location.search), list = (name, or) => (ask.get(name) ?? or).split(',').map(Number), [x, y, z] = list('at', '0,60,0'), { town } = sky.places ?? { town: { at: [0, 0, 0] } }, px = town.at[0] + x, pz = town.at[2] + z
    const ground = sky.world?.land ? sky.world.stand(px, pz, y) : [px, fallAt(px, pz) + y, pz], sun = list('sun', '250,24')
    return { time: +(ask.get('time') ?? 40) + t, camera: { position: ground, forward: towards(...list('look', '0,-10')), fov: +(ask.get('fov') ?? 50) }, sun: { towards: towards(...sun) }, moon: MOON, weather: { wind: FAIR.wind, scene: ask.get('weather') ?? 'fair', seed: +(ask.get('seed') ?? 28), haze: +(ask.get('haze') ?? 1), ...(ask.has('ice') ? { ice: +ask.get('ice') } : {}), ...JSON.parse(ask.get('more') ?? '{}') }, exposure: ask.has('exposure') ? +ask.get('exposure') : undefined }
  },
}
