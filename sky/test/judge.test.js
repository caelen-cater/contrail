import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LADDER, makeJudge, weigh } from '../src/judge.js'

/** A card on which a frame of the lowest rung costs `one` ms, and the judge that finds a rung for it. */
function setting(one, { card = 'NVIDIA GeForce RTX 3060', rests = false, cost = rung => one * LADDER[rung][2] } = {}) {
  let time = 0, load = 0
  const judge = makeJudge(card, 16, { now: () => time })
  return {
    judge, busy: ms => { load = ms },
    /** So many minutes of thirty frames a second, of which one in seven is measured. */
    run(minutes) { for (let i = 0; i < minutes * 60 * 30 / 7; i++) { time += 7000 / 30; judge.hear(cost(judge.rung) + load + (i % 9 === 0 ? 40 : 0), rests, load ? {} : { gap: Math.max(16.7, one * LADDER[judge.rung][2]), due: 16.7 }) } return judge.rung },
  }
}
const TOP = LADDER.length - 1

test('the ladder goes up in even steps', () => { for (let i = 1; i <= TOP; i++) { const by = LADDER[i][2] / LADDER[i - 1][2]; assert.ok(by > 1.2 && by < 1.5, `${by} at ${i}`) } })
test('a good card comes to the top, and one frame in nine that is late changes nothing', () => { const { run } = setting(1); assert.equal(run(3), TOP); assert.equal(run(24 * 60), TOP) })
test('a fair card stays as high as it keeps up, for days', () => {
  const { judge, run } = setting(2.6); run(2); assert.equal(judge.rung, 5); run(3 * 24 * 60); assert.equal(judge.rung, 5)
})
test('a poor card comes down in one go, within a few seconds', () => { const { run } = setting(12); assert.ok(run(0.15) <= 1) })
test('a card that was busy for a while comes back, but not to a better step while the camera rests', () => {
  const moving = setting(1); moving.run(5); moving.busy(90); assert.equal(moving.run(1), 0); moving.busy(0)
  assert.ok(moving.run(2) >= TOP - 1, 'it stays down too long'); assert.equal(moving.run(5), TOP)
  const resting = setting(1, { rests: true }); assert.equal(resting.run(200), 6)
})
test('a rung that keeps being too much is tried less and less', () => {
  let tries = 0, was = 0; const { judge, run } = setting(1, { cost: rung => rung > 3 ? 30 : 4 })
  for (let i = 0; i < 14 * 24 * 60; i++) { run(1); if (judge.rung !== was && judge.rung > 3) tries++; was = judge.rung }
  assert.ok(tries < 40, `${tries} times in two weeks`)
})
test('a card that slows down when it has little to do still finds its rung', () => { const { run } = setting(1, { cost: rung => Math.max(8, 1.9 * LADDER[rung][2]) }); run(3); assert.equal(run(30), 7) })
test('a card that was taken away is asked for less', () => { const { judge, run } = setting(1); run(3); judge.hurt(); assert.equal(judge.rung, TOP - 2); assert.equal(run(5), TOP - 1) })
test('cards that are known to be weak begin lower', () => { assert.equal(makeJudge('Intel(R) UHD Graphics 620', 16).step, 'low'); assert.equal(makeJudge('Apple M2', 16).step, 'good') })
test('pictures that come in time give nothing up for a little too much, and more than that is heard', () => {
  const how = { exact: true, every: 16.7, budget: 11 }
  assert.equal(weigh(12.8, { ...how, gap: 16.7, due: 16.7 }), 11); assert.equal(weigh(14.2, { ...how, gap: 16.7, due: 16.7 }), 14.2); assert.equal(weigh(11.8, { ...how, gap: 20, due: 16.7 }), 11.8)
  // A page that rests draws every third time, and a display thirty times a second: at fifty turns of the screen that is every second one, 40 ms.
  assert.equal(weigh(0, { exact: false, every: 16.7, budget: 13, gap: 50, due: 50 }) < 13, true); assert.equal(weigh(20, { exact: true, every: 33.4, budget: 16, gap: 40, due: 40 }), 16); assert.equal(weigh(0, { exact: false, every: 16.7, budget: 13, gap: 22, due: 16.7 }), 22)
})
/** Safari: it has no clock on the card, and a frame that takes too long comes with the next turn of the screen, or the one after. */
const rhythm = (one, { slowest = 16.7 } = {}) => {
  let time = 0; const judge = makeJudge('Apple GPU', 13, { now: () => time })
  return { judge, run(seconds) { while (seconds > 0) { const gap = Math.max(slowest, Math.ceil(one * LADDER[judge.rung][2] / 16.7) * 16.7); time += 7 * gap; seconds -= 7 * gap / 1000; judge.hear(0, false, { gap, due: 16.7, exact: false }) } return judge.rung } }
}
test('where only the rhythm speaks, the sky is as fine as sixty frames a second allow', () => { assert.equal(rhythm(2.1).run(120), 6); assert.equal(rhythm(1.2).run(120), TOP); assert.equal(rhythm(9).run(60), 2) })
test('a browser that never draws more than thirty frames a second is not taken for a slow card', () => { const { judge, run } = rhythm(1.9, { slowest: 33.3 }); run(60); assert.ok(judge.rung >= 6, `it is at rung ${judge.rung}`) })
