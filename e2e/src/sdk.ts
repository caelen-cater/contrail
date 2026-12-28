/**
 * The pages in sdk/js/examples, as somebody else's site would have them: another origin than the relay, the package
 * that is published, a relay and a receiver.
 *
 *   node sdk/js/scripts/build.mjs && bun e2e/src/sdk.ts [filter]
 */
import { $ } from 'bun'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright'
import { complaints, Person, startBrowser } from './browser.ts'
import { serveMedia } from './media.ts'
import { type Receiver, type Relay, ROOT, until, World } from './world.ts'

const SDK = join(ROOT, 'sdk/js')
const FILM_IN_THE_EXAMPLES = 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4'
if (!existsSync(join(SDK, 'dist/button.js'))) throw new Error('Run node sdk/js/scripts/build.mjs first')

interface Stage {
  world: World
  relay: Relay
  browser: Browser
  /** Where the examples are, with this relay and a film from here in them. */
  site: string
}

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

const code = (receiver: Receiver) => until('a code', async () => (await receiver.status()).pairing.code)
const press = (page: Page, name: string) => page.locator('contrail-button').getByRole('button', { name, exact: true }).click()
const state = (page: Page, wanted: string) => page.waitForSelector(`contrail-button[state="${wanted}"]`, { timeout: 15_000 })

