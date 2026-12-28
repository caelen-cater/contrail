// The whole channel in the simulator, with its own cryptography and its own sockets, on a real relay. The
// conformance suite scans the QR code on its screen and is two senders. What is a stand-in: see simulator.mjs.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { createInterface } from 'node:readline'
import { Simulator } from './simulator.mjs'
import { repository, scan, startFilm, startRelay, wait } from './world.mjs'

let relay, film, channel
before(async () => {
  relay = await startRelay()
  film = await startFilm()
  channel = new Simulator()
  channel.film.seconds = 600
  await channel.start({ registry: { settings: { name: 'Kitchen TV', relay: relay.host } } })
})
after(async () => {
  await channel?.stop()
  relay?.stop()
  film?.stop()
})

/** Runs the suite's `receiver` mode. When it says that someone has to allow a sender, the remote does. */
function conformance(link) {
  const child = spawn('bun', [join(repository, 'spec/conformance/src/main.ts'), 'receiver', link, '--media', film.url, '--wait', '60'], { stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = []
  createInterface({ input: child.stdout }).on('line', async (line) => {
    lines.push(line)
    if (process.env.VERBOSE) console.error(line)
    if (!line.includes('Allow it on its screen')) return
    // The prompt takes no key in its first 0.7 seconds.
    await wait(1200)
    await channel.press('OK')
  })
  return new Promise((resolve) => child.on('close', (code) => resolve({ code, lines })))
}

test('two senders scan, are let in, cast, control, take over and leave', { timeout: 300_000 }, async () => {
  const link = await channel.until(() => scan(channel), 'A QR code on the screen', 60_000)
  assert.match(link, new RegExp(`^http://${relay.host}/c/[a-z2-7]{20}\\?r=${relay.host}#k=`))
  const { code, lines } = await conformance(link)
  assert.equal(code, 0, lines.join('\n'))
  assert.ok(lines.some((line) => /\d+ passed, 0 failed, 0 skipped/.test(line)), lines.join('\n'))
  assert.deepEqual(channel.problems, [])
})
