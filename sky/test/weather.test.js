// What can be checked without a graphics card: node --test sky/test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { almanac } from '../src/weather/almanac.js'
import { flashes } from '../src/weather/lightning.js'
import { KINDS, makePlan } from '../src/weather/kinds.js'
import { change, complete, coverOf, weather, WEATHERS } from '../src/weather/weather.js'

const near = (a, b, by, words) => assert.ok(Math.abs(a - b) <= by, `${words ?? ''} ${a} is not within ${by} of ${b}`)
const whole = (w, name) => {
  assert.ok(w.layers.length <= 4 && w.sheets.length <= 3, `${name} has more layers than the shaders know`)
  for (const v of [...w.wind, w.haze, w.wet, w.lying, ...w.layers.map(l => l.less), ...w.sheets.map(s => s.share), ...w.falls.map(f => f.amount)]) assert.ok(Number.isFinite(v), `${name} has a number that is none`)
  const { closed, leaks, sun, mean } = coverOf(w); for (const v of [closed, leaks, sun, mean]) assert.ok(v >= 0 && v <= 1, `${name}: cover ${v}`)
}

test('every name is a whole weather', () => { for (const name of WEATHERS) whole(weather(name), name) })
test('every report of a service is a whole weather', () => {
  for (let code = 0; code < 100; code++) for (const cloud of [0, 30, 60, 100]) for (const seed of [1, 2, 3]) whole(weather({ code, cloud, wind: { speed: 25, from: 250 }, temp: 5 }, { seed }), `code ${code}`)
  whole(weather({ code: 3 }), 'nothing but a code'); whole(weather({ code: 2, low: 20, mid: 60, high: 90, sight: 8000, depth: 0.1, temp: 20, unit: 'F' }), 'all of it')
})
test('the wind blows from where the service says', () => {
  const [east, south] = weather({ code: 0, wind: { speed: 36, from: 270 } }).wind; assert.ok(east > 5); near(south, 0, 1e-9)
  assert.ok(weather({ code: 0, wind: { speed: 36, from: 0 } }).wind[1] > 5, 'from the north to the south')
})
test('the height of the clouds decides which they are', () => {
  const kinds = report => { const w = weather({ code: 2, ...report }); return [...w.layers, ...w.sheets].map(it => it.kind) }
  assert.deepEqual(kinds({ low: 0, mid: 0, high: 90 }), ['veil', 'threads']); assert.deepEqual(kinds({ low: 0, mid: 50, high: 0 }), ['altocumulus']); assert.deepEqual(kinds({ low: 75, mid: 0, high: 0 }), ['stratocumulus']); assert.deepEqual(kinds({ low: 0, mid: 95, high: 0 }), ['glass'])
})
test('a change begins and ends with the weathers themselves and never jumps', () => {
  for (const [a, b] of [['fair', 'rain'], ['mackerel', 'storm'], ['snow', 'clear'], ['fog', 'fair'], ['glass', 'downpour']].map(pair => pair.map(name => weather(name)))) {
    assert.deepEqual(change(a, b, 0), a); assert.deepEqual(change(a, b, 1), b)
    let last = null
    for (let i = 0; i <= 200; i++) {
      const w = change(a, b, i / 200); whole(w, 'between'); const now = [w.haze, w.wet, w.lying, w.fog ? 300 / w.fog.sight : 0, w.veil ? 3000 / w.veil.sight : 0, ...coverOf(w).closed === undefined ? [] : [coverOf(w).closed]]
      if (last) now.forEach((v, k) => near(v, last[k], 0.12, `step ${i}, value ${k}:`)); last = now
    }
  }
})
test('the short form of a weather keeps its clouds from call to call', () => { assert.equal(complete({ scene: 'fair', seed: 3 }).layers[0], complete({ scene: 'fair', seed: 3, wind: [2, 2] }).layers[0]) })
test('clouds fit into the piece of sky that repeats', () => {
  for (const kind of Object.keys(KINDS)) { const { bodies, scene, form } = makePlan({ kind, seed: 5 }); for (const b of bodies) assert.ok(b.x >= 0 && b.x < scene.across && b.z >= 0 && b.z < scene.across && b.high <= scene.top - scene.base, `${kind} ${JSON.stringify(b)}`); for (const wide of [1600, 32000 / 164, 32000 / 1804, 8000, ...(form.flat && !form.ice ? [16000] : [])]) near((scene.across / (wide * form.size)) % 1, 0, 1e-6, `${kind} has a seam at ${wide}`) }
})
test('never more than two flashes in a second, and none for those who want none', () => {
  const storms = [{ x: 0, z: 0, base: 900, top: 11000 }], power = t => flashes(t, 7, storms).reduce((sum, f) => sum + f.power, 0), begins = []
  for (let t = 0, was = 0; t < 1200; t += 0.02) { const now = power(t); assert.ok(now <= 1.05, `${now}`); if (now > 0.06 && was <= 0.06) begins.push(t); was = now }
  begins.forEach((t, i) => assert.ok(!(begins[i + 2] - t < 1), `three flashes in the second after ${t}`)); assert.ok(begins.length > 60)
  assert.equal(flashes(9.24, 7, storms, 0).length, 0)
})
test('sun, moon and stars stand where they do', () => {
  const noon = almanac(Date.UTC(2026, 5, 21, 12), 51.4779, 0); near(noon.sun.height, 61.97, 0.1); near(noon.sun.bearing, 179.1, 0.5)
  near(almanac(Date.UTC(2026, 11, 24, 1, 28), 52, 0).moon.lit, 1, 0.003, 'full moon'); near(almanac(Date.UTC(2027, 0, 7, 20, 24), 52, 0).moon.lit, 0, 0.003, 'new moon')
  // The eclipse of August 2026 over Iceland: the moon stands before the sun.
  const dark = almanac(Date.UTC(2026, 7, 12, 17, 46), 65.2, -25.2); near(dark.sun.height, dark.moon.height, 0.25); near(dark.sun.bearing, dark.moon.bearing, 0.4)
  const { stars: m, planets } = almanac(Date.UTC(2020, 11, 21, 18, 20), 40, 0), [jupiter, saturn] = ['jupiter', 'saturn'].map(name => planets.find(p => p.name === name)); near(jupiter.height, saturn.height, 0.4, 'Jupiter meets Saturn'); near(jupiter.bearing, saturn.bearing, 0.4)
  const pole = 89.264 * Math.PI / 180, right = 2.53 / 12 * Math.PI, v = [Math.cos(pole) * Math.cos(right), Math.cos(pole) * Math.sin(right), Math.sin(pole)], high = Math.asin(m[1] * v[0] + m[4] * v[1] + m[7] * v[2]) * 180 / Math.PI; near(high, 40, 0.8, 'the pole star')
})

test('clouds that live never change at once, not even where one life ends and the next begins', () => {
  for (const kind of ['cumulus', 'deck', 'stratocumulus', 'storm', 'altocumulus', 'scud']) {
    const plan = makePlan({ kind, seed: 7, living: true, amount: 0.6, tall: 1 }), was = plan.bodies.map(() => null)
    for (let t = 0; t < 2700; t += 9) {
      plan.at(t)
      plan.bodies.forEach((b, i) => {
        if (was[i]) assert.ok(Math.abs(b.r - was[i][0]) < 70 && Math.abs(b.h - was[i][1]) < 70 && Math.abs(b.torn - was[i][2]) < 0.1, `${kind} at ${t}: ${[b.r, b.h, b.torn]} after ${was[i]}`)
        was[i] = [b.r, b.h, b.torn]
      })
    }
  }
})
