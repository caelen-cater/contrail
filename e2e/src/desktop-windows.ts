/**
 * The desktop app on Windows, on the desktop of the computer that runs this, against a relay and a display without a screen.
 * It opens windows, moves the mouse and presses keys, so it is for a computer that nobody uses.
 *
 *   bun run --cwd apps/desktop build
 *   cargo build -p contrail-desktop -p contrail-receiver && cargo build -p contrail-sender --examples
 *   bun src/desktop-windows.ts            everything, or only the tests with some word in their name
 *   SHOTS=<folder> bun src/desktop-windows.ts     keeps pictures
 */
import { join } from 'node:path'
import { Desk } from './desk.ts'
import { measure, readFrames } from './frames.ts'
import { expect, GUESTS, LATENCY_LIMIT, run, type Tests } from './tests.ts'
import { Desktop } from './windows-desktop.ts'
import { until } from './world.ts'

const SHOTS = process.env['SHOTS']
/** The real screen, and not the picture that other tests draw. */
const REAL = { CONTRAIL_SHARE_PATTERN: '' }

const shot = async (desktop: Desktop, name: string) => void (SHOTS && (await desktop.shot(join(SHOTS, `${name}.png`))))

const tests: Tests = {
  async 'the whole screen'({ world, relay }) {
    const desktop = Desktop.start(world)
    const tv = await world.receiver('Kitchen TV', relay, GUESTS)
    const { browser } = await desktop.pattern(true)
    await shot(desktop, '0-pattern')
    const sam = await Desk.start(world, 'sam', relay, REAL)
    sam.say(`open ${(await tv.status()).pairing.url}`)
    await sam.scene('ready')
    sam.say('share screen')
    await sam.scene('mirror')
    await Bun.sleep(8000)
    const seen = measure(readFrames(tv.frames))
    await browser.close()
    expect(seen.frames > 60, `only ${seen.frames} pictures came out of the decoder`)
    expect(seen.unreadable <= seen.frames * 0.05, `${seen.unreadable} of ${seen.frames} pictures were damaged`)
    expect(seen.width === 1280 && seen.height === 720, `the picture is ${seen.width} by ${seen.height}`)
    expect(seen.median < LATENCY_LIMIT, `the picture is ${seen.median} ms late`)
    return `${seen.width}x${seen.height} at ${seen.fps} fps, ${seen.median} ms from drawn in a browser to decoded (95%: ${seen.p95} ms), with ${/encoder="?(\w+)/.exec(world.log('sam'))?.[1]}`
  },

  async 'one window, also when another one covers it'({ world, relay }) {
    const desktop = Desktop.start(world)
    const tv = await world.receiver('Office', relay, GUESTS)
    const { browser } = await desktop.pattern(false)
    const sam = await Desk.start(world, 'sam', relay, REAL)
    sam.say(`open ${(await tv.status()).pairing.url}`)
    await sam.scene('ready')
    sam.say('share window')
    const { choices } = await sam.scene('picking')
    const pattern = choices.find(({ name }) => name.startsWith('Contrail test pattern'))
    expect(pattern, `it lists ${JSON.stringify(choices)}`)
    sam.say(`pick ${pattern.id}`)
    await sam.scene('mirror')
    await until('pictures', () => readFrames(tv.frames).length > 20)
    const cover = world.run('cover', ['notepad'])
    await Bun.sleep(3000)
    await shot(desktop, '1-covered')
    const from = readFrames(tv.frames).length
    await until('more pictures', () => readFrames(tv.frames).length > from + 30)
    const seen = readFrames(tv.frames).at(-1)!
    cover.kill()
    // Whoever closes the window has stopped sharing it.
    await browser.close()
    await tv.waitFor('the home screen', ({ showing }) => showing === 'home', 20_000)
    const { failure } = await sam.scene('trouble', 'ready')
    return `${seen.width}x${seen.height}, and afterwards it says ${failure?.reason ?? 'nothing'}. It listed ${choices.map(({ name }) => name).join(', ')}`
  },
}

await run(tests)
