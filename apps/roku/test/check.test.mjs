// "Check this Roku", the way the README asks for it, with the result on the debug console: at the start of the channel,
// while it runs, and on a Roku that calculates wrongly.
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { Simulator } from './simulator.mjs'
import { copyOfTheChannel } from './world.mjs'

const PARTS = ['Cipher', 'Large numbers', 'Key exchange', 'Signature', 'Signature check', 'Typed code, first half', 'Typed code, second half']
const registry = { settings: { name: 'Kitchen TV', relay: 'none' } }

let channel
afterEach(() => channel?.stop())
const said = () => channel.prints.filter((line) => line.startsWith('check:'))
const isRight = (line, i) => assert.match(line, new RegExp(`^check: ${PARTS[i]}, +\\d+ ms, true$`))

test('it runs at the start when it is asked for, and says what is right', async () => {
  channel = await new Simulator().start({ registry, deepLink: { check: '1' } })
  await channel.until(() => said().length >= PARTS.length, 'The check', 60_000)
  if (process.env.SHOTS) await channel.shoot(`${process.env.SHOTS}/check.png`)
  said().forEach(isRight)
  assert.deepEqual(channel.problems, [])
})

test('it runs when the channel is there already', async () => {
  channel = await new Simulator().start({ registry })
  await channel.until(({ frame }) => frame, 'The home screen')
  channel.input({ check: '1' })
  await channel.until(() => said().length >= PARTS.length, 'The check', 60_000)
  said().forEach(isRight)
  assert.deepEqual(channel.problems, [])
})

test('on a Roku that calculates wrongly it says what is wrong', async (t) => {
  const copy = copyOfTheChannel()
  t.after(copy.remove)
  // Numbers of more than 32 bits that lose their last bit, as when they go through something less exact.
  copy.change('source/crypto/field.brs', 'function feToBytes(', 'function feToBytes(f as object) as object\n    b = feToBytesRight(f)\n    b[0] = b[0] and 254\n    return b\nend function\n\nfunction feToBytesRight(')
  channel = await new Simulator().start({ folder: copy.folder, registry, deepLink: { check: '1' } })
  await channel.until(() => said().some((line) => line.startsWith(`check: ${PARTS.at(-1)}`)) && said().at(-1).startsWith('check: gave'), 'The check', 60_000)
  if (process.env.SHOTS) await channel.shoot(`${process.env.SHOTS}/check-wrong.png`)
  isRight(said()[0], 0)
  assert.match(said()[1], /^check: Large numbers, +\d+ ms, false$/)
  assert.equal(said()[2], `check: gave 00${'00'.repeat(31)}08${'00'.repeat(31)} instead of 01${'00'.repeat(31)}09${'00'.repeat(31)}`)
  assert.deepEqual(channel.problems, [])
})
