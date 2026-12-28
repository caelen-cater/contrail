/**
 * The browser extension in Chromium, on a desktop that nobody sees, against a relay and a receiver.
 *
 *   node apps/extension/scripts/build.mjs && bun e2e/src/extension.ts [filter]
 */
import { $ } from 'bun'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type BrowserContext, type Page } from 'playwright'
import { measure, readFrames } from './frames.ts'
import { Inspector } from './inspector.ts'
import { serveMedia, type MediaServer } from './media.ts'
import { Screen } from './screen.ts'
import { type Receiver, type Relay, ROOT, until, World } from './world.ts'

/** As much of it as is used here, inside the extension's own documents. */
declare const chrome: {
  storage: { local: { set(values: Record<string, unknown>): Promise<void> } }
}

const BUILT = join(ROOT, 'apps/extension/dist/chrome')
if (!existsSync(join(BUILT, 'manifest.json'))) throw new Error('Run node apps/extension/scripts/build.mjs first')
const PATTERN = `file://${ROOT}e2e/pages/pattern.html`
const LATENCY_LIMIT = Number(process.env['LATENCY_LIMIT'] ?? 250)
const GUESTS = '[policy]\napproval = "open"\n'

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

/** Lets the test listen to the hidden document: what it sends, and what it plays on this computer. */
const EAR = `
const Real = RTCPeerConnection
globalThis.peers = []
globalThis.RTCPeerConnection = class extends Real { constructor(...given) { super(...given); peers.push(this) } }
const { connect } = AudioNode.prototype
AudioNode.prototype.connect = function (to, ...rest) {
  if (to === this.context.destination) {
    globalThis.ear = this.context.createAnalyser()
    connect.call(this, ear)
  }
  return connect.call(this, to, ...rest)
}
globalThis.loudness = () => {
  const wave = new Float32Array(ear.fftSize)
  ear.getFloatTimeDomainData(wave)
  return Math.max(...wave.map(Math.abs))
}
globalThis.sentSound = async () => {
  const stats = [...(await peers.at(-1).getStats()).values()]
  const source = stats.find(({ type, kind }) => type === 'media-source' && kind === 'audio')
  const sent = stats.find(({ type, kind }) => type === 'outbound-rtp' && kind === 'audio')
  return { energy: source?.totalAudioEnergy ?? 0, packets: sent?.packetsSent ?? 0 }
}
`

/** Somebody with the extension in their browser. */
class User {
  static readonly all: User[] = []
  readonly context: BrowserContext
  readonly inspector: Inspector
  readonly #id: string
  readonly #port: number

  private constructor(context: BrowserContext, id: string, inspector: Inspector, port: number) {
    this.context = context
    this.inspector = inspector
    this.#id = id
    this.#port = port
    User.all.push(this)
  }

