// Writes shots.json from the landing page's flight: one still of every station, wide and tall.
//   node make.mjs ../../../site/src/flight.json > shots.json
import { readFileSync } from 'node:fs'

const flight = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const SIZES = { wide: [1920, 1080], tall: [1080, 1920] }
const shots = []
for (const station of flight.stations) {
  for (const form of ['wide', 'tall']) {
    const camera = station[form]
    if (!camera) continue
    const [width, height] = SIZES[form], [x, high, z] = camera.at, [bearing, pitch] = camera.look
    const page = station.draft === 'three'
      ? `three/index.html?film=1&shot=cruise&sun=${station.sun}&high=${high}&fov=${camera.fov}&turn=${bearing}&pitch=${pitch}&light=${station.exposure}`
      : `world/index.html?film=1&shot=free&at=${x},${high},${z}&look=${bearing},${pitch}&fov=${camera.fov}&sun=${station.sun}&exposure=${station.exposure}&near=${camera.near ?? 1}`
    shots.push({ name: `${station.id}-${form}`, page, width, height, stills: [0.5] })
  }
}
console.log(JSON.stringify(shots, null, 1))
