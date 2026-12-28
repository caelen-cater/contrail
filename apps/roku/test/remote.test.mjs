// What people do with the remote, and what senders do at the same moment: someone new knocks while a name is being
// typed, a cast begins under the keyboard, and the next person wants in while something is cast.
import assert from 'node:assert/strict'
import { after, afterEach, before, test } from 'node:test'
import { Simulator } from './simulator.mjs'
import { asks, keyboardIsSeen, scan, share, startFilm, startSuite, wait } from './world.mjs'

let film, channel, suite
before(async () => { film = await startFilm() })
after(() => film?.stop())
afterEach(async () => {
  suite?.kill('SIGKILL')
  await channel?.stop()
})

async function openChannel(approval) {
  channel = new Simulator()
  channel.film.seconds = 600
  await channel.start({ registry: { settings: { name: 'Kitchen TV', relay: 'none', approval } } })
  return channel.until(() => scan(channel), 'A QR code on the screen', 60_000)
}

const press = async (...keys) => {
  for (const key of keys) {
    await channel.press(key)
    await wait(150)
  }
}
const shoot = (name) => process.env.SHOTS && channel.shoot(`${process.env.SHOTS}/${name}.png`)
const paired = () => JSON.parse(channel.registry?.get('dev.receiver.state') ?? '{"paired":[]}').paired.length

/** "Allow" on the question, in the colour of the product. Under the keyboard there is none of it. */
const questionIsSeen = () => share(channel, [480, 850, 120, 66], [20, 184, 166]) > 0.4

async function type() {
  // Settings, the name, and one letter. The keyboard starts on the key left of it.
  await press('OK', 'OK')
  await channel.until(keyboardIsSeen, 'The keyboard')
  await wait(600)
  await press('right', 'OK')
}

test('someone new is seen at once by whoever is typing, and not let in by the next letter', { timeout: 120_000 }, async () => {
  const link = await openChannel('onscreen')
  await type()
  let asked = false
  suite = startSuite(link, film, (line) => (asked ||= asks(line)))
  await channel.until(() => asked, 'The sender', 40_000)
  await channel.until(questionIsSeen, 'The question', 5000)
  assert.ok(!keyboardIsSeen(channel), 'The keyboard is still there')
  await shoot('someone-while-typing')
  // Somebody who goes on typing.
  await press('OK', 'OK', 'OK')
  await wait(300)
  assert.ok(questionIsSeen(), 'It was answered with a letter')
  assert.equal(paired(), 0)

  // Back says no. The settings are where they were, and so is what was typed.
  await wait(1700)
  await press('back')
  await channel.until(() => !questionIsSeen(), 'The end of the question', 5000)
  await wait(400)
  await press('OK')
  await channel.until(keyboardIsSeen, 'The keyboard')
  await wait(600)
  await press('down', 'down', 'down', 'down', 'OK')
  await channel.until(() => channel.registry?.get('dev.settings.name') === 'Kitchen TVa', 'The name that was typed before')
  assert.equal(paired(), 0)
  assert.deepEqual(channel.problems, [])
})

test('the question can be answered after a moment', { timeout: 120_000 }, async () => {
  const link = await openChannel('onscreen')
  await type()
  suite = startSuite(link, film, () => {})
  // The suite is two people.
  for (const count of [1, 2]) {
    await channel.until(questionIsSeen, 'The question', 40_000)
    await wait(1700)
    await press('OK')
    await channel.until(() => paired() === count, 'The yes')
    await channel.until(() => !questionIsSeen(), 'The end of the question')
  }
  await channel.until(() => channel.film.state === 'playing', 'The cast')
  assert.deepEqual(channel.problems, [])
})

test('a cast takes the place of the keyboard, and keys show the way in over it', { timeout: 120_000 }, async () => {
  const link = await openChannel('open')
  await type()
  suite = startSuite(link, film, () => {})
  await channel.until(() => channel.film.state === 'playing', 'The cast', 40_000)
  // What follows is about the remote alone, so the sender holds its breath.
  await wait(1200)
  suite.kill('SIGSTOP')
  await shoot('cast-after-typing')
  assert.ok(!keyboardIsSeen(channel), 'The keyboard is still there')
  assert.equal(scan(channel, 'corner'), null)

  // The player keeps what it has a use for.
  await press('play')
  await channel.until(() => channel.film.state === 'paused', 'A pause')
  assert.equal(scan(channel, 'corner'), null)
  await press('play')
  await channel.until(() => channel.film.state === 'playing', 'The end of the pause')

  await press('up')
  const over = await channel.until(() => scan(channel, 'corner'), 'The code over the cast', 5000)
  await shoot('code-over-the-cast')
  assert.match(over, /\?r=&a=127\.0\.0\.1:272\d\d#k=/)
  assert.equal(channel.film.state, 'playing')
  await wait(12_000)
  assert.ok(scan(channel, 'corner'), 'It went too early')
  await wait(5000)
  assert.equal(scan(channel, 'corner'), null)

  await press('down')
  await channel.until(() => scan(channel, 'corner'), 'The code again', 5000)
  await press('back')
  await channel.until(() => channel.film.state === 'none', 'The end of the cast')
  await channel.until(() => scan(channel), 'The home screen')
  assert.equal(scan(channel, 'corner'), null)
  assert.deepEqual(channel.problems, [])
})
