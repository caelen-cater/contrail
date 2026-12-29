import assert from 'node:assert/strict'
import { test } from 'node:test'
import { opened, pressed } from '../src/world/make/keep.js'
import { makeWorld, VERSION } from '../src/world/make/make.js'

const mean = list => (list.reduce((sum, v) => sum + v, 0) / list.length).toFixed(1), making = makeWorld(7, { n: 64 })
let made; do made = making.next(); while (!made.done)
const land = made.value

test('the land has a new VERSION whenever it is another one', () => {
  const print = [VERSION, land.houses.length, land.trees.length, land.lamps.length, land.cities.length, land.home.x.toFixed(1), land.hill.z.toFixed(1), ...land.maps.map(m => `${mean(m.height)}/${mean(m.water)}/${mean(m.paved)}`)].join(' ')
  assert.equal(print, '1 83832 68580 10028 134 4825.0 -27392.7 9.6/-63.3/314.0 31.3/-1.8/301.9 80.3/-1863.1/375.6 262.9/-10607.6/397.6 588.5/-55033.0/399.8', 'if this was meant to change: count VERSION in sky/src/world/make/make.js up, so that nobody is given the old land out of the store of a browser, and write the new line here')
})
test('what is kept comes back as it was', () => {
  const { note, pieces } = pressed(land), all = new Uint8Array(pieces.reduce((sum, p) => sum + p.length, 0)); let at = 0; for (const p of pieces) { all.set(p, at); at += p.length }
  assert.deepEqual(opened(note, all.buffer), land)
})
