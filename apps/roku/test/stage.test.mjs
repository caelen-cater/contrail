// What is on the screen when a picture is shown. The orders come from the test and not from a sender, and go to
// the channel's own scene.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { after, before, test } from 'node:test'
import { Simulator } from './simulator.mjs'
import { copyOfTheChannel, wait } from './world.mjs'

const { createCanvas } = createRequire(createRequire(import.meta.url).resolve('brs-node'))('canvas')

let server, copy, channel
before(async () => {
  const canvas = createCanvas(300, 300)
  const context = canvas.getContext('2d')
  context.fillStyle = '#c04020'
  context.fillRect(0, 0, 300, 300)
  const png = canvas.toBuffer('image/png')
  server = createServer((_, response) => response.writeHead(200, { 'content-type': 'image/png', 'content-length': png.length }).end(png))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}/picture.png`
  copy = copyOfTheChannel()
  copy.change('components/MainScene.brs', '    m.receiver.control = "run"\n', '')
  copy.change('components/MainScene.brs', '        m.shown = "home"\n', `        m.shown = "home"
        print "home"
        if m.asked <> true
            m.asked = true
            m.orders.push({ order: "open", owner: "Chrome on Linux" })
            m.orders.push({ order: "load", load: 1, url: "${url}", image: true, paused: false, startAt: 0 })
        end if\n`)
  // Then somebody else takes over with the same picture, which is there before their name is.
  copy.change('components/MainScene.brs', '        m.shown = "cast"\n', `        m.shown = "cast"
        if m.again = true then print "cast"
        if m.again <> true
            m.again = true
            m.orders.push({ order: "close" })
            m.orders.push({ order: "open", owner: "Sam" })
            m.orders.push({ order: "load", load: 2, url: "${url}", image: true, paused: false, startAt: 0 })
        end if\n`)
  channel = new Simulator()
  await channel.start({ folder: copy.folder, registry: { settings: { name: 'Kitchen TV', relay: 'none' } } })
})
after(async () => {
  await channel?.stop()
  server?.close()
  copy?.remove()
})

test('a picture that took over keeps its shape, and nothing stands in front of it', async () => {
  await channel.until(({ prints }) => prints.includes('cast'), 'The picture')
  // Longer than the name of the sender takes to appear.
  await wait(1500)
  const { width, height, data } = channel.frame
  // It is a square, so it is as high as the screen, with black on both sides.
  const square = [(width - height) / 2, (width + height) / 2]
  let wrong = 0
  for (let y = 4; y < height - 4; y += 2) {
    for (let x = 4; x < width - 4; x += 2) {
      if (square.some((edge) => Math.abs(x - edge) < 4)) continue
      const colour = x > square[0] && x < square[1] ? [0xc0, 0x40, 0x20] : [0, 0, 0]
      const at = (y * width + x) * 4
      if (colour.some((value, i) => Math.abs(data[at + i] - value) > 6)) wrong++
    }
  }
  if (process.env.SHOTS) await channel.shoot(`${process.env.SHOTS}/a-picture.png`)
  assert.equal(wrong, 0)
  assert.deepEqual(channel.problems, [])
})
