/**
 * The television app on an emulator or a television, with a real server, real browsers and its real remote.
 *
 *   bun apps/android/e2e/run.ts <debug apk> [folder for pictures] [release apk]
 *   ONLY=mirror bun apps/android/e2e/run.ts ...     only the steps with "mirror" in their name
 *   STACKS=1 bun apps/android/e2e/run.ts ...        keeps where every thread is five seconds after each start (needs adb root)
 *   TIMES=10 bun apps/android/e2e/run.ts ...        everything ten times, to find what fails now and then
 *
 * adb has to see one device, and it has to reach this computer by its address on the network.
 */
import { $, spawn } from 'bun'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { PNG } from 'pngjs'
import { Person } from '../../../e2e/src/browser.ts'
import { serveMedia } from '../../../e2e/src/media.ts'
import { type Receiver, type Relay, ROOT, until, World } from '../../../e2e/src/world.ts'
import { look, scan, Television } from './tv.ts'

const [apk, folder = 'pictures', release] = process.argv.slice(2)
/** Several with commas between them. */
const only = (process.env['ONLY'] ?? '').split(',').map(words => words.trim())
const isWanted = (name: string) => only.some(words => name.includes(words))
const times = Number(process.env['TIMES'] || 1)
if (!apk) throw new Error('Give the APK to test')

const here = Object.values(networkInterfaces()).flatMap(entries => entries ?? []).find(({ family, address }) => family === 'IPv4' && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(address))!.address

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

/** The films of the other tests, at an address that the television reaches. */
async function media(path: string) {
  const made = await serveMedia(path)
  const server = Bun.serve({
    port: 0,
    hostname: '0.0.0.0',
    fetch: request => fetch(new URL(new URL(request.url).pathname, made.origin), { method: request.method, headers: request.headers }),
  })
  return { origin: `http://${here}:${server.port}`, folder: made.folder, close: () => { made.close(); void server.stop(true) } }
}

const world = new World()
const relay: Relay = await world.relayOnTheNetwork()
const films = await media(join(world.folder, 'media'))
const browser = await chromium.launch({
  channel: 'chromium',
  args: [
    '--no-proxy-server', '--auto-select-tab-capture-source-by-title=Contrail test pattern', '--autoplay-policy=no-user-gesture-required',
    // An emulator sits behind a network of its own, where nobody can ask for the name that stands for this address.
    '--disable-features=WebRtcHideLocalIpsWithMdns',
  ],
})
const tv = await Television.on(folder)
/** For the helpers of the other tests, which ask a receiver for its code and its link. */
const display = { status: async () => ({ pairing: { code: tv.state.code ?? null, url: tv.state.url ?? null } }) } as unknown as Receiver

console.log(`A server at ${relay.origin}, films at ${films.origin}`)
await $`adb install -r -g ${apk}`.quiet()

const home = (state: { phase: string; url?: string; problem?: string }) => state.phase === 'HOME' && state.url && !state.problem

