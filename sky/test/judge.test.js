import assert from 'node:assert/strict'
import { test } from 'node:test'
import { makeJudge } from '../src/judge.js'

/** A card on which a frame of each step costs so many ms, and the judge that finds a step for it. */
function setting(costs, { card = 'NVIDIA GeForce RTX 3060', rests = false } = {}) {
  let time = 0, load = 0
  const judge = makeJudge(card, 16, () => time)
  return {
    judge, busy: ms => { load = ms },
    /** So many minutes of thirty frames a second, of which one in seven is measured. */
    run(minutes) { for (let i = 0; i < minutes * 60 * 30 / 7; i++) { time += 7000 / 30; judge.hear(costs[judge.step] + load + (i % 9 === 0 ? 40 : 0), rests) } return judge.step },
  }
}
const GOOD = { least: 2, low: 3, good: 5, best: 9 }, FAIR = { least: 4, low: 7, good: 12, best: 24 }, POOR = { least: 11, low: 22, good: 40, best: 80 }

test('a good card comes to the best step, and one frame in nine that is late changes nothing', () => {
  const { run } = setting(GOOD); assert.equal(run(2), 'best'); assert.equal(run(24 * 60), 'best')
})
test('a fair card stays where it keeps up, for days', () => { const { run } = setting(FAIR); assert.equal(run(1), 'good'); assert.equal(run(3 * 24 * 60), 'good') })
test('a poor card comes down at once', () => { const { run } = setting(POOR); assert.equal(run(1), 'least') })
test('a card that was busy for a while comes back, but not to a better step while the camera rests', () => {
  const moving = setting(GOOD); moving.run(5); moving.busy(60); assert.equal(moving.run(1), 'least'); moving.busy(0)
  assert.equal(moving.run(20), 'least', 'it goes back too soon'); assert.equal(moving.run(60), 'best')
  const resting = setting(GOOD, { rests: true }); assert.equal(resting.run(200), 'good')
})
test('a step that keeps being too much is tried less and less', () => {
  let tries = 0, was = 'low'; const { judge, run } = setting({ least: 1, low: 2, good: 30, best: 60 })
  for (let i = 0; i < 14 * 24 * 60; i++) { run(1); if (judge.step !== was && judge.step === 'good') tries++; was = judge.step }
  assert.ok(tries < 40, `${tries} times in two weeks`)
})
test('cards that are known to be weak begin lower', () => { assert.equal(makeJudge('Intel(R) UHD Graphics 620', 16).step, 'low'); assert.equal(makeJudge('Apple M2', 16).step, 'good') })