  /** `asked`: has said yes to sending tabs before. Otherwise the browser's own question comes up. */
  static async arrive(world: World, screen: Screen, relay: Relay, { asked = true, name = 'user' } = {}): Promise<User> {
    const folder = join(world.folder, `${name}-extension`)
    if (!existsSync(folder)) {
      cpSync(BUILT, folder, { recursive: true })
      const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'))
      if (asked) manifest.permissions.push(...manifest.optional_permissions.splice(0))
      writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifest))
      writeFileSync(join(folder, 'ear.js'), EAR)
      writeFileSync(join(folder, 'offscreen.html'), readFileSync(join(folder, 'offscreen.html'), 'utf8').replace('<script', '<script src="ear.js"></script>\n<script'))
    }
    const profile = join(world.folder, `${name}-profile`)
    if (!existsSync(profile)) {
      mkdirSync(join(profile, 'Default'), { recursive: true })
      // Without it, an extension from a folder is gone once it has started itself again.
      writeFileSync(join(profile, 'Default/Preferences'), JSON.stringify({ extensions: { ui: { developer_mode: true } } }))
    }
    const port = 20_000 + Math.floor(Math.random() * 20_000)
    const context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: false, viewport: null, env: screen.env,
      args: [
        `--disable-extensions-except=${folder}`, `--load-extension=${folder}`, '--enable-unsafe-extension-debugging', `--remote-debugging-port=${port}`, '--no-proxy-server', '--no-sandbox', '--disable-gpu',
        '--window-position=0,0', '--window-size=1280,720', '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required',
      ],
      ignoreDefaultArgs: ['--enable-automation', '--mute-audio'],
    })
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
    await worker.evaluate(host => chrome.storage.local.set({ 'contrail.site': host }), relay.host)
    return new User(context, new URL(worker.url()).host, await Inspector.open(port), port)
  }

  async open(address: string): Promise<Page> {
    const page = await this.context.newPage()
    await page.goto(address)
    await page.bringToFront()
    return page
  }

  /** Presses the icon in the toolbar while `page` is in front. */
  async press(page: Page): Promise<Page> {
    await page.bringToFront()
    const tab = await until('the tab', async () => (await this.inspector.targets([{ type: 'tab' }])).find(({ url }) => url === page.url()))
    await this.inspector.send('Extensions.triggerAction', { id: this.#id, targetId: tab.targetId })
    return this.popup()
  }

  /** The popup that is open, or is about to be. */
  async popup(): Promise<Page> {
    await until('the popup', async () => (await this.inspector.targets()).some(({ url }) => url.endsWith('/popup.html')))
    // The first connection of Playwright leaves popups out. A new one finds them.
    const again = await chromium.connectOverCDP(`http://127.0.0.1:${this.#port}`)
    const popup = await until('the popup', () => again.contexts().flatMap(context => context.pages()).find(page => page.url().endsWith('/popup.html')))
    await popup.getByRole('heading', { level: 1 }).waitFor()
    return popup
  }

  async hasPopup(): Promise<boolean> {
    return (await this.inspector.targets()).some(({ url }) => url.endsWith('/popup.html'))
  }

  async type(popup: Page, receiver: Receiver): Promise<void> {
    const code = await until('a code', async () => (await receiver.status()).pairing.code)
    await popup.getByLabel('Code on').fill('')
    await popup.keyboard.type(code.toLowerCase(), { delay: 30 })
  }

  async leave(): Promise<void> {
    User.all.splice(User.all.indexOf(this), 1)
    this.inspector.close()
    await this.context.close()
  }
}

const reads = (popup: Page, title: string) => popup.getByRole('heading', { level: 1, name: title }).waitFor({ timeout: 15_000 })
const click = (popup: Page, name: string) => popup.getByRole('button', { name, exact: true }).click()
const choose = (popup: Page, name: string) => popup.getByRole('radio', { name }).click()

interface Stage {
  world: World
  relay: Relay
  media: MediaServer
  screen: Screen
}

/** What came out of the decoder has to be the pattern, whole and on time. */
async function check(receiver: Receiver, seconds = 5): Promise<string> {
  const before = readFrames(receiver.frames).length
  await Bun.sleep(seconds * 1000)
  const seen = measure(readFrames(receiver.frames).slice(before))
  expect(seen.frames > seconds * 12, `only ${seen.frames} pictures came out of the decoder in ${seconds} seconds`)
  expect(seen.unreadable <= seen.frames * 0.02, `${seen.unreadable} of ${seen.frames} pictures were not the pattern`)
  expect(seen.median < LATENCY_LIMIT, `the picture is ${seen.median} ms late`)
  return `${seen.width}x${seen.height} at ${seen.fps} fps, ${seen.median} ms from drawn to decoded`
}


const tests: Record<string, (stage: Stage) => Promise<string | void>> = {
  async 'a tab with its sound, from the first question to stop'({ world, relay, screen }) {
    const receiver = await world.receiver('Kitchen TV', relay)
    const user = await User.arrive(world, screen, relay, { asked: false })
    const page = await user.open(PATTERN)
    await page.evaluate(() => {
      const context = new AudioContext()
      const tone = new OscillatorNode(context, { frequency: 440 })
      tone.connect(context.destination)
      tone.start()
    })
    let popup = await user.press(page)
    await reads(popup, 'Your browser asks once')
    await click(popup, 'Go on')
    await Bun.sleep(1000)
    // The browser's own question, with "Deny" first.
    await screen.keys('Tab')
    await screen.keys('Return')
    await Bun.sleep(1500)
    popup = await user.press(page)
    await reads(popup, 'Type the code on the display')
    await user.type(popup, receiver)
    await until('the question', async () => (await receiver.status()).approval)
    expect(await user.hasPopup(), 'the popup is gone before the display has let anybody in')
    await receiver.approve()
    await receiver.waitFor('the tab', ({ cast }) => cast.session?.mode === 'mirror' && cast.state === 'playing')
    const picture = await check(receiver)
    const sent = await user.inspector.evaluate<{ energy: number; packets: number }>('offscreen.html', 'sentSound()')
    expect(sent.energy > 0.01 && sent.packets > 100, `the sound of the tab is not sent: ${JSON.stringify(sent)}`)
    const loudness = () => user.inspector.evaluate<number>('offscreen.html', 'loudness()')
    expect((await loudness()) > 0.1, 'the tab has gone silent on this computer')

    popup = await user.press(page)
    await reads(popup, 'Your tab is on Kitchen TV')
    await until('a small picture of it', () => popup.locator('.tv-picture').evaluate((image: HTMLImageElement) => image.src.startsWith('data:image/jpeg')))
    await popup.getByLabel('Play the sound here too').click()
    await until('silence here', async () => (await loudness()) === 0)
    await click(popup, 'Pause')
    await reads(popup, 'Paused on Kitchen TV')
    await Bun.sleep(700)
    const held = readFrames(receiver.frames).length
    await Bun.sleep(1200)
    expect(readFrames(receiver.frames).length <= held + 2, 'pictures still arrive')
    await click(popup, 'Resume')
    await until('pictures again', () => readFrames(receiver.frames).length > held + 20)
    await click(popup, 'Stop')
    await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
    await reads(popup, 'Send this tab to')
    await popup.getByRole('button', { name: 'Kitchen TV' }).waitFor()
    return picture
  },

  async 'a tab goes to a display that knows this browser with one press, and another tab after it'({ world, relay, media, screen }) {
    const receiver = await world.receiver('Studio', relay)
    const user = await User.arrive(world, screen, relay)
    const plain = await user.open(`${media.origin}/links.html`)
    const page = await user.open(PATTERN)
    let popup = await user.press(plain)
    await user.type(popup, receiver)
    await receiver.approve()
    const { cast } = await receiver.waitFor('the first tab', status => status.cast.state === 'playing')
    popup = await user.press(page)
    await click(popup, 'Send this tab instead')
    await receiver.waitFor('the second tab', status => status.cast.state === 'playing' && status.cast.session!.sid !== cast.session!.sid)
    const picture = await check(receiver)
    popup = await user.press(page)
    await click(popup, 'Stop')
    await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
    const pressed = performance.now()
    await click(popup, 'Studio')
    await receiver.waitFor('the tab again', status => status.cast.state === 'playing')
    const took = Math.round(performance.now() - pressed)
    // It stays when the tab goes to another page, and ends with the tab.
    await page.goto(`${media.origin}/links.html`)
    await Bun.sleep(1000)
    expect((await receiver.status()).cast.state === 'playing', 'it ended when the tab went to another page')
    await page.close()
    await receiver.waitFor('the home screen again', ({ showing }) => showing === 'home')
    return `${picture}. Up ${took} ms after the press`
  },

  async 'the whole screen, chosen in the browser\'s picker'({ world, relay, screen }) {
    const receiver = await world.receiver('Hall', relay, GUESTS)
    const user = await User.arrive(world, screen, relay)
    const page = await user.open(PATTERN)
    let popup = await user.press(page)
    await choose(popup, 'Screen')
    await user.type(popup, receiver)
    const picker = await until('the picker', async () => (await screen.windows('Choose what to share with Contrail'))[0])
    await Bun.sleep(1500)
    await screen.shot(join(world.folder, 'picker.png'))
    // It opens with the whole screens, of which there is one.
    await $`xdotool windowactivate --sync ${picker} mousemove --window ${picker} 170 150 click 1`.env(screen.env).quiet().nothrow()
    await Bun.sleep(500)
    await screen.shot(join(world.folder, 'picker-chosen.png'))
    await screen.keys('Return')
    await receiver.waitFor('the screen', ({ cast }) => cast.session?.mode === 'mirror' && cast.state === 'playing')
    // The pattern has to fill the screen, or its marks are not where they are looked for.
    await page.evaluate(() => document.documentElement.requestFullscreen()).catch(() => {})
    await user.inspector.send('Browser.setWindowBounds', {
      windowId: (await user.inspector.send<{ windowId: number }>('Browser.getWindowForTarget', { targetId: (await user.inspector.targets()).find(({ url }) => url === PATTERN)!.targetId })).windowId,
      bounds: { windowState: 'fullscreen' },
    })
    await until('the pattern to fill the screen', () => page.evaluate(() => innerHeight === window.screen.height))
    await Bun.sleep(2500)
    const picture = await check(receiver)
    await receiver.end()
    await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
    return picture
  },

  async 'the video on a page, from where it is, and back'({ world, relay, media, screen }) {
    const receiver = await world.receiver('Den', relay)
    const user = await User.arrive(world, screen, relay)
    const page = await user.open(`${media.origin}/page.html`)
    const film = page.locator('video')
    await film.evaluate(async (video: HTMLVideoElement) => {
      video.currentTime = 20
      await video.play()
    })
    let popup = await user.press(page)
    await choose(popup, 'Video')
    await reads(popup, 'Type the code on the display')
    await user.type(popup, receiver)
    await receiver.approve()
    const { cast } = await receiver.waitFor('the film', status => status.cast.state === 'playing' && status.cast.media?.title === 'A film on a page')
    expect(cast.media!.position >= 20_000 && cast.session!.mode === 'url', `it starts at ${cast.media!.position}`)
    await until('the page to stop its player', () => film.evaluate((video: HTMLVideoElement) => video.paused))
    await until('pictures', () => readFrames(receiver.frames).length > 60)
    const { width, height, pixels } = readFrames(receiver.frames).at(-1)!
    expect(width === 640 && height === 360 && new Set(pixels).size > 40, `the display decodes ${width}x${height} with ${new Set(pixels).size} greys`)
    await reads(popup, 'Playing on Den')
    await click(popup, 'Pause')
    await receiver.waitFor('a pause', status => status.cast.state === 'paused')
    await popup.getByRole('button', { name: 'Forward 10 seconds' }).click()
    await receiver.waitFor('a jump', status => status.cast.media!.position >= 30_000)

    // The browser goes. The film does not, and the browser finds it again.
    await click(popup, 'Play')
    await receiver.waitFor('playing', status => status.cast.state === 'playing')
    await user.leave()
    await Bun.sleep(1000)
    expect((await receiver.status()).cast.state === 'playing', 'the film stopped with the browser')
    const back = await User.arrive(world, screen, relay)
    popup = await back.press(await back.open(`${media.origin}/page.html`))
    await reads(popup, 'Playing on Den')
    await click(popup, 'Stop')
    await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
  },

  async 'stopping a video puts the page where the display was'({ world, relay, media, screen }) {
    const receiver = await world.receiver('Attic', relay, GUESTS)
    const user = await User.arrive(world, screen, relay)
    const page = await user.open(`${media.origin}/page.html`)
    const place = () => page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime)
    const popup = await user.press(page)
    await choose(popup, 'Video')
    await user.type(popup, receiver)
    await reads(popup, 'Playing on Attic')
    await popup.getByRole('button', { name: 'Forward 10 seconds' }).click()
    await receiver.waitFor('a jump', status => status.cast.media!.position >= 10_000)
    await click(popup, 'Stop')
    await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
    await until('the page to follow', async () => (await place()) >= 10)
    await reads(popup, 'Send this video to')
  },

  async 'a link, with the right mouse button'({ world, relay, media, screen }) {
    const receiver = await world.receiver('Porch', relay, GUESTS)
    const user = await User.arrive(world, screen, relay)
    const page = await user.open(`${media.origin}/links.html`)
    const inside = await page.evaluate(() => {
      const { left, top } = document.querySelector('a')!.getBoundingClientRect()
      return { x: screenX + (outerWidth - innerWidth) / 2 + left + 20, y: screenY + outerHeight - innerHeight + top + 10 }
    })
    await $`xdotool mousemove --sync ${Math.round(inside.x)} ${Math.round(inside.y)} click 3`.env(screen.env).quiet()
    await Bun.sleep(800)
    await screen.shot(join(world.folder, 'menu.png'))
    // Extensions come right before "Inspect", which is the last one.
    await screen.keys('Up', 'Up')
    await Bun.sleep(200)
    await screen.shot(join(world.folder, 'menu-chosen.png'))
    await screen.keys('Return')
    const popup = await user.popup()
    expect((await popup.getByRole('radio', { name: 'Link' }).getAttribute('aria-checked')) === 'true', 'the link is not chosen')
    await user.type(popup, receiver)
    const { cast } = await receiver.waitFor('the film', status => status.cast.state === 'playing')
    expect(cast.media?.title === 'film' && cast.session!.mode === 'url', `it plays ${JSON.stringify(cast.media)}`)
    await until('pictures', () => readFrames(receiver.frames).length > 30)
    await reads(popup, 'Playing on Porch')
    await click(popup, 'Stop')
    await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
  },
}

