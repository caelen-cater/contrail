/**
 * The whole product at once: a relay, a receiver and real browsers.
 *
 *   bun src/run.ts            everything
 *   bun src/run.ts mirror     only the tests with "mirror" in their name
 *   CONTRAIL_RELAY=https://… bun src/run.ts   with a relay that is running already
 *   JOBS=1 bun src/run.ts     one at a time, for a slow machine
 *   KEEP=1 bun src/run.ts     leaves the logs and the recorded frames behind
 */
import type { Browser } from 'playwright'
import { complaints, Person, startBrowser } from './browser.ts'
import { complaintsAboutStatus } from './described.ts'
import { measure, readFrames } from './frames.ts'
import { serveMedia, type MediaServer } from './media.ts'
import { throughPoor } from './mirrors.ts'
import { throughPoorNetwork } from './poor.ts'
import { NotHere, NotRun, type Relay, until, WINDOWS, World } from './world.ts'

/** Milliseconds from drawing to decoding. The LAN target in ARCHITECTURE.md is 100 to the display. */
const LATENCY_LIMIT = Number(process.env['LATENCY_LIMIT'] ?? 100)

/** The target for the internet, where a TURN server is needed. */
const TURN_LATENCY_LIMIT = 250

interface Stage {
  world: World
  relay: Relay
  browser: Browser
  media: MediaServer
}

const TIMED = new Set(['mirror by typed code, and back to the home screen', 'mirror through a TURN server'])

type Test = (stage: Stage) => Promise<string | void>

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

const near = (value: number | undefined, wanted: number, by: number) => value !== undefined && Math.abs(value - wanted) <= by