const tests: Record<string, (stage: Stage) => Promise<string | void>> = {
  async 'three lines of code put a film on a display'({ world, relay, browser, site }) {
    const receiver = await world.receiver('Kitchen TV', relay)
    const { page, problems } = await Person.arrive(browser)
    await page.goto(`${site}/film.html`)
    await page.getByLabel('Code on the display').fill(await code(receiver))
    await page.getByRole('button').click()
    await receiver.approve()
    await receiver.waitFor('the film', ({ cast }) => cast.state === 'playing' && cast.media?.title === 'Flower')
    await page.getByText('It is on Kitchen TV.').waitFor()
    // It goes on without the page.
    await page.close()
    const { cast } = await receiver.status()
    await receiver.waitFor('the film to go on', status => status.cast.state === 'playing' && status.cast.media!.position > cast.media!.position + 1000)
    expect(problems.length === 0, `the page had problems: ${problems.join('; ')}`)
  },

  async 'a film that the display cannot open is said to have failed'({ world, relay, browser, site }) {
    const receiver = await world.receiver('Porch', relay, '[policy]\napproval = "open"\n')
    const { page } = await Person.arrive(browser)
    await page.goto(`${site}/film.html?film=lost.webm`)
    await page.getByLabel('Code on the display').fill(await code(receiver))
    await page.getByRole('button').click()
    await page.getByText('That did not work: load_failed.').waitFor()
  },

  async 'one tag does the same, and is a remote control after it'({ world, relay, browser, site }) {
    const receiver = await world.receiver('Den', relay)
    const { page, problems } = await Person.arrive(browser)
    await page.goto(`${site}/button.html`)
    await press(page, 'Send to Contrail')
    await page.keyboard.type((await code(receiver)).toLowerCase())
    await receiver.approve()
    await receiver.waitFor('the film', ({ cast }) => cast.state === 'playing' && cast.media?.title === 'Flower')
    await press(page, 'Pause')
    await receiver.waitFor('a pause', ({ cast }) => cast.state === 'paused')
    await press(page, 'Forward 10 seconds')
    const { cast } = await receiver.waitFor('a jump of ten seconds', status => (status.cast.media?.position ?? 0) >= 10_000)

    // A page that is loaded again finds its film where it was.
    await page.reload()
    await press(page, 'Send to Contrail')
    await press(page, 'Den')
    await state(page, 'casting')
    const after = (await receiver.status()).cast
    expect(after.session!.sid === cast.session!.sid && after.state === 'paused', 'the film was started again')
    await press(page, 'Play')
    await receiver.waitFor('playing again', status => status.cast.state === 'playing')
    await press(page, 'Stop')
    await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
    await state(page, 'idle')
    expect(problems.length === 0, `the page had problems: ${problems.join('; ')}`)
  },

  async 'the button says that the display was switched off, and finds it again'({ world, relay, browser, site }) {
    const receiver = await world.receiver('Attic', relay)
    const { page } = await Person.arrive(browser)
    await page.goto(`${site}/button.html`)
    await press(page, 'Send to Contrail')
    await page.keyboard.type(await code(receiver))
    await receiver.approve()
    await receiver.waitFor('the film', ({ cast }) => cast.state === 'playing')
    await state(page, 'casting')
    await world.switchOff('Attic')
    await page.getByRole('heading', { name: 'Attic was switched off' }).waitFor({ timeout: 5000 })
    const back = await world.receiver('Attic', relay)
    await press(page, 'Try again')
    await back.waitFor('the film again', ({ cast }) => cast.state === 'playing')
  },

  async 'a browser without WebRTC sends an address all the same'({ world, relay, browser, site }) {
    const receiver = await world.receiver('Hall', relay, '[policy]\napproval = "open"\n')
    const { page, problems } = await Person.arrive(browser)
    await page.addInitScript(() => Reflect.deleteProperty(globalThis, 'RTCPeerConnection'))
    await page.goto(`${site}/button.html`)
    await press(page, 'Send to Contrail')
    await page.keyboard.type(await code(receiver))
    await receiver.waitFor('the film', ({ cast }) => cast.state === 'playing' && cast.media?.title === 'Flower')
    await press(page, 'Stop')
    await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
    expect(problems.length === 0, `the page had problems: ${problems.join('; ')}`)
  },

  async 'a page that goes away takes its picture with it, and is told before that when something is over'({ world, relay, browser, site }) {
    const receiver = await world.receiver('Loft', relay, '[policy]\napproval = "open"\n')
    const { page } = await Person.arrive(browser)
    await page.goto(`${site}/film.html`)
    await page.evaluate(async ({ relay, code, film }) => {
      const { Contrail } = await import(`${location.origin}/dist/index.js`) as { Contrail: new (options: object) => any }
      const contrail = new Contrail({ relay })
      const session = await contrail.connect(await contrail.pairCode(code))
      const heard: unknown[] = []
      session.on('mine', (mine: { mode: string } | null) => heard.push(mine && mine.mode))
      session.on('end', ({ reason }: { reason: string }) => heard.push(reason))
      Object.assign(globalThis, { session, heard })
      await session.castFile(new File([await (await fetch(film)).blob()], 'film.webm', { type: 'video/webm' }))
    }, { relay: relay.host, code: await code(receiver), film: `${media.origin}/film.webm` })
    await receiver.waitFor('the file', ({ cast }) => cast.session?.mode === 'file' && cast.state === 'playing')
    const after = await page.evaluate(async () => {
      const { session, heard } = globalThis as unknown as { session: any; heard: unknown[] }
      const refused = await session.castFile(new File(['Milk, bread'], 'notes.txt', { type: 'text/plain' })).then(() => 'fine', (error: { reason: string }) => error.reason)
      await new Promise(resolve => setTimeout(resolve, 1000))
      return JSON.stringify([refused, session.mine, heard])
    })
    expect(after === '["format",null,["file",null,"replaced"]]', `the page heard ${after}`)

    await page.evaluate(async () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 360 })
      const drawn = canvas.getContext('2d')!
      setInterval(() => {
        drawn.fillStyle = `hsl(${performance.now() / 20 % 360} 80% 50%)`
        drawn.fillRect(0, 0, 640, 360)
      }, 50)
      await (globalThis as unknown as { session: any }).session.mirror(canvas.captureStream(15))
    })
    await receiver.waitFor('the picture', ({ cast }) => cast.session?.mode === 'mirror' && cast.state === 'playing')
    const left = performance.now()
    await page.goto(`${site}/button.html`)
    await receiver.waitFor('the home screen, at once', ({ showing }) => showing === 'home', 3000)
    return `home ${Math.round(performance.now() - left)} ms after the page began to go`
  },

  async 'a player on the page hands its film over, follows it and controls it'({ world, relay, browser, site }) {
    const receiver = await world.receiver('Studio', relay, '[policy]\napproval = "open"\n')
    const { page } = await Person.arrive(browser)
    await page.goto(`${site}/player.html`)
    const film = page.locator('video')
    await film.evaluate(async (video: HTMLVideoElement) => {
      video.currentTime = 20
      await video.play()
    })
    await press(page, 'Send to Contrail')
    await page.keyboard.type(await code(receiver))
    const { cast } = await receiver.waitFor('the film', status => status.cast.state === 'playing')
    expect(cast.media!.position >= 20_000, `the display starts at ${cast.media!.position}`)
    await until('the page to play along', () => film.evaluate((video: HTMLVideoElement) => !video.paused && video.muted))
    await Bun.sleep(3000)
    // The local API only says where the film was at the last change. The session counts on from there.
    const apart = await page.evaluate(() => {
      const { session } = document.querySelector('contrail-button') as unknown as { session: { position: number } }
      return Math.round(Math.abs(document.querySelector('video')!.currentTime * 1000 - session.position))
    })
    expect(apart < 1600, `they are ${apart} ms apart`)
    await film.evaluate((video: HTMLVideoElement) => { video.currentTime = 5 })
    await receiver.waitFor('the jump', status => Math.abs(status.cast.media!.position - 5000) < 2000)
    await film.evaluate((video: HTMLVideoElement) => video.pause())
    await receiver.waitFor('a pause', status => status.cast.state === 'paused')
    await receiver.end()
    await state(page, 'idle')
    await page.getByText('Someone stopped it on Studio.').waitFor()
    return `${apart} ms between the page and the display`
  },
}

