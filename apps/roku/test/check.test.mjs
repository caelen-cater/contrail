// "Check this Roku", the way the README asks for it: launch/dev?check=1, with the result on the debug console.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Simulator } from './simulator.mjs'

test('the check runs at the start when it is asked for, and says what is right', async (t) => {
  const channel = await new Simulator().start({ registry: { settings: { name: 'Kitchen TV', relay: 'none' } }, deepLink: { check: '1' } })
  t.after(() => channel.stop())
  const said = () => channel.prints.filter((line) => line.startsWith('check:'))
  await channel.until(() => said().length >= 4, 'The check', 60_000)
  if (process.env.SHOTS) await channel.shoot(`${process.env.SHOTS}/check.png`)
  for (const line of said()) assert.match(line, /^check: .+, +\d+ ms, true$/)
  assert.deepEqual(channel.problems, [])
})
