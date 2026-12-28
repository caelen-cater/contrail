/**
 * The desktop app itself, on a Linux desktop that nobody sees (Xvfb), against a relay and a display without a screen.
 *
 *   bun run --cwd apps/desktop build
 *   cargo build -p contrail-desktop -p contrail-receiver
 *   bun src/desktop-app.ts            everything, or only the tests with some word in their name
 *   SHOTS=<folder> bun src/desktop-app.ts     keeps a picture of the window at every step
 */
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { measure, readFrames } from './frames.ts'
import { serveMedia, type MediaServer } from './media.ts'
import { Screen, WebView } from './screen.ts'
import { NotRun, type Relay, TARGET, until, World } from './world.ts'

const APP = process.env['CONTRAIL_DESKTOP'] ?? join(TARGET, 'debug/contrail')
const LATENCY_LIMIT = Number(process.env['LATENCY_LIMIT'] ?? 100)
const SHOTS = process.env['SHOTS']
const GUESTS = '[policy]\napproval = "open"\n'

interface Stage {
  world: World
  relay: Relay
  media: MediaServer
}

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

/** The settings of an app that has never been started, but knows our relay. */
async function settings(world: World, relay: Relay, more: Record<string, unknown> = {}): Promise<string[]> {
  const folder = join(world.folder, 'settings')
  mkdirSync(folder, { recursive: true })
  await Bun.write(join(folder, 'desktop.json'), JSON.stringify({ name: 'Sam’s laptop', relay: relay.host, ...more }))
  return ['--settings', folder, '--state', join(world.folder, 'state')]
}

async function shot(view: WebView, name: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  await Bun.sleep(350)
  await view.shot(join(SHOTS, `${name}.png`))
}