const shared = new World()
// Making the films takes longer than the tests. `E2E_MEDIA` names a folder that keeps them.
const media = await serveMedia(process.env['E2E_MEDIA'] ?? `${shared.folder}/media`)
// The Chromium that Playwright brings plays no H.264.
if (!existsSync(join(media.folder, 'film.webm'))) await $`ffmpeg -loglevel error -y -i ${media.folder}/film.mp4 -vf scale=640:-2 -c:v libvpx -deadline realtime -cpu-used 8 -b:v 1M -g 30 -c:a libopus ${media.folder}/film.webm`

const wanted = process.argv[2]?.toLowerCase()
let failures = 0
for (const [name, test] of Object.entries(tests).filter(([name]) => !wanted || name.toLowerCase().includes(wanted))) {
  const world = new World()
  const browser = await startBrowser()
  const relay = await world.relay()
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const { pathname, searchParams } = new URL(request.url)
      if (pathname === '/favicon.ico') return new Response(null, { status: 204 })
      const file = Bun.file(join(SDK, pathname))
      if (!(await file.exists())) return new Response('Not here', { status: 404 })
      if (!pathname.endsWith('.html')) return new Response(file)
      const page = (await file.text())
        .replaceAll(FILM_IN_THE_EXAMPLES, `${media.origin}/${searchParams.get('film') ?? 'film.webm'}`)
        .replaceAll('new Contrail()', `new Contrail({ relay: '${relay.host}' })`)
        .replaceAll('<contrail-button ', `<contrail-button relay="${relay.host}" `)
      return new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8' } })
    },
  })
  const started = performance.now()
  let failed = false
  try {
    const note = await test({ world, relay, browser, site: `http://127.0.0.1:${server.port}/examples` })
    console.log(`ok    ${name} (${Math.round(performance.now() - started)} ms)${note ? `\n      ${note}` : ''}`)
  } catch (error) {
    failed = true
    failures++
    console.log(`FAIL  ${name}\n      ${error instanceof Error ? error.message : error}\n${complaints(browser)}${world.logs()}`)
  }
  await browser.close()
  void server.stop(true)
  await world.close(failed || Boolean(process.env['KEEP']))
}
media.close()
await shared.close(false)
process.exit(failures ? 1 : 0)
