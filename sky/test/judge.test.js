import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LADDER, makeJudge } from '../src/judge.js'

/** A card on which a frame of the lowest rung costs `one` ms, and the judge that finds a rung for it. */
function setting(one, { card = 'NVIDIA GeForce RTX 3060', rests = false, cost = rung => one * LADDER[rung][2] } = {}) {
  let time = 0, load = 0
  const judge = makeJudge(card, 16, { now: () => time })
  return {
    judge, busy: ms => { load = ms },
    /** So many minutes of thirty frames a second, of which one in seven is measured. */
    run(minutes) { for (let i = 0; i < minutes * 60 * 30 / 7; i++) { time += 7000 / 30; judge.hear(cost(judge.rung) + load + (i % 9 === 0 ? 40 : 0), rests) } return judge.rung },
  }
}
const TOP = LADDER.length - 1

test('the ladder goes up in even steps', () => { for (let i = 1; i <= TOP; i++) { const by = LADDER[i][2] / LADDER[i - 1][2]; assert.ok(by > 1.2 && by < 1.5, `${by} at ${i}`) } })
test('a good card comes to the top, and one frame in nine that is late changes nothing', () => { const { run } = setting(1); assert.equal(run(3), TOP); assert.equal(run(24 * 60), TOP) })
test('a fair card stays as high as it keeps up, for days', () => {
  const { judge, run } = setting(2.6); run(2); assert.equal(judge.rung, 5); run(3 * 24 * 60); assert.equal(judge.rung, 5)
})
test('a poor card comes down in one go, within a few seconds', () => { const { run } = setting(12); assert.equal(run(0.15), 0) })
test('a card that was busy for a while comes back, but not to a better step while the camera rests', () => {
  const moving = setting(1); moving.run(5); moving.busy(90); assert.equal(moving.run(1), 0); moving.busy(0)
  assert.ok(moving.run(20) < TOP - 1, 'it goes back too soon'); assert.equal(moving.run(90), TOP)
  const resting = setting(1, { rests: true }); assert.equal(resting.run(200), 6)
})
test('a rung that keeps being too much is tried less and less', () => {
  let tries = 0, was = 0; const { judge, run } = setting(1, { cost: rung => rung > 3 ? 30 : 4 })
  for (let i = 0; i < 14 * 24 * 60; i++) { run(1); if (judge.rung !== was && judge.rung > 3) tries++; was = judge.rung }
  assert.ok(tries < 40, `${tries} times in two weeks`)
})
test('a card that slows down when it has little to do still finds its rung', () => { const { run } = setting(1, { cost: rung => Math.max(8, 1.9 * LADDER[rung][2]) }); run(3); assert.equal(run(30), 6) })
test('a card that was taken away is asked for less', () => { const { judge, run } = setting(1); run(3); judge.hurt(); assert.equal(judge.rung, TOP - 2); assert.equal(run(5), TOP - 1) })
test('cards that are known to be weak begin lower', () => { assert.equal(makeJudge('Intel(R) UHD Graphics 620', 16).step, 'low'); assert.equal(makeJudge('Apple M2', 16).step, 'good') })
