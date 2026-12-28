// The orders to the player when they come in quick succession, and what is on the black while a link is loading. The
// orders come from the test and not from a sender, and go to the channel's own scene.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { Channel, channelFolder } from './host.mjs'
import { Simulator } from './simulator.mjs'
import { copyOfTheChannel, wait } from './world.mjs'

const LOAD = '{ order: "load", load: 1, url: "http://127.0.0.1:9/film.mp4", image: false, paused: false, startAt: 0 }'

let copy, channel
afterEach(async () => {
  await channel?.stop()
  copy?.remove()
})

/** The channel without its receiver. What is in `script` happens when something of that name comes in. */
async function start(script, { slow = false } = {}) {
  copy = copyOfTheChannel()
  copy.change('components/MainScene.brs', '    m.receiver.control = "run"\n', '')
  copy.change('components/MainScene.brs', '    if not m.top.check then return\n', `    ${script}\n    print "done"\n    if true then return\n`)
  copy.change('components/MainScene.brs', '        m.shown = "home"\n', `        m.shown = "home"
        if m.asked <> true
            m.asked = true
            m.orders.push({ order: "open", owner: "Sam's phone" })
            m.orders.push(${LOAD})
        end if\n`)
  copy.change('components/MainScene.brs', 'sub onDrift()', 'sub order(what as object)\n    m.orders.push(what)\n    proceed()\nend sub\n\nsub onDrift()')
  channel = new Simulator()
  channel.film.seconds = 600
  if (slow) {
    // A server that never answers.
    const order = channel.order.bind(channel)
    channel.order = (text) => (text.startsWith('play') ? channel.media.push(text) : order(text))
  }
  await channel.start({ folder: copy.folder, registry: { settings: { name: 'Kitchen TV', relay: 'none' } } })
}
const run = async () => {
  const before = channel.prints.length
  channel.input({ check: '1' })
  await channel.until(({ prints }) => prints.slice(before).includes('done'), 'The script')
}
const steering = () => channel.media.map((text) => text.split(',')[0]).filter((what) => ['play', 'pause', 'resume', 'seek'].includes(what))

test('the player is told what kind of stream a link is', () => {
  const functions = new Channel()
  functions.load(readFileSync(join(channelFolder, 'components/Stage.brs'), 'utf8'), 'Stage.brs')
  for (const [url, mime, format, sound] of [
    ['https://example.org/film.mp4', null, 'mp4', false],
    ['https://example.org/FILM.MP4?token=a.mp3#t=1', null, 'mp4', false],
    ['https://example.org/live/index.m3u8?x=1', null, 'hls', false],
    ['https://example.org/live', 'application/vnd.apple.mpegurl', 'hls', false],
    ['https://example.org/live', 'Application/X-mpegURL; charset=utf-8', 'hls', false],
    ['https://example.org/show.mpd', null, 'dash', false],
    ['https://example.org/show.mp4', 'application/dash+xml', 'dash', false],
    ['https://example.org/film.mkv', null, 'mkv', false],
    ['https://example.org/song.mp3', null, 'mp3', true],
    ['https://example.org/song.m4a', null, 'mp4', true],
    ['https://example.org/song', 'audio/mp4', 'mp4', true],
    ['https://example.org/something', null, '', false],
  ]) {
    assert.equal(functions.call('streamFormat', { url, mime }), format, url)
    assert.equal(functions.call('isSound', { url, mime }, format), sound, url)
  }
})

test('pause and play at once leave the film where it is', async () => {
  await start('order({ order: "pause" }) : order({ order: "play" })')
  await channel.until(() => channel.film.at > 3, 'Three seconds of the film')
  await run()
  await wait(1500)
  assert.equal(channel.film.state, 'playing')
  assert.ok(channel.film.at > 3, `The film is at ${channel.film.at}`)
  assert.deepEqual(steering(), ['play', 'pause', 'resume'])

  // Three times within a moment ends in a pause, as with someone who cannot decide.
  await run()
  await run()
  await wait(1500)
  assert.equal(channel.film.state, 'playing')
  assert.equal(steering().filter((what) => what === 'play').length, 1)
  assert.deepEqual(channel.problems, [])
})

test('play, pause and a place at once end in a pause at that place', async () => {
  await start('order({ order: "pause" }) : order({ order: "play" }) : order({ order: "pause" }) : order({ order: "seek", position: 60000 })')
  await channel.until(() => channel.film.at > 2, 'Two seconds of the film')
  await run()
  await wait(1500)
  assert.equal(channel.film.state, 'paused')
  assert.equal(channel.film.at, 60)
  assert.equal(steering().filter((what) => what === 'play').length, 1)
  assert.deepEqual(channel.problems, [])
})

test('what went wrong with the last link goes when the next one is on its way', async () => {
  const say = 'print m.signName.text; "|"; m.signMore.text; "|"; m.sign.opacity'
  await start(`if m.step1 <> true then
        m.step1 = true
        onStatus({ state: "error", error: { code: "load_failed", message: "" } })
    else if m.step2 <> true
        m.step2 = true
        ${say}
        order(${LOAD.replace('load: 1', 'load: 2')})
        onStatus({ state: "loading" })
    else
        ${say}
    end if`, { slow: true })
  await channel.until(() => steering().includes('play'), 'The film')
  await run()
  await wait(1500)
  await run()
  await wait(1500)
  await run()
  const signs = channel.prints.filter((line) => line.includes('|'))
  assert.match(signs[0], /^This could not be opened\|The address may be wrong/)
  assert.match(signs[1], /^Sam's phone\|\| *1$/)
  assert.deepEqual(channel.problems, [])
})
