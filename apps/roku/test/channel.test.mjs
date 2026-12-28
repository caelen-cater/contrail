// The whole channel in the simulator, with its own cryptography and its own sockets, on a real relay. The
// conformance suite scans the QR code on its screen and is two senders. What is a stand-in: see simulator.mjs.
import assert from 'node:assert/strict'
import { after, afterEach, before, test } from 'node:test'
import { Simulator } from './simulator.mjs'
import { asks, scan, startFilm, startRelay, startSuite, wait } from './world.mjs'

let film, channel
before(async () => { film = await startFilm() })
after(() => film?.stop())
afterEach(() => channel?.stop())

async function openChannel(relay) {
  channel = new Simulator()
  channel.film.seconds = 600
  await channel.start({ registry: { settings: { name: 'Kitchen TV', relay } } })
  return channel.until(() => scan(channel), 'A QR code on the screen', 60_000)
}

/** When the suite says that someone has to allow a sender, the remote does. */
function conformance(link) {
  const lines = []
  const child = startSuite(link, film, async (line) => {
    lines.push(line)
    if (!asks(line)) return
    // The prompt takes no key in its first 0.7 seconds.
    await wait(1200)
    await channel.press('OK')
  })
  return new Promise((resolve) => child.on('close', (code) => resolve({ code, lines })))
}

async function passes(link) {
  const { code, lines } = await conformance(link)
  assert.equal(code, 0, lines.join('\n'))
  assert.ok(lines.some((line) => /\d+ passed, 0 failed, 0 skipped/.test(line)), lines.join('\n'))
  assert.deepEqual(channel.problems, [])
}

test('two senders scan, are let in, cast, control, take over and leave', { timeout: 300_000 }, async (t) => {
  const relay = await startRelay()
  t.after(relay.stop)
  const link = await openChannel(relay.host)
  assert.match(link, new RegExp(`^http://${relay.host}/c/[a-z2-7]{20}\\?r=${relay.host}#k=`))
  await passes(link)
})

test('the same without a relay, straight over the network', { timeout: 300_000 }, async () => {
  const link = await openChannel('none')
  assert.match(link, /\?r=&a=127\.0\.0\.1:272\d\d#k=/)
  await passes(link)
})