const shared = new World()
// Making the films takes longer than the tests. `E2E_MEDIA` names a folder that keeps them.
const media = await serveMedia(process.env['E2E_MEDIA'] ?? `${shared.folder}/media`)
// The Chromium that Playwright brings plays no H.264.
if (!existsSync(join(media.folder, 'film.webm'))) await $`ffmpeg -loglevel error -y -i ${media.folder}/film.mp4 -vf scale=640:-2 -c:v libvpx -deadline realtime -cpu-used 8 -b:v 1M -g 30 -c:a libopus ${media.folder}/film.webm`
writeFileSync(join(media.folder, 'page.html'), '<!doctype html><title>A film on a page</title><video src="film.webm" width="640" height="360" muted controls></video>')
writeFileSync(join(media.folder, 'links.html'), '<!doctype html><title>Links</title><p><a href="film.webm">Here is a film</a></p>')

const wanted = process.argv[2]?.toLowerCase()
let failures = 0
for (const [name, test] of Object.entries(tests).filter(([name]) => !wanted || name.toLowerCase().includes(wanted))) {
  const world = new World()
  const screen = await Screen.start(world)
  const relay = await world.relay()
  const started = performance.now()
  let failed = false
  try {
    const note = await test({ world, relay, media, screen })
    console.log(`ok    ${name} (${Math.round(performance.now() - started)} ms)${note ? `\n      ${note}` : ''}`)
  } catch (error) {
    failed = true
    failures++
    await screen.shot(join(world.folder, 'failed.png'))
    console.log(`FAIL  ${name}\n      ${error instanceof Error ? error.message : error}\n${world.logs()}`)
  }
  await Promise.all([...User.all].map(user => user.leave().catch(() => {})))
  await world.close(failed || Boolean(process.env['KEEP']))
}
media.close()
await shared.close(false)
process.exit(failures ? 1 : 0)