/** Whether the code on a picture is that of this display. Its addresses at home may have changed since: a network can come up a little later. */
const reads = (picture: PNG) => {
  const plain = (link?: string | null) => link?.replace(/&a=[^#]*/, '')
  return Boolean(tv.state.url) && plain(scan(picture)) === plain(tv.state.url)
}

/** The emulator has no graphics card, and takes its time over a sky. */
const painted = () => tv.waitFor('a painted sky', state => state.sky, 90_000).then(() => Bun.sleep(2500))

/** Everyone lets the film play to a moment where it is surely on the display. */
const settle = () => Bun.sleep(2500)

/** An emulator without a graphics card may take its time to put a picture on its screen. */
const shows = (what: string, name: string) => until(`${what} not to be one plain colour`, async () => look(await tv.picture(name), [0.1, 0.1, 0.9, 0.9]).varied > 0.05, 30_000)

const steps: Record<string, () => Promise<string | void>> = {
  async 'the home screen, with a code that can be scanned and typed'() {
    await tv.open({ server: relay.host, name: 'Kitchen TV', place: 'Chicago,41.88,-87.63,US', weather: '2,40,14,240,21', hour: '13.0' }, { forget: true })
    const started = performance.now()
    const state = await tv.waitFor('a link', home, 60_000)
    const took = Math.round(performance.now() - started)
    expect(state.site === relay.host || state.site === relay.origin, `the site is ${state.site}`)
    await painted()
    const picture = await tv.picture('home-day')
    expect(reads(picture), `the QR code on the picture says ${scan(picture)}`)
    expect(look(picture, [0.3, 0.05, 0.7, 0.4]).light > 0.15, 'there is no sky')
    return `a code after ${took} ms`
  },

  async 'the sky at other hours, in other weather and from above the clouds'() {
    for (const [name, settings] of Object.entries({
      'home-evening': { hour: '18.4' },
      'home-night': { hour: '21.4', card: 'WIDE' },
      'home-dusk-detailed': { hour: '19.2', card: 'WIDE', detail: 'DETAILED', date: 'true' },
      'home-rain': { hour: '15.0', card: 'TALL', detail: 'SIMPLE', date: 'false', weather: '63,100,20,240,9' },
      'home-storm': { hour: '16.0', weather: '95,80,20,240,21' },
      'home-above': { hour: '15.4', view: 'ABOVE' },
      'home-above-evening': { hour: '18.55' },
    })) {
      await tv.open({ weather: '2,40,14,240,14', ...settings })
      await tv.waitFor('a link', home, 60_000)
      await painted()
      const picture = await tv.picture(name)
      expect(reads(picture), `the QR code of ${name} cannot be read`)
      expect(look(picture, [0.25, 0.05, 0.75, 0.9]).varied > 0.01, `there is no sky in ${name}`)
    }
    await tv.open({ hour: '13.0', weather: '2,40,14,240,21', card: 'TALL', detail: 'SIMPLE', date: 'false', view: 'GROUND' })
    await tv.waitFor('a link', home, 60_000)
  },

  async 'the living sky, where there is no graphics card'() {
    await tv.open({ hour: '13.0' })
    await painted()
    const { why } = await tv.waitFor('a word about the sky', state => state.why, 90_000)
    expect(/^finished pictures/.test(why!), `it draws with the processor: ${why}`)
    await tv.waitFor('the picture to stay', state => state.sky && !state.living)
    // An old WebView is never opened, and whatever pages there are then belong to other apps of the television.
    if (!/WebView is version/.test(why!)) await until('nothing of the page to be left', async () => await tv.pages() === 0, 20_000)
    return why
  },

  async 'the living sky, when it is told to draw all the same'() {
    // The processor draws it here, some pictures a minute, so the display is a small one.
    await tv.size('480x270', '80')
    try {
      await tv.open({ hour: '16.0', weather: '2,40,14,240,14', approval: 'OPEN', sky: 'living' })
      await painted()
      const before = await tv.memory()
      const { why, living } = await tv.waitFor('the sky, or a word about why not', state => state.living || state.why, 900_000)
      if (!living) {
        // The WebView of an old Android cannot read the page. The picture is there all the same.
        const version = Number(/versionName=(\d+)/.exec(await $`adb shell dumpsys package com.android.webview com.google.android.webview`.quiet().nothrow().text())?.[1] ?? 0)
        expect(version < 99, `there is no living sky with version ${version} of the WebView: ${why}`)
        await tv.picture('living-refused')
        return `an old WebView: ${why}`
      }
      await Bun.sleep(8000)
      const one = await tv.picture('living')
      expect(look(one, [0.25, 0.05, 0.75, 0.9]).varied > 0.01, 'the living sky is one plain colour')
      expect(await tv.pages() > 0, 'there is no page that draws it')
      const during = await tv.memory()
      await until('the sky to move', async () => Buffer.compare(one.data, (await tv.picture('living-later')).data) !== 0, 120_000)
      // No key is needed to let her in. A processor that draws a sky has no time for one.
      const play = async () => {
        const person = await Person.arrive(browser)
        await person.scan(display)
        await person.playLink(`${films.origin}/film.mp4`)
        await tv.waitFor('the film', state => state.phase === 'LIVE', 90_000)
        return person
      }
      // The slowest emulators draw one picture of the sky for longer than a film waits for its player. The first cast has sent the sky away by then.
      const ana = await play().catch(async () => {
        console.log('      the film gave up while a picture of the sky was being drawn, and is asked for once more')
        return play()
      })
      await until('the cast to have the memory of the sky', async () => await tv.pages() === 0, 15_000)
      await shows('film', 'living-film')
      const film = await tv.memory()
      await tv.press('MEDIA_STOP')
      await tv.waitFor('home', home, 30_000)
      await tv.waitFor('a finished picture again', state => state.sky && !state.living, 20_000)
      await Bun.sleep(2500)
      await tv.picture('living-after-the-film')
      // It takes a few seconds until the app gives back what nobody uses any more.
      await Bun.sleep(8000)
      const after = await tv.memory()
      await ana.leave()
      // What a film leaves behind where there has never been a living sky.
      await tv.open({ hour: '16.0', weather: '2,40,14,240,14', approval: 'OPEN', sky: 'pictures' })
      await tv.waitFor('a link', home, 60_000)
      await painted()
      const ben = await play()
      await shows('film', 'film-alone')
      await tv.press('MEDIA_STOP')
      await tv.waitFor('home', home, 30_000)
      await Bun.sleep(10_000)
      const alone = await tv.memory()
      await ben.leave()
      return `${why}; MB in memory with a picture: ${before}; living: ${during}; during a film: ${film}; with a picture again: ${after}; after a film alone: ${alone}`
    } finally {
      await tv.size()
      await tv.open({ hour: '13.0', approval: 'ONSCREEN', sky: '' })
      await tv.waitFor('a link', home, 60_000)
    }
  },

  async 'it announces itself, and finds displays nearby'() {
    await tv.open({ find: 'true' })
    await until('the display to find itself', () => tv.nearby.includes('Kitchen TV at [') && /:\d+\]/.test(tv.nearby), 40_000)
    return tv.nearby
  },

  async 'the conformance suite'() {
    await tv.open({ hour: '18.4' })
    await tv.waitFor('a link', home, 60_000)
    await painted()
    const { url } = await tv.waitFor('a link', home, 60_000)
    const run = spawn(['bun', 'spec/conformance/src/main.ts', 'receiver', url!, '--insecure', '--media', `${films.origin}/film.mp4`, '--wait', '60'], { cwd: ROOT, stdout: 'pipe', stderr: 'inherit', stdin: 'pipe' })
    let rest = ''
    for await (const chunk of run.stdout.pipeThrough(new TextDecoderStream())) {
      process.stdout.write(chunk)
      const lines = (rest + chunk).split('\n')
      rest = lines.pop()!
      for (const line of lines) {
        // The first one is let in with the number, because nobody has pressed a key yet, and the second with the remote.
        if (/shows a two-digit number/.test(line)) void tv.waitFor('a number', state => state.number).then(async ({ number }) => {
          await Bun.sleep(800)
          await tv.picture('prompt-number')
          run.stdin.write(`${number}\n`)
          await run.stdin.flush()
          await tv.press('DPAD_DOWN')
        })
        if (/should ask about/.test(line)) void tv.waitFor('buttons', state => state.approval && !state.number).then(() => Bun.sleep(800)).then(() => tv.picture('prompt')).then(() => tv.allow())
      }
    }
    expect(await run.exited === 0, 'the suite found something')
  },

  async 'a mirror from the web sender, by typed code'() {
    await tv.waitFor('home', home)
    const sam = await Person.arrive(browser)
    await sam.openPattern()
    await sam.typeCode(relay, display)
    const share = sam.page.getByRole('button', { name: 'Share this screen' })
    await share.waitFor()
    await share.click()
    await tv.waitFor('the question', state => state.approval)
    const tapped = performance.now()
    await tv.allow()
    await tv.waitFor('the mirror', state => state.phase === 'LIVE', 30_000)
    const took = Math.round(performance.now() - tapped)
    await Bun.sleep(6000)
    const picture = await tv.picture('mirror')
    expect(look(picture, [0.1, 0.1, 0.9, 0.9]).varied > 0.05, 'the mirror is one plain colour')
    // Black would mean that the picture stands still or never came.
    await Bun.sleep(700)
    const later = await tv.picture('mirror-later')
    expect(Buffer.compare(picture.data, later.data) !== 0, 'the mirror does not move')
    await tv.press('BACK')
    await Bun.sleep(600)
    await tv.picture('stop-question')
    await tv.press('DPAD_CENTER')
    await tv.waitFor('home after the remote stopped it', home)
    await sam.leave()
    return `on the display ${took} ms after it was allowed`
  },

  async 'links from the web sender: MP4, HLS and a picture'() {
    const ana = await Person.arrive(browser)
    await ana.scan(display)
    await ana.playLink(`${films.origin}/film.mp4`)
    await tv.allow()
    await tv.waitFor('the film', state => state.phase === 'LIVE', 30_000)
    await settle()
    await shows('film', 'film')
    const paused = () => tv.state.paused
    // Held for too long, it is still one press.
    await tv.hold('DPAD_CENTER')
    await tv.waitFor('the pause', state => state.paused)
    await Bun.sleep(1500)
    expect(paused(), 'a key that is held pauses the film and plays it again')
    await Bun.sleep(400)
    await tv.picture('film-paused')
    await ana.see(/Paused/i)
    await tv.press('DPAD_RIGHT', 'DPAD_CENTER')
    await tv.waitFor('the film to go on', state => state.paused === false)
    await Bun.sleep(3000)
    expect(!paused(), 'the film stopped again after it was moved while it was paused')
    // A key that says "play" does not pause what is playing.
    await tv.press('MEDIA_PLAY')
    await Bun.sleep(1500)
    expect(!paused(), 'the play key paused the film')
    await tv.press('MEDIA_PAUSE')
    await tv.waitFor('the pause key to work', state => state.paused)
    await tv.press('MEDIA_PLAY')
    await tv.waitFor('the play key to work', state => state.paused === false)
    await ana.playLink(`${films.origin}/hls/index.m3u8`)
    await tv.waitFor('the stream', state => state.phase === 'LIVE' && state.title !== undefined, 30_000).catch(() => tv.waitFor('the stream', state => state.phase === 'LIVE', 1000))
    await settle()
    await shows('stream', 'hls')
    await ana.playLink(`${films.origin}/plan.png`)
    await settle()
    await shows('picture', 'photo')
    await ana.playLink(`${films.origin}/not-there.mp4`)
    await tv.waitFor('a word about what went wrong', state => state.notice === 'LOAD', 30_000)
    await Bun.sleep(600)
    await tv.picture('notice')
    await tv.waitFor('home', home, 30_000)
    await ana.leave()
  },

  async 'a file from the web sender, over the media connection'() {
    const ana = await Person.arrive(browser)
    await ana.scan(display)
    await ana.page.getByRole('button', { name: /file|photo or video/i }).first().waitFor()
    await ana.page.locator('input[type=file]').first().setInputFiles(join(films.folder, 'film.mp4'))
    await tv.allow()
    await tv.waitFor('the file', state => state.phase === 'LIVE', 40_000)
    await settle()
    expect(look(await tv.picture('file'), [0.1, 0.1, 0.9, 0.9]).varied > 0.05, 'the file is one plain colour')
    // A photo has all of its bytes in a moment, and then nothing moves on the connection for as long as people look at it.
    await ana.page.locator('input[type=file]').first().setInputFiles(join(films.folder, 'plan.png'))
    await tv.waitFor('the photo', state => state.phase === 'LIVE' && state.title === 'plan', 40_000)
    await Bun.sleep(35_000)
    expect(tv.state.phase === 'LIVE' && tv.state.title === 'plan' && !tv.state.notice, 'the photo did not stay')
    await shows('photo', 'file-photo')
    await tv.press('MEDIA_STOP')
    await tv.waitFor('home', home)
    await ana.leave()
  },

  async 'a film from a file goes on over the next connection'() {
    const ana = await Person.arrive(browser)
    await ana.scan(display)
    await ana.page.getByRole('button', { name: /file|photo or video/i }).first().waitFor()
    await ana.page.locator('input[type=file]').first().setInputFiles(join(films.folder, 'long.mp4'))
    await tv.allow()
    await tv.waitFor('the film', state => state.phase === 'LIVE' && (state.position ?? 0) >= 5, 60_000)
    // As when the password for the TURN server runs out: the page lets go of the old way, and makes another.
    await ana.breakConnection()
    await until('a second connection', () => ana.page.evaluate(() => (window as unknown as { connections: RTCPeerConnection[] }).connections[1]?.connectionState === 'connected'), 30_000)
    const from = tv.state.position ?? 0
    const began = performance.now()
    // Longer than a question may stay without an answer, and longer than the player has read ahead.
    for (; performance.now() - began < 75_000; await Bun.sleep(500)) {
      expect(tv.state.phase === 'LIVE' && !tv.state.notice, `the film ended ${Math.round((performance.now() - began) / 1000)} s after the change: ${JSON.stringify(tv.state)}`)
    }
    const went = (tv.state.position ?? 0) - from
    // An emulator can take a quarter longer over a film than it lasts.
    expect(went >= 45, `the film went on for ${went} of 75 s`)
    await tv.press('MEDIA_STOP')
    await tv.waitFor('home', home)
    await ana.leave()
    return `${went} of 75 s of the film after the change`
  },

  async 'the settings, with the remote'() {
    await tv.open({ hour: '13.0' })
    await tv.waitFor('a link', home, 60_000)
    await painted()
    await tv.hold('DPAD_CENTER')
    await Bun.sleep(900)
    expect(await tv.says('Settings'), 'a key that is held opens the settings and the first of them')
    await tv.picture('settings')
    for (const [line, name] of [['Home screen', 'settings-home'], ['Place', 'settings-place'], ['Who can cast', 'settings-who'], ['Server', 'settings-server'], ['About', 'settings-about']] as const) {
      await tv.choose(line)
      await Bun.sleep(1200)
      await tv.picture(name)
      await tv.press('BACK')
      await Bun.sleep(700)
      // A keyboard on the screen takes the first Back for itself.
      if (!await tv.says('Settings')) {
        await tv.press('BACK')
        await Bun.sleep(700)
      }
      expect((await tv.focused()).startsWith(line), `the focus did not come back to ${line}`)
    }
    // From the last line round to the first there is no way, so up it is.
    await tv.press(...Array<string>(12).fill('DPAD_UP'))
    await tv.choose('Name')
    await Bun.sleep(1200)
    await tv.type(' upstairs')
    await tv.picture('settings-name')
    await tv.press('ENTER')
    await Bun.sleep(1200)
    await tv.reach('Close')
    await tv.picture('settings-end')
    await tv.choose('Close')
    await Bun.sleep(1200)
    await tv.picture('home-renamed')
  },

  async 'a server that goes away and comes back'() {
    await relay.stop()
    try {
      await tv.waitFor('a word about the connection', state => state.problem === 'OFFLINE', 60_000)
      await Bun.sleep(1500)
      await tv.picture('offline')
    } finally {
      await relay.start()
    }
    await tv.waitFor('a link again', home, 90_000)
  },

  async 'a television that shows something else takes no casts, and is there again at once'() {
    await tv.waitFor('a link', home)
    const ana = await Person.arrive(browser)
    await ana.scan(display)
    await ana.playLink(`${films.origin}/film.mp4`)
    await tv.allow()
    await tv.waitFor('the film', state => state.phase === 'LIVE', 30_000)
    await tv.press('HOME')
    await tv.waitFor('the end of the film', state => state.phase === 'HOME' && !state.url, 5000)
    // She is known here, so a display that still listened would play this without a question.
    await ana.page.getByRole('button', { name: /link|try again/i }).first().waitFor({ timeout: 20_000 })
    const from = tv.history.length
    await ana.playLink(`${films.origin}/film.mp4`).catch(() => {})
    await Bun.sleep(12_000)
    const cast = tv.history.slice(from).find(state => state.phase !== 'HOME' || state.title)
    expect(!cast, `it took a cast that nobody could see: ${JSON.stringify(cast)}`)
    await ana.leave()
    const began = performance.now()
    await $`adb shell am start -W -n sh.contrail.tv/.MainActivity`.quiet()
    await tv.waitFor('a link', home, 30_000)
    const took = Math.round(performance.now() - began)
    await painted()
    const picture = await tv.picture('home-again')
    expect(reads(picture), 'the code cannot be read after coming back')
    return `a code ${took} ms after it was opened again`
  },

  async 'files that a power cut has damaged'() {
    const id = () => /\/c\/([a-z2-7]+)/.exec(tv.state.url ?? '')?.[1]
    const damage = (command: string) => $`adb shell ${`am force-stop sh.contrail.tv; run-as sh.contrail.tv sh -c '${command}'`}`.quiet()
    const before = id()
    // Three bytes of what it knew about others, as after the plug was pulled.
    await damage('cd no_backup/contrail && ls identity devices && printf abc > devices')
    await tv.open({ hour: '13.0' })
    await tv.waitFor('a link', home, 60_000)
    expect(id() === before, 'it is another display now')
    // And nothing at all of its keys. Then it is another display, but one that works.
    await damage('cd no_backup/contrail && : > identity')
    await tv.open({ hour: '13.0' })
    await tv.waitFor('a link', home, 60_000)
    expect(id() && id() !== before, 'it is the same display, without its keys')
    const now = id()
    await tv.open({ hour: '13.0' })
    await tv.waitFor('a link', home, 60_000)
    expect(id() === now, 'its new keys were not kept')
  },
}

if (release) {
  steps['the build that people get, set up with the remote alone'] = async () => {
    await $`adb uninstall sh.contrail.tv`.quiet()
    await $`adb install -g ${release}`.quiet()
    await $`adb shell am start -W -n sh.contrail.tv/.MainActivity`.quiet()
    await Bun.sleep(12_000)
    await tv.press('DPAD_CENTER')
    await Bun.sleep(1000)
    await tv.choose('Server')
    await Bun.sleep(1500)
    await tv.press(...Array<string>('contrail.sh'.length).fill('DEL'))
    await tv.type(relay.host)
    // A slow emulator is still typing by now. An old Android says nothing of a field whose cursor blinks, and gets the time all the same.
    await until('the whole address', async () => (await tv.focused()).includes(relay.host), 20_000).catch(() => {})
    await tv.picture('release-server')
    await tv.press('ENTER')
    await Bun.sleep(1500)
    await tv.choose('Close')
    // This build says nothing about itself, so there is nothing to do but give it time.
    await Bun.sleep(45_000)
    const said = scan(await tv.picture('release-home'))
    expect(said?.startsWith(relay.origin), `the QR code says ${said}`)
    // What is left out of this build because nobody seems to need it is missed as soon as a mirror comes.
    const process = async () => (await $`adb shell pidof sh.contrail.tv`.quiet().nothrow().text()).trim()
    const before = await process()
    const sam = await Person.arrive(browser)
    await sam.openPattern()
    await sam.scan({ status: async () => ({ pairing: { url: said } }) } as unknown as Receiver)
    await sam.click('Share this screen')
    await Bun.sleep(5000)
    await tv.press('DPAD_CENTER')
    await until('the mirror', async () => {
      const picture = await tv.picture('release-mirror')
      // Black, white and grey, which no sky and no question is.
      const { data } = picture
      let colour = 0
      for (let at = 0; at < data.length; at += 400) colour += Math.abs(data[at]! - data[at + 2]!) / (data.length / 400)
      return colour < 6 && look(picture, [0.1, 0.1, 0.9, 0.9]).varied > 0.1
    }, 40_000)
    await sam.click('Stop sharing')
    await sam.playLink(`${films.origin}/film.mp4`)
    await until('the film', async () => {
      const { data } = await tv.picture('release-film')
      // Its bars have every colour.
      const strong = new Set<number>()
      for (let at = 0; at < data.length; at += 400) strong.add((data[at]! >> 7) * 4 + (data[at + 1]! >> 7) * 2 + (data[at + 2]! >> 7))
      return strong.size >= 7
    }, 40_000)
    expect(before && await process() === before, 'the app has started again')
    await sam.leave()
  }
}

let failed = 0
// The first step tells the app which server it has, and the others count on that.
const [[first, setUp]] = Object.entries(steps) as [[string, () => Promise<unknown>]]
if (!isWanted(first)) await setUp()
for (const [name, step] of Array.from({ length: times }, () => Object.entries(steps)).flat()) {
  if (!isWanted(name)) continue
  const began = performance.now()
  try {
    const said = await step()
    // A step can pass by luck while the app hangs.
    const hung = await tv.hung()
    expect(!hung, `the app stopped answering: ${hung}`)
    console.log(`pass  ${name}  ${((performance.now() - began) / 1000).toFixed(1)} s${said ? `  ${said}` : ''}`)
  } catch (error) {
    failed++
    console.log(`FAIL  ${name}\n      ${(error as Error).message}`)
    await tv.picture(`failed-${name.split(/[ ,:]/).slice(0, 3).join('-')}`).catch(() => {})
    // What was left over from this step would stand in the way of the next one.
    await tv.open({ hour: '13.0' }).catch(() => {})
    await until('home', () => home(tv.state), 60_000).catch(() => {})
    await Bun.sleep(4000)
  }
}
console.log(failed ? `${failed} failed` : 'All passed')
tv.close()
await browser.close()
films.close()
if (failed) console.log(world.logs(30))
await world.close(false)
process.exit(failed ? 1 : 0)
