/**
 * The browser extension in Chromium, on a desktop that nobody sees, against a relay and a receiver.
 *
 *   node apps/extension/scripts/build.mjs && bun e2e/src/extension.ts [filter]
 */
import { $ } from 'bun'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { choose, click, reads, User } from './extension-user.ts'
import { measure, readFrames } from './frames.ts'
import { serveMedia, type MediaServer } from './media.ts'
import { untilPattern } from './pattern.ts'
import { Screen } from './screen.ts'
import { type Receiver, type Relay, ROOT, until, World } from './world.ts'

const PATTERN = `file://${ROOT}e2e/pages/pattern.html`
const LATENCY_LIMIT = Number(process.env['LATENCY_LIMIT'] ?? 250)
const GUESTS = '[policy]\napproval = "open"\n'

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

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
    await page.mouse.click(640, 600)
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
    await reads(popup, 'Enter the code on your display')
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
    // It stays when the tab goes to another page, and ends with the tab, or with the browser.
    await page.goto(`${media.origin}/links.html`)
    await Bun.sleep(1000)
    expect((await receiver.status()).cast.state === 'playing', 'it ended when the tab went to another page')
    await page.close()
    await receiver.waitFor('the home screen again', ({ showing }) => showing === 'home')
    popup = await user.press(plain)
    await click(popup, 'Studio')
    await receiver.waitFor('one more tab', status => status.cast.state === 'playing')
    await user.leave()
    await receiver.waitFor('the home screen, at once', ({ showing }) => showing === 'home', 3000)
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
    await untilPattern(receiver.frames)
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
    await reads(popup, 'Enter the code on your display')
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

  async 'a popup that was closed on a message leaves the next one able to send'({ world, relay, media, screen }) {
    const receiver = await world.receiver('Pantry', relay)
    const user = await User.arrive(world, screen, relay)
    const page = await user.open(`${media.origin}/page.html`)
    let popup = await user.press(page)
    await choose(popup, 'Video')
    await user.type(popup, receiver)
    await receiver.approve()
    await reads(popup, 'Playing on Pantry')
    await receiver.end()
    await popup.locator('.note', { hasText: 'Someone stopped it on Pantry.' }).waitFor()
    await popup.close()
    await until('the popup to go', async () => !(await user.hasPopup()))
    popup = await user.press(page)
    await choose(popup, 'Video')
    await click(popup, 'Pantry')
    await receiver.waitFor('the film again', status => status.cast.state === 'playing')
    await reads(popup, 'Playing on Pantry')
  },

  async 'a video in a frame of the page'({ world, relay, media, screen }) {
    const receiver = await world.receiver('Office', relay, GUESTS)
    const user = await User.arrive(world, screen, relay)
    const page = await user.open(`${media.origin}/framed.html`)
    const film = page.frameLocator('iframe').locator('video')
    await film.evaluate((video: HTMLVideoElement) => { video.currentTime = 20 })
    const popup = await user.press(page)
    await choose(popup, 'Video')
    await user.type(popup, receiver)
    const { cast } = await receiver.waitFor('the film', status => status.cast.state === 'playing')
    expect(cast.media!.title === 'Around it' && cast.media!.position >= 20_000, `it plays ${JSON.stringify(cast.media)}`)
    await popup.getByRole('button', { name: 'Forward 10 seconds' }).click()
    await receiver.waitFor('a jump', status => status.cast.media!.position >= 30_000)
    await click(popup, 'Stop')
    await until('the page to follow', () => film.evaluate((video: HTMLVideoElement) => video.currentTime >= 30))
  },

  async 'does not need its background, which the browser puts to sleep'({ world, relay, media, screen }) {
    const receiver = await world.receiver('Lounge', relay, GUESTS)
    const user = await User.arrive(world, screen, relay)
    const page = await user.open(PATTERN)
    let popup = await user.press(page)
    await user.type(popup, receiver)
    await receiver.waitFor('the tab', status => status.cast.state === 'playing')
    await user.stopBackground()
    const picture = await check(receiver)
    popup = await user.press(page)
    await click(popup, 'Pause')
    await reads(popup, 'Paused on Lounge')
    await user.stopBackground()
    await click(popup, 'Stop')
    await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
    await popup.close()

    const other = await user.open(`${media.origin}/page.html`)
    popup = await user.press(other)
    await choose(popup, 'Video')
    await click(popup, 'Lounge')
    await reads(popup, 'Playing on Lounge')
    await popup.getByRole('button', { name: 'Forward 10 seconds' }).click()
    await receiver.waitFor('a jump', status => status.cast.media!.position >= 10_000)
    await user.stopBackground()
    await click(popup, 'Stop')
    await receiver.waitFor('the home screen again', ({ showing }) => showing === 'home')
    await until('the page to follow', () => other.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime >= 10))
    return picture
  },

  async 'keeps nothing running that nobody needs'({ world, relay, media, screen }) {
    const receiver = await world.receiver('Loft', relay, GUESTS)
    const user = await User.arrive(world, screen, relay)
    const page = await user.open(`${media.origin}/page.html`)
    const isRunning = async () => (await user.inspector.targets()).some(({ url }) => url.endsWith('/offscreen.html'))
    let popup = await user.press(page)
    await choose(popup, 'Video')
    await user.type(popup, receiver)
    await reads(popup, 'Playing on Loft')
    await popup.close()
    await until('the popup to go', async () => !(await user.hasPopup()))
    await Bun.sleep(23_000)
    expect(await isRunning(), 'it has let go of a film that is still on')
    popup = await user.press(page)
    await click(popup, 'Stop')
    await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
    await popup.close()
    await until('the hidden document to go', async () => !(await isRunning()), 30_000)
    // The next one finds the display that has let this browser in for a visit only.
    popup = await user.press(page)
    await popup.getByRole('button', { name: 'Loft' }).waitFor()
  },

  async 'says what is wrong with a video that no display can open'({ world, relay, media, screen }) {
    const user = await User.arrive(world, screen, relay)
    const page = await user.open(`${media.origin}/page.html`)
    await page.locator('video').evaluate(async (video: HTMLVideoElement) => { video.src = URL.createObjectURL(await (await fetch(video.src)).blob()) })
    let popup = await user.press(page)
    await choose(popup, 'Video')
    await reads(popup, 'This video only plays here')
    await click(popup, 'Send this tab')
    await reads(popup, 'Enter the code on your display')
    await popup.keyboard.press('Escape')

    // As Netflix and Disney+ do it, with the one kind of lock that every browser has.
    await page.locator('video').evaluate(async (video: HTMLVideoElement) => {
      const lock = await navigator.requestMediaKeySystemAccess('org.w3.clearkey', [{ initDataTypes: ['webm'], videoCapabilities: [{ contentType: 'video/webm; codecs="vp8"' }] }])
      await video.setMediaKeys(await lock.createMediaKeys())
    })
    popup = await user.press(page)
    await choose(popup, 'Video')
    await reads(popup, 'This video is protected')
  },

  async 'a link, with the right mouse button'({ world, relay, media, screen }) {
    const receiver = await world.receiver('Porch', relay, GUESTS)
    const user = await User.arrive(world, screen, relay)
    const page = await user.open(`${media.origin}/links.html`)
    const inside = await page.evaluate(() => {
      const { left, top } = document.querySelector('a')!.getBoundingClientRect()
      return { x: screenX + (outerWidth - innerWidth) / 2 + left + 40, y: screenY + outerHeight - innerHeight + top + 30 }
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
    await popup.close()

    // The next link takes its place with one press.
    await user.point(`${media.origin}/plan.png`)
    const again = await user.press(page)
    await click(again, 'Send this link instead')
    await receiver.waitFor('the picture', status => status.cast.media?.mime === 'image/png' && status.cast.state === 'playing')
    await reads(again, 'Showing on Porch')
    await click(again, 'Stop')
    await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
  },
}

const shared = new World()
// Making the films takes longer than the tests. `E2E_MEDIA` names a folder that keeps them.
const media = await serveMedia(process.env['E2E_MEDIA'] ?? `${shared.folder}/media`)
// The Chromium that Playwright brings plays no H.264.
if (!existsSync(join(media.folder, 'film.webm'))) await $`ffmpeg -loglevel error -y -i ${media.folder}/film.mp4 -vf scale=640:-2 -c:v libvpx -deadline realtime -cpu-used 8 -b:v 1M -g 30 -c:a libopus ${media.folder}/film.webm`
writeFileSync(join(media.folder, 'page.html'), '<!doctype html><title>A film on a page</title><video src="film.webm" width="640" height="360" muted controls></video>')
writeFileSync(join(media.folder, 'framed.html'), '<!doctype html><title>Around it</title><iframe src="page.html" width="700" height="420"></iframe>')
writeFileSync(join(media.folder, 'links.html'), '<!doctype html><title>Links</title><a href="film.webm" style="font-size: 60px">Here is a film</a>')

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
