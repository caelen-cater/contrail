// A Roku that has no network when the channel starts, gets an address later, and then another one. Without a relay the
// address in the QR code is the only way in. What stands in for the network is a list of addresses by the clock.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { Simulator } from './simulator.mjs'
import { copyOfTheChannel, scan, startFilm, startSuite, wait } from './world.mjs'

let copy, channel, film
before(async () => {
  film = await startFilm()
  copy = copyOfTheChannel()
  copy.change('source/net/server.brs', 'CreateObject("roDeviceInfo").GetIPAddrs()', 'addressesByTheClock()')
  copy.change('source/net/server.brs', 'function deviceAddresses(', `function addressesByTheClock() as object
    if m.testSpan = invalid then m.testSpan = CreateObject("roTimespan")
    if m.testSpan.TotalSeconds() < 14 then return {}
    if m.testSpan.TotalSeconds() < 26 then return { wlan0: "127.0.0.1" }
    return { wlan0: "127.0.0.2" }
end function

function deviceAddresses(`)
  copy.change('source/net/announce.brs', 'CreateObject("roDatagramSocket")', 'countedSocket()')
  copy.change('source/net/announce.brs', 'function announceStart(', `function countedSocket() as object
    print "joins with "; addressesByTheClock().wlan0
    ' As when there is no network yet.
    if m.testTried <> true
        m.testTried = true
        return invalid
    end if
    return CreateObject("roDatagramSocket")
end function

function announceStart(`)
  copy.change('components/Face.brs', '    offer = m.top.offer\n', '    offer = m.top.offer\n    if offer <> invalid then print "problem "; offer.problem\n')
  channel = await new Simulator().start({ folder: copy.folder, registry: { settings: { name: 'Kitchen TV', relay: 'none', approval: 'open' } } })
  channel.film.seconds = 600
})
after(async () => {
  await channel?.stop()
  copy?.remove()
  film?.stop()
})

test('without a network it says so, and has nothing to scan', async () => {
  await channel.until(({ prints }) => prints.some((line) => line === 'problem unplugged'), 'The words for it')
  await wait(1500)
  if (process.env.SHOTS) await channel.shoot(`${process.env.SHOTS}/no-network.png`)
  assert.equal(scan(channel), null)
})

test('the code is there when the address is, and works', { timeout: 60_000 }, async () => {
  const link = await channel.until(() => scan(channel), 'A QR code', 30_000)
  assert.match(link, /\?r=&a=127\.0\.0\.1:272\d\d#k=/)
  const suite = startSuite(link, film, () => {})
  await channel.until(() => channel.film.state === 'playing', 'A cast')
  suite.kill()
  await channel.press('back')
})

test('it changes with the address, and the network is told again', { timeout: 60_000 }, async () => {
  await channel.until(() => scan(channel)?.includes('&a=127.0.0.2:272'), 'The new address', 40_000)
  // The first attempt was in vain. After the last change there was another.
  const joins = channel.prints.filter((line) => line.startsWith('joins with'))
  assert.ok(joins.length >= 3, joins.join())
  assert.equal(joins.at(-1), 'joins with 127.0.0.2')
  assert.deepEqual(channel.problems, [])
})