const tests: Record<string, (stage: Stage) => Promise<string | void>> = {
  async 'the whole screen, started from the command line'({ world, relay }) {
    const tv = await world.receiver('Kitchen TV', relay, GUESTS)
    const screen = await Screen.start(world)
    const { browser } = await screen.pattern(true)
    screen.run('app', [APP, ...(await settings(world, relay)), '--hidden', (await tv.status()).pairing.url!, '--share', 'screen'], { RUST_LOG: 'info,contrail_sender=debug' })
    await tv.waitFor('the picture', ({ cast }) => cast.state === 'playing', 30_000)
    await Bun.sleep(8000)
    if (SHOTS) await screen.shot(join(SHOTS, '0-pattern.png'))
    const seen = measure(readFrames(tv.frames))
    await browser.close()
    expect(seen.frames > 100, `only ${seen.frames} pictures came out of the decoder`)
    expect(seen.unreadable <= seen.frames * 0.05, `${seen.unreadable} of ${seen.frames} pictures were damaged`)
    expect(seen.width === 1280 && seen.height === 720, `the picture is ${seen.width} by ${seen.height}`)
    expect(seen.median < LATENCY_LIMIT, `the picture is ${seen.median} ms late`)
    return `${seen.width}x${seen.height} at ${seen.fps} fps, ${seen.median} ms from drawn in a browser to decoded (95%: ${seen.p95} ms)`
  },

  async 'by hand: a code, a yes, a screen, a pause, a stop'({ world, relay }) {
    const tv = await world.receiver('Kitchen TV', relay)
    const screen = await Screen.start(world, { size: '1600x1000' })
    const view = await WebView.open(screen, APP, await settings(world, relay))
    await view.reads(/Type the code on the display|Displays on this network/)
    await shot(view, '1-code')
    // Sent as soon as it is whole, as somebody types it.
    await view.type('#code', (await tv.status()).pairing.code!.toLowerCase())
    await view.reads(/Share to Kitchen TV|Share to this display/)
    await shot(view, '2-ready')
    expect((await tv.status()).approval === null, 'the display asked before anyone pressed Share')
    await view.click('Share this screen')
    await view.reads(/Say yes on Kitchen TV|Type the number on Kitchen TV/)
    await shot(view, '3-approve')
    await tv.approve()
    await view.reads(/Your screen is on Kitchen TV/)
    await shot(view, '4-mirror')
    await tv.waitFor('the picture', ({ cast }) => cast.state === 'playing')
    await until('pictures', () => readFrames(tv.frames).length > 20)
    await view.click('Pause')
    await view.reads(/Paused on Kitchen TV/)
    await view.click('Resume')
    await view.reads(/Your screen is on Kitchen TV/)
    // The keys work whichever window has the keyboard.
    await screen.keys('ctrl+alt+s')
    await tv.waitFor('the home screen', ({ showing }) => showing === 'home')
    await view.reads(/Share to Kitchen TV/)
    await view.click('Back')
    await view.reads(/Your displays/)
    await shot(view, '5-displays')
    await view.close()
  },

  async 'one window, and only that'({ world, relay }) {
    const tv = await world.receiver('Office', relay, GUESTS)
    const screen = await Screen.start(world, { size: '1900x1000' })
    const { browser } = await screen.pattern(false)
    const view = await WebView.open(screen, APP, [...(await settings(world, relay)), (await tv.status()).pairing.url!])
    await view.reads(/Share to Office/)
    await view.click('Share a window')
    await view.reads(/Which window/)
    await shot(view, '6-windows')
    await view.click('Contrail test pattern')
    await view.reads(/Your window is on Office/)
    await Bun.sleep(4000)
    await shot(view, '7-window')
    const frames = readFrames(tv.frames)
    const seen = frames.at(-1)!
    expect(seen.width >= 1200 && seen.width <= 1300, `the picture is ${seen.width} by ${seen.height}`)
    // Whoever closes the window has stopped sharing it.
    await browser.close()
    await tv.waitFor('the home screen', ({ showing }) => showing === 'home', 20_000)
    await view.reads(/Share to Office|closed/)
    await view.close()
  },

  async 'a part of the screen, drawn with the mouse'({ world, relay }) {
    const tv = await world.receiver('Studio', relay, GUESTS)
    const screen = await Screen.start(world, { size: '1600x900' })
    const view = await WebView.open(screen, APP, [...(await settings(world, relay)), (await tv.status()).pairing.url!])
    await view.reads(/Share to Studio/)
    await view.click('Share part of the screen')
    await until('something to draw on', async () => (await screen.windows('Draw a rectangle')).length > 0)
    await Bun.sleep(1500)
    if (SHOTS) await screen.shot(join(SHOTS, '8-region.png'))
    await screen.mouse([200, 150], [1000, 600])
    await Bun.sleep(400)
    if (SHOTS) await screen.shot(join(SHOTS, '9-region-drawn.png'))
    await screen.keys('Return')
    await view.reads(/Part of your screen is on Studio/)
    await until('pictures', () => readFrames(tv.frames).length > 5)
    const seen = readFrames(tv.frames).at(-1)!
    expect(Math.abs(seen.width - 800) <= 4 && Math.abs(seen.height - 450) <= 4, `the picture is ${seen.width} by ${seen.height}`)
    await shot(view, '10-part')
    await view.close()
  },

  async 'a second start hands its file to the first'({ world, relay, media }) {
    const tv = await world.receiver('Den', relay, GUESTS)
    const screen = await Screen.start(world)
    // Without folders of its own it is the one app of this person.
    const config = join(screen.env['HOME']!, '.config/contrail')
    mkdirSync(config, { recursive: true })
    await Bun.write(join(config, 'desktop.json'), JSON.stringify({ name: 'Sam’s laptop', relay: relay.host }))
    const first = screen.run('app', [APP, (await tv.status()).pairing.url!])
    await until('the window', async () => (await screen.windows('Contrail')).length > 0, 30_000)
    await Bun.sleep(1500)
    const second = screen.run('second', [APP, `${media.folder}/film.mp4`])
    expect((await second.exited) === 0, 'the second one failed')
    await tv.waitFor('the film', ({ cast }) => cast.state === 'playing' && cast.media?.title === 'film', 20_000)
    await screen.run('stop', [APP, '--stop']).exited
    await tv.waitFor('the home screen', ({ showing }) => showing === 'home')
    await screen.run('quit', [APP, '--quit']).exited
    expect((await Promise.race([first.exited, Bun.sleep(8000)])) === 0, 'it did not quit')
  },
}

if (!existsSync(APP)) throw new Error(`There is no app at ${APP}. Build it first`)
const wanted = process.argv[2]?.toLowerCase()
const chosen = Object.entries(tests).filter(([name]) => !wanted || name.toLowerCase().includes(wanted))
if (!chosen.length) throw new Error(`No test has "${wanted}" in its name`)
const shared = new World()
const media = await serveMedia(join(shared.folder, 'media'))
let failures = 0
let skipped = 0
for (const [name, test] of chosen) {
  const world = new World()
  const started = performance.now()
  let failed = false
  try {
    const note = await test({ world, relay: await world.relay(), media })
    console.log(`ok    ${name} (${Math.round(performance.now() - started)} ms)${note ? `\n      ${note}` : ''}`)
  } catch (error) {
    if (error instanceof NotRun && !process.env['CI']) {
      skipped++
      console.log(`skip  ${name}: ${error.message}`)
    } else {
      failed = true
      failures++
      console.log(`FAIL  ${name}\n      ${error instanceof Error ? error.message : error}\n${world.logs(40)}`)
    }
  }
  await world.close(failed || Boolean(process.env['KEEP']))
}
media.close()
await shared.close(false)
console.log(failures ? `${failures} of ${chosen.length} failed` : `${chosen.length - skipped} passed${skipped ? `, ${skipped} not run` : ''}`)
process.exit(failures ? 1 : 0)
