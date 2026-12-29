// Asks the home screen of the receiver for Linux which finished pictures it would show, and by which share, and keeps its
// answers for the tests of :sky, so that a television shows the same sky as every other display.
//
//   node apps/android/tools/sky.mjs           writes them into the tests' resources
//   node apps/android/tools/sky.mjs --check   fails when the ones there are not the same
import { readFileSync, writeFileSync } from 'node:fs'

const screen = new URL('../../receiver-linux/ui/screens/sky/', import.meta.url)
const to = new URL('../sky/src/test/resources/sky.json', import.meta.url)
const { kindOf, whenAndWhere } = await import(new URL('scene/outlook.js', screen))
const { placeOfZone, sunAt } = await import(new URL('scene/bearing.js', screen))
const { mixtureOf } = await import(new URL('scene/pictures.js', screen))
const { readLook } = await import(new URL('scene/look.js', screen))
const stills = (await import(new URL('stills/list.js', screen))).default.filter(still => still.shape !== 'tall') // which shape a display has says nothing of the hours

const round = v => Math.round(v * 1e6) / 1e6
const PLACES = [[41.88, -87.63], [60.17, 24.94], [-33.87, 151.21], [1.35, 103.8], [78.2, 15.6]]
const start = Date.UTC(2026, 11, 25)

const suns = PLACES.flatMap(([lat, lon]) => Array.from({ length: 40 }, (_, i) => {
  const at = start + i * 31 * 3_600_000 * 7, { height, past } = sunAt(at, { lat, lon })
  return [at, lat, lon, round(height), round(past)]
}))
const zones = ['America/Chicago', 'America/Boise', 'America/Argentina/Buenos_Aires', 'Europe/Berlin', 'Australia/Sydney', 'Pacific/Auckland', 'UTC'].map(zone => {
  process.env.TZ = zone
  const { lat, lon } = placeOfZone(new Date(start), zone)
  return [zone, lat, lon]
})
const kinds = Array.from({ length: 100 }, (_, code) => [0, 11, 12, 50, 84, 85, 100].map(cloud => [code, cloud, kindOf({ code, cloud })])).flat()
const moments = [], mixtures = []
for (const view of ['ground', 'above', 'turns']) for (let hour = 0; hour < 24; hour += 0.7) for (const weather of [{ code: 2, cloud: 40 }, { code: 63, cloud: 100 }]) {
  const world = { hour: round(hour), view, weather, place: { lat: hour % 2 > 1 ? -34 : 34, lon: 0 }, now: new Date(start + hour * 3_600_000) }, at = whenAndWhere(world, 16 / 9)
  moments.push([world.hour, view, weather.code, weather.cloud, world.place.lat, world.now.getTime(), at.view, at.weather, round(at.sun.height), round(at.sun.past)])
}
for (const view of ['ground', 'above']) for (const weather of ['clear', 'fair', 'overcast', 'fog', 'rain', 'snow', 'thunder']) for (const [height, past] of [[-40, 178], [-40, -176], [-12, -110], [-5, -96], [0.3, -89], [4, -80], [14, -60], [33, -20], [60, -3], [62, 2.5], [38, 25], [11, 66], [2, 86], [-3, 94], [-9, 105], [-25, 140]]) {
  mixtures.push([view, weather, height, past, mixtureOf({ view, weather, height, past }).map(([{ file }, share]) => [file, round(share)])])
}

// A picture that nobody would hang up: every pixel is another colour, and it is brighter at the foot.
const width = 64, height = 36, copy = Array.from({ length: width * height }, (_, i) => { const x = i % width, y = Math.floor(i / width); return [(x * 3 + y * 5) % 256, (x + y * 6) % 256, (60 + y * 4 + x * x) % 256] })
const data = new Uint8Array(width * height * 4)
copy.forEach((rgb, i) => { const row = height - 1 - Math.floor(i / width); data.set([...rgb, 255], (row * width + i % width) * 4) })
const seen = readLook({ width, height, data }), corner = ({ min, max, mean }) => [min, max, mean].map(round)
const look = { width, height, pixels: copy.map(([r, g, b]) => r << 16 | g << 8 | b), light: round(seen.light), ground: seen.ground.map(round), top: seen.top.map(round), name: corner(seen.corners.name), left: corner(seen.corners.left), right: corner(seen.corners.right) }

const text = `${JSON.stringify({ stills: stills.map(({ file, view, weather, height, side }) => [file, view, weather, height, side ?? '']), suns, zones, kinds, moments, mixtures, look }).replaceAll(/"(\w+)":/g, '\n"$1":')}\n`
if (process.argv.includes('--check')) {
  let there = ''
  try { there = readFileSync(to, 'utf8') } catch { /* none yet */ }
  if (there !== text) {
    console.error('The home screen of the receiver for Linux mixes its pictures in another way now. Run: node apps/android/tools/sky.mjs, then the tests of :sky.')
    process.exit(1)
  }
} else writeFileSync(to, text)
