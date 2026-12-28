// What the sky of the receiver for Linux works out for some moments, for the tests to hold the Swift one against.
//
//   node apps/apple/scripts/sky-fixtures.mjs
import { writeFileSync } from 'node:fs'

const scene = new URL('../../receiver-linux/ui/screens/sky/scene/', import.meta.url)
const { skyOf, placeOfZone } = await import(new URL('almanac.js', scene))
const { coloursOf } = await import(new URL('palette.js', scene))
const { trafficAt } = await import(new URL('traffic.js', scene))
const { ribbons } = await import(new URL('ribbons.js', scene))
const { NOISE, shapes, strengthFor } = await import(new URL('noise.js', scene))

process.env.TZ = 'UTC'
const EPOCH = Date.UTC(2026, 0, 1) / 1000
const places = [{ lat: 41.88, lon: -87.63 }, { lat: 52.37, lon: 4.9 }, { lat: -33.87, lon: 151.21 }, { lat: 69.65, lon: 18.96 }, { lat: 1.35, lon: 103.82 }]
const reports = [
  null, { code: 0, cloud: 4, wind: { speed: 9, from: 200 } }, { code: 2, cloud: 48, wind: { speed: 21, from: 310 } }, { code: 3, cloud: 97, wind: { speed: 15, from: 90 } },
  { code: 51, cloud: 90, wind: { speed: 5, from: 20 } }, { code: 65, cloud: 100, wind: { speed: 40, from: 250 } }, { code: 75, cloud: 100, wind: { speed: 12, from: 0 } },
  { code: 45, cloud: 100, wind: { speed: 2, from: 120 } }, { code: 95, cloud: 100, wind: { speed: 55, from: 230 } },
]
const round = v => (typeof v === 'number' ? Number(v.toPrecision(10)) : v)
const list = v => Array.from(v, round)

const moments = []
const take = (world, t) => {
  const sky = skyOf(world), c = coloursOf(sky), dir = t ?? (world.now.getTime() / 1000 - EPOCH)
  sky.at = dir
  const flights = trafficAt(dir, sky, 16 / 9), shine = 0.7
  const drawn = ribbons(flights, { W: 1920, H: 1080, turn: sky.camera.turn }, { lit: c.highLit, sun: c.sun.map(v => v * shine), sunDir: sky.sun.dir, seen: 1, dark: c.sky[3].map(v => v * 0.6), t: dir, moving: true })
  // the web's dots carry one number that nothing reads
  const dots = []
  for (let i = 0; i < drawn.quads.length; i += 9) dots.push(...drawn.quads.slice(i, i + 4), ...drawn.quads.slice(i + 5, i + 9))
  const sum = numbers => numbers.reduce((all, v) => all + v, 0)
  moments.push({
    now: world.now.getTime() / 1000, hour: world.hour ?? undefined, place: world.place, weather: world.weather ? { code: world.weather.code, cloud: world.weather.cloud, speed: world.weather.wind.speed, from: world.weather.wind.from } : undefined,
    sky: {
      sun: [sky.sun.height, sky.sun.bearing, ...sky.sun.dir].map(round), rising: sky.sun.rising, moon: [sky.moon.height, sky.moon.bearing, ...sky.moon.dir, sky.moon.phase, sky.moon.lit].map(round),
      camera: round(sky.camera.bearing), later: round(sky.bearingIn(600)), stars: list(sky.stars), spot: sky.spot,
      amounts: [sky.cover, sky.closed, sky.high, sky.rain, sky.snow, sky.fog, sky.storm, ...sky.wind, ...sky.stream, sky.damp].map(round),
    },
    colours: [...c.sky.flat(), ...c.ground, ...c.glow, c.glowAmount, c.glowHeight, ...c.lowLit, ...c.lowShade, ...c.highLit, ...c.highShade, ...c.sun, c.stars, c.moonlight, c.daylight, c.dark, c.closed, ...c.ground3, c.light].map(round),
    flights: { ids: flights.trails.map(trail => trail.id), heads: flights.trails.flatMap(trail => [...trail.head, trail.age, trail.life]).map(round), craft: flights.craft.length },
    ribbons: { runs: drawn.runs.map(run => [run.first, run.count, round(run.mark)]), corners: drawn.corners.length, some: list(drawn.corners.filter((_, i) => i % 97 === 0)), sum: round(sum([...drawn.corners])), dots: dots.length, dotSum: round(sum(dots)) },
  })
}
for (let i = 0; i < 40; i++) take({ now: new Date(Date.UTC(2026, (i * 5) % 12, 1 + (i * 7) % 28, (i * 7) % 24, (i * 13) % 60, 11)), place: places[i % places.length], weather: reports[i % reports.length] })
for (const hour of [0, 3.5, 5.6, 6.4, 8, 12.5, 16, 18.5, 19.2, 20, 22]) take({ now: new Date(Date.UTC(2026, 11, 28, 9)), hour, place: places[0], weather: reports[Math.floor(hour) % 4] })

const hash = bytes => bytes.reduce((sum, byte) => Math.imul(sum ^ byte, 16777619), 2166136261 | 0) >>> 0
const picture = shapes()
const zones = ['Europe/Amsterdam', 'America/Argentina/Buenos_Aires', 'America/Boise', 'Asia/Tokyo', 'Pacific/Fiji', 'UTC'].map(zone => {
  process.env.TZ = zone
  const { lat, lon } = placeOfZone(new Date(Date.UTC(2026, 5, 1)), zone)
  return { zone, lat, lon }
})
writeFileSync(new URL('../ContrailKit/Tests/ContrailSkyTests/Fixtures/sky.json', import.meta.url), JSON.stringify({
  noise: hash(NOISE), shapes: hash(picture), levels: [0.02, 0.05, 0.1, 0.2, 0.3, 0.44].map(share => [share, strengthFor(share)]), zones, moments,
}))
console.log(`${moments.length} moments`)
