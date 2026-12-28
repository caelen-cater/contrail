// The known answers that the channel looks at when it starts, and that they notice a machine that counts wrongly.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Channel, brs } from './host.mjs'

const channel = new Channel()

test('the known answers are right', () => {
  assert.equal(channel.call('cipherWorks'), true)
  channel.call('cipherParts').forEach((name, step) => {
    const { ms, ...result } = channel.call('cipherStep', step)
    assert.deepEqual(result, { name, right: true, gave: result.wanted, wanted: result.wanted })
    assert.ok(result.wanted.length > 0)
  })
})

for (const [what, type, name, wrong] of [
  ['sums that stop at the largest Integer', brs.Int32, 'add', (a, b) => new brs.Int32(Math.max(-(2 ** 31), Math.min(2 ** 31 - 1, a.getValue() + b.getValue())))],
  ['products that go through a Double', brs.Int64, 'multiply', (a, b) => new brs.Int64(Number(a.getValue()) * Number(b.getValue()))],
  ['divisions that go through a Double', brs.Int64, 'intDivide', (a, b) => new brs.Int64(Math.round(Number(a.getValue()) / Number(b.getValue())))],
]) {
  test(`${what} are noticed`, () => {
    const plain = type.prototype[name]
    type.prototype[name] = function (other) {
      return other instanceof type ? wrong(this, other) : plain.call(this, other)
    }
    try {
      assert.equal(channel.call('cipherWorks'), false)
      // The check has to get to the end on such a machine, whatever happens on the way, and name what is wrong.
      const steps = channel.call('cipherParts').map((_, step) => channel.call('cipherStep', step))
      assert.ok(steps.some(({ right }) => !right))
      for (const { right, gave, wanted } of steps) assert.equal(right, gave === wanted)
    } finally {
      type.prototype[name] = plain
    }
  })
}