const tests: Record<string, Test> = {
  async 'mirror by typed code, and back to the home screen'({ world, relay, browser }) {
    const receiver = await world.receiver('Kitchen TV', relay)
    const sam = await Person.arrive(browser)
    await sam.openPattern()
    await sam.typeCode(relay, receiver, code => `${code.slice(0, -4)}-${code.slice(-4)}`.toLowerCase())
    const share = sam.page.getByRole('button', { name: 'Share this screen' })
    await share.waitFor()
    expect((await receiver.status()).approval === null, 'the display asked before anyone pressed Share')
    const tapped = performance.now()
    await share.click()
    await receiver.approve()
    await receiver.waitFor('the picture', ({ cast }) => cast.state === 'playing')
    const took = Math.round(performance.now() - tapped)
    expect((await receiver.status()).cast.session?.mode === 'mirror', 'the cast is not a mirror')
    await Bun.sleep(6000)

    const seen = measure(readFrames(receiver.frames))
    expect(seen.frames > 100, `only ${seen.frames} pictures came out of the decoder`)
    expect(seen.unreadable <= seen.frames * 0.01, `${seen.unreadable} of ${seen.frames} pictures were damaged`)
    expect(seen.width >= 1280, `the picture is only ${seen.width} wide`)
    expect(seen.median < LATENCY_LIMIT, `the picture is ${seen.median} ms late`)

    await sam.click('Stop sharing')
    await receiver.waitFor('the home screen', ({ showing, cast }) => showing === 'home' && cast.state === 'idle')
    const after = readFrames(receiver.frames).length
    await Bun.sleep(500)
    expect(readFrames(receiver.frames).length === after, 'pictures still arrive after the end')
    expect(sam.problems.length === 0, `the page had problems: ${sam.problems.join('; ')}`)
    return `picture up ${took} ms after the tap, ${seen.width}x${seen.height} at ${seen.fps} fps, ${seen.median} ms from drawn to decoded (95%: ${seen.p95} ms)`
  },

  async 'a scanned link connects by itself and shares with one tap'({ world, relay, browser }) {
    const receiver = await world.receiver('Lobby', relay, '[policy]\napproval = "open"\n')
    const ana = await Person.arrive(browser)
    await ana.openPattern()
    await ana.scan(receiver)
    await ana.click('Share this screen')
    await receiver.waitFor('the picture', ({ cast }) => cast.state === 'playing')
    await until('pictures', () => readFrames(receiver.frames).length > 20)
    const code = (await receiver.status()).pairing.code
    await ana.click('Stop sharing')
    await receiver.waitFor('a new code after the cast', ({ showing, pairing }) => showing === 'home' && Boolean(pairing.code) && pairing.code !== code)
  },

  async 'a link from the site carries the code, and connects by itself'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Foyer', relay, '[policy]\napproval = "open"\n')
    const ana = await Person.arrive(browser)
    const code = await until('a code', async () => (await receiver.status()).pairing.code)
    await ana.page.goto(`${relay.origin}/send#code=${code.slice(0, -4)}-${code.slice(-4).toLowerCase()}`)
    await until('the code to leave the address', () => new URL(ana.page.url()).hash === '')
    await ana.playLink(`${media.origin}/film.mp4`)
    await receiver.waitFor('the film', ({ cast }) => cast.state === 'playing')
  },

  async 'a wrong code is an error that says so, and does not ask on the display'({ world, relay, browser }) {
    const receiver = await world.receiver('Office', relay)
    const sam = await Person.arrive(browser)
    await sam.typeCode(relay, receiver, code => `${code.slice(0, -4)} ${code.slice(-4, -1)}${code.endsWith('A') ? 'C' : 'A'}`)
    await until('a message about the code', () => sam.page.locator('.is-problem:visible').count())
    const status = await receiver.status()
    expect(status.approval === null && status.showing === 'home', 'the display reacted to a wrong code')
  },

  async 'MP4 and HLS with play, pause, seek and volume, and two senders in sync'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Den', relay)
    const [sam, ana] = await Promise.all([Person.arrive(browser), Person.arrive(browser)])
    await sam.scan(receiver)
    await sam.playLink(`${media.origin}/film.mp4`)
    await receiver.approve()
    await receiver.waitFor('the film', ({ cast }) => cast.state === 'playing' && near(cast.media?.duration, 60_000, 500))
    // Someone new taps Share, hears that a film is on, leaves it and gets its remote control.
    await ana.openPattern()
    await ana.scan(receiver)
    await ana.click('Share this screen')
    await receiver.approve()
    await ana.click('Leave it on')

    const both = (label: string) => Promise.all([sam, ana].map(person => person.page.getByRole('button', { name: label, exact: true }).first().waitFor({ timeout: 5000 })))
    await both('Pause')
    await ana.click(/^Pause$/)
    await receiver.waitFor('a pause', ({ cast }) => cast.state === 'paused', 3000)
    await both('Play')

    const slider = sam.page.getByRole('slider', { name: 'Position' })
    await slider.focus()
    // The slider moves in whole seconds, and a moment after the display has stopped the film.
    const follows = (who: Person, position: number) => until('the slider to be where the film is', async () => near(await who.page.getByRole('slider', { name: 'Position' }).evaluate(input => (input as HTMLInputElement).valueAsNumber * 1000), position, 1000), 10_000)
    const before = (await receiver.status()).cast.media!.position
    await follows(sam, before)
    await sam.page.keyboard.press('ArrowRight')
    const jumped = await receiver.waitFor('a jump of ten seconds', ({ cast }) => near(cast.media?.position, before + 10_000, 1100), 3000)
    await follows(ana, jumped.cast.media!.position)

    await sam.click(/^Play$/)
    await receiver.waitFor('playing again', ({ cast }) => cast.state === 'playing', 3000)
    const loud = ana.page.getByRole('slider', { name: /volume/i })
    const old = (await receiver.status()).cast.volume.level
    await loud.focus()
    await ana.page.keyboard.press('ArrowDown')
    const { cast } = await receiver.waitFor('a lower volume', status => status.cast.volume.level < old, 3000)
    await until('the first sender to follow', async () => near(await sam.page.getByRole('slider', { name: /volume/i }).evaluate(input => (input as HTMLInputElement).valueAsNumber), cast.volume.level, 1), 10_000)

    await sam.playLink(`${media.origin}/hls/index.m3u8`)
    await receiver.waitFor('the stream', ({ cast }) => cast.state === 'playing' && near(cast.media?.duration, 60_000, 1500) && cast.media!.position < 10_000)
    await sam.click(/^Stop/)
    await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
  },

  async 'a file goes over the data channel and can be moved through'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Studio', relay, '[policy]\napproval = "open"\n')
    const ana = await Person.arrive(browser)
    await ana.scan(receiver)
    await ana.page.getByRole('button', { name: /file|photo or video/i }).first().waitFor()
    await ana.page.locator('input[type=file]').first().setInputFiles(`${media.folder}/film.mp4`)
    await receiver.waitFor('the file', ({ cast }) => cast.state === 'playing' && cast.session?.mode === 'file' && near(cast.media?.duration, 60_000, 500))
    await ana.page.getByRole('slider', { name: 'Position' }).focus()
    for (let press = 0; press < 3; press++) await ana.page.keyboard.press('ArrowRight')
    await receiver.waitFor('a jump into the file', ({ cast }) => (cast.media?.position ?? 0) > 20_000 && cast.state === 'playing', 20_000)
    await ana.leave()
    // It waits 15 seconds for a connection to come back, and says for 10 that it has not. When the browser's goodbye is
    // lost, it takes another 12 to notice.
    await receiver.waitFor('the end, because its sender left', ({ showing }) => showing === 'home', 45_000)
  },

  async 'a photo and a film that somebody pauses stay on, although nothing more is fetched'({ world, relay, browser, media }) {
    const stays = async (name: string, file: string, pause: boolean) => {
      const receiver = await world.receiver(name, relay, '[policy]\napproval = "open"\n')
      const ana = await Person.arrive(browser)
      await ana.scan(receiver)
      await ana.page.getByRole('button', { name: /file|photo or video/i }).first().waitFor()
      await ana.page.locator('input[type=file]').first().setInputFiles(`${media.folder}/${file}`)
      await receiver.waitFor(`${file} from a file`, ({ cast }) => cast.state === 'playing' && cast.session?.mode === 'file')
      if (pause) await ana.click(/^Pause$/)
      const state = pause ? 'paused' : 'playing'
      const { cast } = await receiver.waitFor(`${file} to be ${state}`, status => status.cast.state === state)
      for (const end = performance.now() + 60_000; performance.now() < end; await Bun.sleep(500)) {
        const now = await receiver.status()
        expect(now.showing === 'cast' && now.cast.state === state && now.cast.session?.sid === cast.session?.sid, `${file} did not stay on: ${JSON.stringify(now.cast)}`)
      }
      if (pause) await ana.click(/^Play$/)
      await receiver.waitFor(`${file} to go on`, status => status.cast.state === 'playing')
    }
    await Promise.all([stays('Mantelpiece', 'plan.png', false), stays('Bedroom', 'film.mp4', true)])
  },

  async 'a film from a file goes on over the next connection, and ends soon after its sender'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Projector', relay, '[policy]\napproval = "open"\n')
    const ana = await Person.arrive(browser)
    const network = await throughPoorNetwork(ana.page, {})
    try {
      await ana.scan(receiver)
      await ana.page.getByRole('button', { name: /file|photo or video/i }).first().waitFor()
      await ana.page.locator('input[type=file]').first().setInputFiles(`${media.folder}/long.mp4`)
      const { cast } = await receiver.waitFor('the film', status => status.cast.state === 'playing' && status.cast.session?.mode === 'file')
      const state = (at: number) => ana.page.evaluate(at => (window as unknown as { connections: RTCPeerConnection[] }).connections[at]?.connectionState, at)
      /** It has to play for longer than the display has read ahead. */
      const goesOn = async (after: string) => {
        const end = performance.now() + 25_000
        const { cast: { media: before } } = await receiver.status()
        for (; performance.now() < end; await Bun.sleep(500)) {
          const now = await receiver.status()
          expect(now.cast.session?.sid === cast.session?.sid && !now.cast.error, `${after}, the film ended: ${JSON.stringify(now.cast)}`)
        }
        const { cast: { media } } = await receiver.waitFor(`the film to play, ${after}`, status => status.cast.state === 'playing')
        expect((media?.position ?? 0) > (before?.position ?? 0) + 18_000, `${after}, the film got from ${before?.position} to ${media?.position} ms`)
      }
      // As when the password for the TURN server runs out: the old way still works, and the page lets go of it.
      await ana.breakConnection()
      await until('a second connection', async () => (await state(1)) === 'connected')
      await goesOn('over a second connection')
      // As when a laptop goes to another network: the old way is dead, and nobody has said so.
      network.cut()
      await until('a third connection', async () => (await state(2)) === 'connected', 30_000)
      await goesOn('over another network')

      // The display has 15 seconds of patience, and needs a few to notice.
      await ana.fallSilent()
      network.cut()
      await receiver.waitFor('the display to say so', status => status.cast.error?.code === 'rtc_failed', 27_000)
    } finally {
      network()
    }
  },

  async 'a cast goes on although the browser refuses its own offers now and then'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Gallery', relay, '[policy]\napproval = "open"\n')
    const sam = await Person.arrive(browser)
    // Chromium does that when it is busy: it has lost the certificate of the connection.
    await sam.page.addInitScript(() => {
      const { prototype } = RTCPeerConnection
      const describe = prototype.setLocalDescription as (description?: RTCLocalSessionDescriptionInit) => Promise<void>
      const refuses = [true, true, false, true, false]
      prototype.setLocalDescription = async function (this: RTCPeerConnection, description?: RTCLocalSessionDescriptionInit) {
        if (refuses.shift()) throw new DOMException('Fingerprint provided but no identity available.', 'OperationError')
        return describe.call(this, description)
      } as typeof prototype.setLocalDescription
    })
    await sam.scan(receiver)
    await sam.page.getByRole('button', { name: /file|photo or video/i }).first().waitFor()
    await sam.page.locator('input[type=file]').first().setInputFiles(`${media.folder}/film.mp4`)
    const { cast } = await receiver.waitFor('the film', status => status.cast.state === 'playing' && status.cast.session?.mode === 'file')
    expect((await sam.breakConnection()) === 3, 'the first two offers were not refused')
    await until('two more connections', async () => (await sam.page.evaluate(() => (window as unknown as { connections: RTCPeerConnection[] }).connections.length)) === 5)
    for (let press = 0; press < 3; press++) await sam.page.getByRole('slider', { name: 'Position' }).press('ArrowRight')
    await receiver.waitFor('the same film to go on', status => status.cast.session?.sid === cast.session?.sid && status.cast.state === 'playing' && status.cast.media!.position > 28_000)
  },

  async 'a file follows another file, and takes the place of a screen'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Cinema', relay, '[policy]\napproval = "open"\n')
    const [sam, ana] = await Promise.all([Person.arrive(browser), Person.arrive(browser)])
    const pick = (person: Person) => person.page.locator('input[type=file]').first().setInputFiles(`${media.folder}/film.mp4`)
    const plays = (what: string, before?: string) =>
      receiver.waitFor(what, ({ cast }) => cast.state === 'playing' && cast.session?.mode === 'file' && cast.session.sid !== before && near(cast.media?.duration, 60_000, 500))
    await ana.scan(receiver)
    await ana.page.getByRole('button', { name: /file|photo or video/i }).first().waitFor()
    await pick(ana)
    const first = await plays('the first file')
    await pick(ana)
    const second = await plays('the second file', first.cast.session!.sid)

    await sam.openPattern()
    await sam.scan(receiver)
    await sam.click('Share this screen')
    await sam.click('Replace it')
    const mirror = await receiver.waitFor('the screen', ({ cast }) => cast.session?.mode === 'mirror' && cast.state === 'playing')
    expect(mirror.cast.session!.sid !== second.cast.session!.sid, 'the file is still there')
    // The page names whose screen it is, so picking something else is a yes to replacing it.
    await ana.reads(/is showing something on Cinema/)
    await pick(ana)
    await plays('the file in place of the screen')
  },

  async 'a file that cannot be shown leaves nothing behind of the one before it'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Pantry', relay, '[policy]\napproval = "open"\n')
    const ana = await Person.arrive(browser)
    await ana.scan(receiver)
    await ana.page.getByRole('button', { name: /^File/ }).waitFor()
    await ana.page.locator('input[type=file]').first().setInputFiles(`${media.folder}/film.mp4`)
    await receiver.waitFor('the film', ({ cast }) => cast.state === 'playing')
    await ana.reads(/^Playing on Pantry/)
    await ana.page.locator('input[type=file]').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Milk, bread, tea.') })
    await ana.reads(/cannot play|could not/i, 15_000)
    await ana.click('Show something else')
    await ana.reads(/^Share to Pantry/)
    await Bun.sleep(1500)
    await ana.reads(/^Share to Pantry/, 100)
  },

  async 'an evening of casts leaves no memory behind'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Lounge', relay, '[policy]\napproval = "open"\n')
    const ana = await Person.arrive(browser)
    await ana.scan(receiver)
    const casts = async (times: number) => {
      for (let cast = 0; cast < times; cast++) {
        await ana.playLink(`${media.origin}/film.mp4`)
        await receiver.waitFor('the film', ({ cast }) => cast.state === 'playing' && (cast.media?.position ?? 0) > 500)
        await ana.click(/^Stop$/)
        await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
        await ana.reads(/^Share to Lounge/)
      }
      await Bun.sleep(8000)
      return Math.round(world.memory('Lounge'))
    }
    const few = await casts(2)
    const many = await casts(18)
    // Without tidying up it is 170 MB and more, and a gigabyte in a window.
    expect(many < 130, `the display has ${many} MB after 20 casts, and had ${few} after two`)
    return `${few} MB after two casts, ${many} after twenty`
  },

  async 'a picture from a link is known to be a picture'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Hallway', relay, '[policy]\napproval = "open"\n')
    const sam = await Person.arrive(browser)
    await sam.scan(receiver)
    await sam.playLink(`${media.origin}/plan.png`)
    const { cast } = await receiver.waitFor('the picture', status => status.cast.state === 'playing')
    // Only then does it end after an hour, as nobody presses stop on a picture.
    expect(cast.media?.mime === 'image/png' && !cast.media.live && cast.media.position === 0, `it is taken for a film: ${JSON.stringify(cast.media)}`)
    await sam.reads(/Hallway/)
    // GStreamer has a way to get stuck on these for ever. The one that comes with our installer has another.
    await sam.playLink(`${media.origin}/wave.gif`)
    if (WINDOWS) await receiver.waitFor('the moving picture', ({ cast }) => cast.state === 'playing' && cast.media?.mime === 'image/gif', 5000)
    else await sam.reads(/cannot play|could not/i, 5000)
  },

  async 'media that cannot be played says so'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Attic', relay, '[policy]\napproval = "open"\n')
    const sam = await Person.arrive(browser)
    await sam.scan(receiver)
    await sam.playLink(`${media.origin}/missing.mp4`)
    await receiver.waitFor('the failure', ({ cast }) => cast.error?.code === 'load_failed')
    await until('words about it', async () => /could not|cannot|can’t|can't/i.test(await sam.page.locator('body').innerText()))
    await receiver.waitFor('the home screen again', ({ showing }) => showing === 'home')
  },

  async 'from another computer, over the certificate the relay made'({ world, browser }) {
    const relay = await world.relayOnTheNetwork()
    const receiver = await world.receiver('Workshop', relay, '[policy]\napproval = "open"\n')
    const sam = await Person.arrive(browser)
    await sam.openPattern()
    await sam.typeCode(relay, receiver)
    await sam.click('Share this screen')
    await receiver.waitFor('the picture', ({ cast }) => cast.state === 'playing')
    await until('pictures', () => readFrames(receiver.frames).length > 20)
    await sam.click('Stop sharing')
    await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
  },

  async 'mirror through a TURN server'({ world, browser }) {
    const relay = await world.relay(await world.turn())
    const receiver = await world.receiver('Annexe', relay, '[policy]\napproval = "open"\n')
    const sam = await Person.arrive(browser)
    await sam.openPattern()
    await sam.scan(receiver, { extra: '&ice=relay' })
    await sam.click('Share this screen')
    await receiver.waitFor('the picture', ({ cast }) => cast.state === 'playing')
    await Bun.sleep(4000)
    const seen = measure(readFrames(receiver.frames))
    expect(seen.median < TURN_LATENCY_LIMIT, `the picture is ${seen.median} ms late`)
    return `${seen.width}x${seen.height} at ${seen.fps} fps, ${seen.median} ms from drawn to decoded (95%: ${seen.p95} ms)`
  },

  async 'a mirror can pause, and goes on after a pause'({ world, relay, browser }) {
    const receiver = await world.receiver('Gallery', relay, '[policy]\napproval = "open"\n')
    const ana = await Person.arrive(browser)
    await ana.openPattern()
    await ana.scan(receiver)
    await ana.click('Share this screen')
    const { cast } = await receiver.waitFor('the picture', status => status.cast.state === 'playing')
    await ana.click('Pause')
    // Longer than the 15 seconds after which a lost connection ends a cast.
    await Bun.sleep(17_000)
    const paused = await receiver.status()
    expect(paused.showing === 'cast' && paused.cast.state === 'playing' && paused.cast.session?.sid === cast.session?.sid, `a pause ended the cast: ${JSON.stringify(paused.cast)}`)
    const before = readFrames(receiver.frames).length
    await ana.click('Resume')
    await until('pictures again', () => readFrames(receiver.frames).length > before + 20)
  },

  async 'a mirror mends itself when its connection breaks'({ world, relay, browser }) {
    const receiver = await world.receiver('Terrace', relay, '[policy]\napproval = "open"\n')
    const sam = await Person.arrive(browser)
    await sam.openPattern()
    await sam.scan(receiver)
    await sam.click('Share this screen')
    const { cast } = await receiver.waitFor('the picture', status => status.cast.state === 'playing')
    await until('pictures', () => readFrames(receiver.frames).length > 20)
    expect((await sam.breakConnection()) === 1, 'there was more than one connection to begin with')
    await until('a second connection', () => sam.page.evaluate(() => (window as unknown as { connections: RTCPeerConnection[] }).connections[1]?.connectionState === 'connected'))
    await receiver.waitFor('the same cast to go on', status => status.cast.state === 'playing' && status.cast.session?.sid === cast.session?.sid)
    const before = readFrames(receiver.frames).length
    await until('pictures again', () => readFrames(receiver.frames).length > before + 20)
    expect((await receiver.status()).showing === 'cast', 'the display went home')
  },

  async 'a mirror goes on although one packet in fifty is lost'({ world, relay, browser }) {
    const { given, frames, longest } = await throughPoor({ world, relay, browser }, { loss: 0.02 })
    expect(frames > given * 0.8, `${frames} of ${given} pictures were shown`)
    expect(longest < 1500, `the picture stood still for ${longest} ms`)
    return `${frames} of ${given} pictures, never more than ${longest} ms between two`
  },

  async 'a slow network makes a mirror slower and does not stop it'({ world, relay, browser }) {
    const { given, frames, whole, longest } = await throughPoor({ world, relay, browser }, { rate: 600 })
    expect(frames > given * 0.6, `${frames} of ${given} pictures were shown`)
    expect(longest < 4000, `the picture stood still for ${longest} ms`)
    expect(whole <= 3, `the browser had to send ${whole} whole pictures`)
    return `${frames} of ${given} pictures, ${whole} of them whole, never more than ${longest} ms between two`
  },

  async 'a mirror gets through a network that is very slow and loses packets'({ world, relay, browser }) {
    const { given, frames, whole, longest } = await throughPoor({ world, relay, browser }, { rate: 300, loss: 0.05 })
    // Until the first whole picture is there, which can take five seconds, the others are sent for nothing.
    expect(frames > 30, `${frames} of ${given} pictures were shown`)
    expect(longest < 6000, `the picture stood still for ${longest} ms`)
    return `${frames} of ${given} pictures, ${whole} of them whole, never more than ${longest} ms between two`
  },

  async 'a cast outlives a restart of the relay'({ world, relay, browser }) {
    const receiver = await world.receiver('Foyer', relay, '[policy]\napproval = "open"\n')
    const sam = await Person.arrive(browser)
    await sam.openPattern()
    await sam.scan(receiver)
    await sam.click('Share this screen')
    await receiver.waitFor('the picture', ({ cast }) => cast.state === 'playing')
    await until('pictures', () => readFrames(receiver.frames).length > 20)
    await relay.stop()
    await receiver.waitFor('the receiver to notice', status => !status.relay.online)
    const before = readFrames(receiver.frames).length
    await until('pictures without a relay', () => readFrames(receiver.frames).length > before + 30)
    await relay.start()
    await receiver.waitFor('the relay again', status => status.relay.online, 40_000)
    await sam.click('Stop sharing')
    await receiver.waitFor('the home screen', ({ showing, pairing }) => showing === 'home' && Boolean(pairing.code), 40_000)
  },

  async 'on the same network a cast needs no relay'({ world, relay, browser }) {
    if (relay.origin.startsWith('https:')) throw new NotRun('a page from https may not talk to a display itself')
    const receiver = await world.receiver('Shed', relay, '[policy]\napproval = "open"\n')
    const sam = await Person.arrive(browser)
    const sockets: string[] = []
    sam.page.on('websocket', socket => sockets.push(new URL(socket.url()).host))
    await sam.openPattern()
    await sam.scan(receiver, { via: 'network' })
    await sam.page.getByRole('button', { name: 'Share this screen' }).waitFor()
    await until('a socket to the display itself', () => sockets.some(host => host !== new URL(relay.origin).host))
    await relay.stop()
    await sam.click('Share this screen')
    await receiver.waitFor('the picture', ({ cast }) => cast.state === 'playing')
    await until('pictures', () => readFrames(receiver.frames).length > 20)
    await sam.click('Stop sharing')
    await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
  },

  async 'a display that is off is said to be off, and so is a relay'({ world, relay, browser }) {
    const receiver = await world.receiver('Lounge', relay)
    const sam = await Person.arrive(browser)
    await sam.openPattern()
    await sam.scan(receiver)
    await sam.click('Share this screen')
    await receiver.approve()
    await receiver.waitFor('the picture', ({ cast }) => cast.state === 'playing')
    await sam.click('Stop sharing')
    await sam.reads(/Share to/)

    await world.unplug('Lounge')
    await sam.page.goto(`${relay.origin}/send`)
    await sam.click('Lounge')
    await sam.reads(/Lounge is (off|not)|not connected|offline|switched off/i, 14_000)
    const second = await sam.anotherTab()
    await second.page.goto(`${relay.origin}/send`)
    await second.page.getByRole('button', { name: 'Lounge' }).waitFor()
    await relay.stop()
    await second.click('Lounge')
    await second.reads(/internet|connect|reach/i, 26_000)
  },

  async 'the display asks once something has been chosen, and not at all when nothing is'({ world, relay, browser }) {
    const receiver = await world.receiver('Parlour', relay)
    const sam = await Person.arrive(browser)
    await sam.scan(receiver)
    // The browser's own box, which stays open until the test closes it.
    await sam.page.evaluate(() => {
      const { mediaDevices } = navigator
      const pick = mediaDevices.getDisplayMedia.bind(mediaDevices)
      const close = { with: (_: 'something' | 'nothing') => {} }
      mediaDevices.getDisplayMedia = options => new Promise((resolve, reject) => {
        close.with = what => what === 'something' ? resolve(pick(options)) : reject(new DOMException('Permission denied', 'NotAllowedError'))
      })
      Object.assign(window, { box: close })
    })
    const close = (what: 'something' | 'nothing') => sam.page.evaluate(what => (window as unknown as { box: { with(what: string): void } }).box.with(what), what)
    await sam.openPattern()
    await sam.click('Share this screen')
    await sam.reads(/Choose what to share/)
    await Bun.sleep(2000)
    expect((await receiver.status()).approval === null, 'the display asked while the box was open')
    await close('nothing')
    await sam.reads(/Share to/)
    await Bun.sleep(1000)
    expect((await receiver.status()).approval === null, 'the display asked though nothing was chosen')
    await sam.click('Share this screen')
    await Bun.sleep(500)
    await close('something')
    await receiver.approve()
    await receiver.waitFor('the picture', ({ cast }) => cast.state === 'playing')
  },

  async 'a display that has forgotten a browser asks about it only after a choice'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Veranda', relay)
    const sam = await Person.arrive(browser)
    const used = (await receiver.waitFor('a code', ({ pairing }) => Boolean(pairing.code))).pairing.url
    await sam.scan(receiver)
    await sam.playLink(`${media.origin}/film.mp4`)
    await receiver.approve()
    await sam.reads(/^Playing on Veranda/)
    await sam.click(/^Stop/)
    // The link that was used stays on the screen until the relay has given the next code.
    await receiver.waitFor('the home screen with a new code', ({ showing, pairing }) => showing === 'home' && Boolean(pairing.code) && pairing.url !== used)
    // It is forgotten while its page is somewhere else, so it does not hear about it.
    await sam.page.goto('about:blank')
    await receiver.forgetAll()
    await sam.scan(receiver)
    await sam.reads(/^Share to Veranda/)
    await Bun.sleep(1500)
    expect((await receiver.status()).approval === null, 'the display asked before anything was chosen')
    await sam.playLink(`${media.origin}/film.mp4`)
    await receiver.approve()
    await sam.reads(/^Playing on Veranda/)
  },

  async 'the display asks about the name that the page has just been given, by link and by code'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Workshop', relay)
    for (const [name, come] of [
      ['Mia', (person: Person) => person.scan(receiver)],
      ['Sam’s laptop', (person: Person) => person.typeCode(relay, receiver)],
    ] as const) {
      const person = await Person.arrive(browser)
      await come(person)
      await person.reads(/^Share to/)
      await person.click('Change')
      await person.page.getByLabel('What displays call this browser').fill(name)
      await person.click('Save')
      await person.see(`Displays call this browser ${name}`)
      await person.playLink(`${media.origin}/film.mp4`)
      const { approval } = await receiver.waitFor('the question', ({ approval }) => approval !== null)
      expect(approval!.name === name, `the display asks about ${approval!.name}`)
      await person.see(new RegExp(`^${name}\\s+wants to share here`))
      await receiver.approve()
      await person.reads(/^Playing on Workshop/)

      // One that knows this browser hears about another name as well, without a question.
      await person.click(/^Stop/)
      await person.reads(/^Share to Workshop/)
      await person.click('Change')
      await person.page.getByLabel('What displays call this browser').fill(`${name} again`)
      await person.click('Save')
      await until('the new name on the display', async () => (await receiver.names()).includes(`${name} again`))
      await person.leave()
    }
  },

  async 'a display that is switched off says so to the page, and is there again when it is back'({ world, relay, browser }) {
    const receiver = await world.receiver('Gallery', relay)
    const sam = await Person.arrive(browser)
    await sam.openPattern()
    await sam.scan(receiver)
    await sam.click('Share this screen')
    await receiver.approve()
    await sam.reads(/^Your .* is on Gallery/)
    await world.switchOff('Gallery')
    await sam.reads(/^Gallery was switched off/, 5000)
    await sam.page.getByRole('button', { name: 'Forget Gallery' }).waitFor()
    await world.receiver('Gallery', relay)
    await sam.reads(/^Share to Gallery/, 25_000)
  },

  async 'a display that has lost its power is not said to be playing, and comes back by itself'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Attic', relay)
    const ana = await Person.arrive(browser)
    await ana.scan(receiver)
    await ana.playLink(`${media.origin}/film.mp4`)
    await receiver.approve()
    await ana.reads(/^Playing on Attic/)
    await world.unplug('Attic')
    await ana.reads(/^The connection to Attic dropped/, 25_000)
    expect(!(await ana.page.locator('main').innerText()).includes('goes on without it'), 'the page still says that the film goes on')
    await world.receiver('Attic', relay)
    await ana.reads(/^Share to Attic/, 25_000)
  },

  async 'the page says who stopped a cast, and nothing false about one that was stopped on it'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Pantry', relay)
    const ana = await Person.arrive(browser)
    const text = () => ana.page.locator('main').innerText()
    await ana.openPattern()
    await ana.scan(receiver)
    await ana.playLink(`${media.origin}/film.mp4`)
    await receiver.approve()
    await ana.reads(/^Playing on Pantry/)
    await receiver.end()
    await ana.reads(/^Share to Pantry/)
    // The display says that nothing is on right after it has said who ended it.
    await Bun.sleep(2000)
    expect((await text()).includes('Someone stopped it on Pantry.'), `the page does not say why it is over: ${await text()}`)

    await ana.click('Share this screen')
    await ana.reads(/ is on Pantry$/)
    await ana.page.evaluate(() => {
      const said: string[] = []
      Object.assign(window, { said })
      new MutationObserver(() => said.push(document.querySelector('main')!.innerText)).observe(document.querySelector('main')!, { childList: true, subtree: true, characterData: true, attributes: true })
    })
    await ana.click('Stop sharing')
    await ana.reads(/^Share to Pantry/)
    await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
    const said = await ana.page.evaluate(() => (window as unknown as { said: string[] }).said)
    const wrong = said.find(words => /goes on without it|Playing on|Loading on/.test(words))
    expect(!wrong, `after Stop sharing the page said: ${wrong}`)

    await receiver.call('PUT', 'display', { name: 'Larder' })
    await ana.reads(/^Share to Larder/, 3000)
  },

  async 'a display that loses its power while it asks is not waited for'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Shed', relay)
    const ana = await Person.arrive(browser)
    await ana.scan(receiver)
    await ana.playLink(`${media.origin}/film.mp4`)
    await ana.reads(/^Type the number Shed shows/)
    await world.unplug('Shed')
    await ana.reads(/^The connection to Shed dropped/, 5000)
    // The question is up for a minute, and nobody can answer it any more after that.
    await ana.reads(/^Shed is not online/, 62_000)
  },

  async 'cancelling works at any moment, and the link is good for another try'({ world, relay, browser }) {
    const receiver = await world.receiver('Nook', relay)
    const sam = await Person.arrive(browser)
    await sam.openPattern()
    await sam.scan(receiver)
    await sam.click('Share this screen')
    await receiver.waitFor('the question', ({ approval }) => approval !== null)
    await sam.click('Cancel')
    await receiver.waitFor('the question to go away', ({ approval }) => approval === null)
    // The browser's own stop button does the same, here by closing the shared tab.
    await sam.reads(/Share to/)
    await sam.click('Share this screen')
    await receiver.waitFor('the question again', ({ approval }) => approval !== null)
    await sam.page.context().pages()[1]!.close()
    await receiver.waitFor('the question to go away again', ({ approval }) => approval === null)
    await sam.reads(/Share to/)
    await sam.openPattern()
    await sam.click('Share this screen')
    await receiver.approve()
    await receiver.waitFor('the picture', ({ cast }) => cast.state === 'playing')

    // Once accepted, a cancelled link never starts playing.
    await sam.click('Stop sharing')
    await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
    await sam.page.evaluate(() => {
      const send = WebSocket.prototype.send
      WebSocket.prototype.send = function (data) { setTimeout(() => send.call(this, data), 250) }
    })
    await sam.playLink('http://127.0.0.1:9/film.mp4')
    await sam.click('Cancel')
    await Bun.sleep(3000)
    const { cast } = await receiver.status()
    expect(cast.state === 'idle', `the display went on with a cancelled cast: ${JSON.stringify(cast)}`)
    await sam.reads(/Share to/)
  },

  async 'a cast that ended while nobody was looking is not shown as running'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Library', relay)
    const sam = await Person.arrive(browser)
    await sam.scan(receiver)
    await sam.playLink(`${media.origin}/film.mp4`)
    await receiver.approve()
    await receiver.waitFor('the film', ({ cast }) => cast.state === 'playing')

    // The same person stops it from another tab.
    const other = await sam.anotherTab()
    await other.page.goto(`${relay.origin}/send`)
    await other.click('Library')
    await other.click(/^Stop/)
    await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
    await sam.reads(/Share to/, 3000)

    // Someone ends it on the display while this browser has no connection.
    await sam.playLink(`${media.origin}/film.mp4`)
    await receiver.waitFor('the film again', ({ cast }) => cast.state === 'playing')
    await relay.stop()
    await receiver.end()
    await relay.start()
    await sam.reads(/Share to/, 45_000)
  },

  async 'a laptop that wakes up finds its way back within seconds'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Loft', relay, '[policy]\napproval = "open"\n')
    const ana = await Person.arrive(browser)
    await ana.scan(receiver)
    await ana.playLink(`${media.origin}/film.mp4`)
    await receiver.waitFor('the film', ({ cast }) => cast.state === 'playing')
    await ana.page.getByRole('button', { name: 'Pause', exact: true }).waitFor()
    const before = await ana.sleepAndWake()
    await ana.click(/^Pause$/)
    await until('another socket', async () => (await ana.sockets()) > before, 5000)
    await receiver.waitFor('the pause', ({ cast }) => cast.state === 'paused', 10_000)
  },

  async 'a page from the local API covers a film and gives it back'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Canteen', relay, '[policy]\napproval = "open"\n')
    const sam = await Person.arrive(browser)
    await sam.scan(receiver)
    await sam.playLink(`${media.origin}/film.mp4`)
    await receiver.waitFor('the film', ({ cast }) => cast.state === 'playing')
    await receiver.show(`${media.origin}/`, 60)
    await receiver.waitFor('the page', ({ showing, cast }) => showing === 'show' && cast.state === 'paused' && cast.hidden === 'page')
    await receiver.show(`${media.origin}/`, 0)
    await receiver.waitFor('the film again', ({ showing, cast }) => showing === 'cast' && cast.state === 'playing' && !cast.hidden)
  },

  async 'the display asks for a number when nobody can press a button on it'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Corridor', relay, '[policy]\napproval_method = "number"\n')
    const ana = await Person.arrive(browser)
    await ana.scan(receiver)
    await ana.playLink(`${media.origin}/film.mp4`)
    const { approval } = await receiver.waitFor('the question', status => status.approval?.method === 'number')
    expect(approval?.number, 'the local API does not say which number is on the display')
    await ana.see(/type the number/i)
    await ana.page.keyboard.type(approval.number)
    await receiver.waitFor('the film', ({ cast }) => cast.state === 'playing')
  },

  async 'the status is what its description says, and nothing more'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Den', relay, '[policy]\napproval_method = "number"\n[place]\nname = "Chicago"\nlatitude = 41.88\nlongitude = -87.63\ncountry = "US"\n[weather]\nservice = "http://127.0.0.1:9/"\n')
    const check = async (when: string) => {
      const complaints = complaintsAboutStatus(await receiver.status())
      expect(!complaints.length, `${when}: ${complaints.join('; ')}`)
    }
    await receiver.waitFor('an answer about the weather', status => (status as unknown as { weather: { problem: string | null } }).weather.problem !== null)
    await check('at home')
    const ana = await Person.arrive(browser)
    await ana.scan(receiver)
    await ana.playLink(`${media.origin}/film.mp4`)
    const { approval } = await receiver.waitFor('the question', status => status.approval !== null)
    await check('while it asks')
    await ana.see(/type the number/i)
    await ana.page.keyboard.type(approval!.number!)
    const { cast } = await receiver.waitFor('the film', ({ cast }) => cast.state === 'playing')
    // The display tells its senders only every nine seconds, and they count on by themselves.
    await receiver.waitFor('the position of now', status => status.cast.media!.position > cast.media!.position + 1000, 4000)
    await receiver.show(`${media.origin}/`, 60)
    await check('with a page over a film')
  },

  async 'someone else is asked before a cast is replaced'({ world, relay, browser, media }) {
    const receiver = await world.receiver('Hall', relay, '[policy]\napproval = "open"\n')
    const [sam, ana] = await Promise.all([Person.arrive(browser), Person.arrive(browser)])
    await sam.scan(receiver)
    await sam.playLink(`${media.origin}/film.mp4`)
    const first = await receiver.waitFor('the film', ({ cast }) => cast.state === 'playing')
    await ana.openPattern()
    await ana.scan(receiver)
    await ana.click('Share this screen')
    await ana.page.getByRole('button', { name: 'Replace it' }).waitFor()
    expect((await receiver.status()).cast.session?.sid === first.cast.session?.sid, 'the film was replaced without asking')
    await ana.click('Replace it')
    await receiver.waitFor('the new cast', ({ cast }) => cast.session?.mode === 'mirror' && cast.state === 'playing')
    await until('the first sender to be told', async () => /replaced|instead|showing/i.test(await sam.page.locator('body').innerText()))
  },
}

