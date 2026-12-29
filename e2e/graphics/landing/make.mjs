// Writes shots.json from the landing page's flight: one still of every station, wide and tall, and the flight as films.
//   node make.mjs ../../../site/src/flight.json > shots.json
import { readFileSync } from 'node:fs'

const flight = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const SIZES = { wide: [1920, 1080], tall: [1080, 1920] }
const shots = []
for (const station of flight.stations) {
  if (station.own) continue
  for (const form of ['wide', 'tall']) {
    const [width, height] = SIZES[form]
    shots.push({ name: `${station.id}-${form}`, page: `index.html?station=${station.id}`, width, height, stills: [0] })
  }
}
// The whole flight in pieces of ten seconds, so that a slow machine can do one of them, and once small for a phone.
const seconds = flight.stations.length * 4 - 2
for (let from = 0; from < seconds; from += 10) shots.push({ name: `fly-${String(from).padStart(2, '0')}`, page: `index.html?fly&quality=good&from=${from}`, width: 1280, height: 720, seconds: Math.min(10, seconds - from), fps: 30, measure: from === 10 })
shots.push({ name: 'fly-phone', page: 'index.html?fly&quality=low', width: 390, height: 844, seconds, fps: 15 })
console.log(JSON.stringify(shots, null, 1))
