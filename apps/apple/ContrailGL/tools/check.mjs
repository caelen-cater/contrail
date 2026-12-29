// Runs what tools/make.mjs has made as an Apple TV would, in a room with no browser in it and a card that draws nothing: the
// page has to come as far as the living sky, in several weathers and both views, and may ask for nothing that is not there.
//
//   bun apps/apple/ContrailGL/tools/check.mjs [<folder>]
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { named } from './translate.mjs'

const engine = join(process.argv[2] ?? new URL('../build', import.meta.url).pathname, 'engine'), text = file => readFileSync(join(engine, file), 'utf8')
const scope = vm.createContext({}), list = text('programs.json'), programs = JSON.parse(list), numbers = new Map(programs.map((program, i) => [program.id, i])), wrong = [], heard = []
vm.runInContext(text('display.js'), scope, { filename: 'display.js' })

let host, kept = null, runs = 0
host = scope.Contrail.install({ now: () => performance.now(), later: (ms, n) => setTimeout(() => host.ring(n), ms), log: words => { if (!/^(warning: )?sky: only pictures/.test(words)) console.log(words); if (/^error|only pictures/.test(words)) wrong.push(words) }, fade() {}, stored: () => kept, store: (_, value) => { kept = value } })
const card = {
  list: vm.runInContext('new ArrayBuffer(1 << 20)', scope), name: 'nothing', limits: { samples: 4, side: 8192, pixel: 32 },
  run() { runs++ }, take: () => 1, passed: () => true, took: () => 9e6, fetch: (_, __, into) => { into.fill(120) },
  find(vertex, fragment, name) { const at = numbers.get(named(vertex, fragment)) ?? -1; if (at < 0) wrong.push(`nobody has translated ${name || fragment.slice(0, 200)}`); return at },
}
const bytes = readFileSync(join(engine, 'land.bin')), land = vm.runInContext(`new ArrayBuffer(${bytes.length})`, scope); new Uint8Array(land).set(bytes)
const tell = order => scope.Contrail.tell(JSON.stringify(order))
const world = (code, cloud, view = 'ground') => ({ hour: null, place: { lat: 48, lon: 11 }, weather: { code, cloud, wind: { speed: 20, from: 250 }, unit: 'C', temp: 5, sky: {} }, view })
tell({ do: 'run', on: true, width: 1920 }); tell({ do: 'begin', world: world(2, 40), panes: [{ x: 1500, y: 700, width: 360, height: 300, radius: 40, opacity: 1 }], forced: false })
await scope.Contrail.open(card, list, land, text('land.json'), word => heard.push(JSON.parse(word)), 1920, 1080, 1)

const orders = [world(63, 100), world(75, 100), world(45, 90), world(95, 95), world(0, 0), world(2, 48, 'above'), world(61, 95, 'above')], from = performance.now()
let turns = 0, shown = 0
while (orders.length || turns < shown + 1) {
  host.turn(performance.now()); turns++
  await new Promise(done => setTimeout(done, 8))
  if (!shown && heard.some(word => word.what === 'shown')) shown = turns
  if (shown && (turns - shown) % 40 === 39) { const next = orders.shift(); if (next) { tell({ do: 'world', world: next }); shown = turns } }
  if (wrong.length || heard.some(word => word.what === 'gone') || performance.now() - from > 120_000) break
}
const gone = heard.find(word => word.what === 'gone'), last = heard.filter(word => word.what === 'note').at(-1)
if (gone) wrong.push(`it is gone: ${gone.why} ${gone.detail ?? ''}`)
if (!shown) wrong.push(`nothing was shown, and the last that was heard is ${JSON.stringify(last)}`)
for (const one of new Set(wrong)) console.error(one)
console.log(wrong.length ? 'It would not run on an Apple TV' : `It runs: ${programs.length} programs, step ${last?.step}, ${turns} turns, ${runs} lists for the card`)
process.exit(wrong.length ? 1 : 0)