const wanted = process.argv[2]?.toLowerCase()
const chosen = Object.entries(tests).filter(([name]) => !wanted || name.toLowerCase().includes(wanted))
if (!chosen.length) throw new Error(`No test has "${wanted}" in its name`)

const shared = new World()
const media = await serveMedia(`${shared.folder}/media`)
let failures = 0
let skipped = 0

async function run([name, test]: [string, Test]): Promise<void> {
  const world = new World()
  const browser = await startBrowser()
  const started = performance.now()
  let failed = false
  try {
    const relay = await world.relay()
    const note = await test({ world, relay, browser, media })
    console.log(`ok    ${name} (${Math.round(performance.now() - started)} ms)${note ? `\n      ${note}` : ''}`)
  } catch (error) {
    if (error instanceof NotHere || (error instanceof NotRun && !process.env['CI'])) {
      skipped++
      console.log(`skip  ${name}: ${error.message}`)
    } else {
      failed = true
      failures++
      console.log(`FAIL  ${name}\n      ${error instanceof Error ? error.message : error}\n${complaints(browser)}${world.logs()}`)
      for (const [at, page] of browser.contexts().flatMap(context => context.pages()).entries()) {
        await page.screenshot({ path: `${world.folder}/page-${at}.png` }).catch(() => {})
      }
    }
  }
  await browser.close()
  await world.close(failed || Boolean(process.env['KEEP']))
}

// Those that measure delays first and one by one, then the others side by side.
const measured = chosen.filter(([name]) => TIMED.has(name))
const rest = chosen.filter(([name]) => !TIMED.has(name))
for (const one of measured) await run(one)
await Promise.all(Array.from({ length: Number(process.env['JOBS'] ?? 3) }, async () => {
  for (let next = rest.shift(); next; next = rest.shift()) await run(next)
}))
media.close()
await shared.close(false)
console.log(failures ? `${failures} of ${chosen.length} failed` : `${chosen.length - skipped} passed${skipped ? `, ${skipped} not run` : ''}`)
process.exit(failures ? 1 : 0)
