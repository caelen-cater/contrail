/**
 * The phone and tablet app on an emulator, with a real server, the receiver for Linux and a finger on the glass.
 *
 *   bun apps/android/e2e/phone-run.ts <debug apk> [folder for pictures] [release apk]
 *   ONLY=mirror bun apps/android/e2e/phone-run.ts ...     only the steps with "mirror" in their name
 *   BEFOREHAND=1 bun apps/android/e2e/phone-run.ts ...    says yes to filming the screen before Android asks
 *
 * adb has to see one device, and it has to reach this computer by its address on the network.
 */
import { $ } from 'bun'
import { writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import type { Browser } from 'playwright'
import { PNG } from 'pngjs'
import { Person, startBrowser } from '../../../e2e/src/browser.ts'
import { type Frame, latency, readFrames } from '../../../e2e/src/frames.ts'
import { serveMedia } from '../../../e2e/src/media.ts'
import { suite } from '../../../e2e/src/suite.ts'
import { PipeWire, TV } from '../../../e2e/src/pipewire.ts'
import { until, World } from '../../../e2e/src/world.ts'
import { APP, Phone } from './phone.ts'
import { look } from './tv.ts'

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

const near = (value: number | undefined, wanted: number, by: number) => value !== undefined && Math.abs(value - wanted) <= by

const world = new World()
const relay = await world.relayOnTheNetwork()
const made = await serveMedia(join(world.folder, 'media'))
const films = Bun.serve({
  port: 0,
  hostname: '0.0.0.0',
  fetch: request => fetch(new URL(new URL(request.url).pathname, made.origin), { method: request.method, headers: request.headers }),
})
/** For the display on this computer. The other one is for a display on the phone. */
const film = `${made.origin}/film.mp4`
const filmFromAfar = `http://${here}:${films.port}/film.mp4`
/** The speakers of the display, which nobody hears but the test. Without them there is no test of the sound. */
const speakers = await PipeWire.start(world).catch(error => {
  console.log(`no test of the sound: ${(error as Error).message}`)
  return undefined
})
const { XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS, PULSE_SERVER } = (speakers?.env ?? {}) as Record<string, string>
const tv = await world.receiver('Kitchen TV', relay, undefined, speakers && { XDG_RUNTIME_DIR: XDG_RUNTIME_DIR!, DBUS_SESSION_BUS_ADDRESS: DBUS_SESSION_BUS_ADDRESS!, PULSE_SERVER: PULSE_SERVER!, PULSE_SINK: TV })
const phone = await Phone.on(folder)
const sdk = Number((await phone.shell('getprop', 'ro.build.version.sdk').text()).trim())
console.log(`A server at ${relay.origin}, Android with API ${sdk}`)
await $`adb install -r -g ${apk}`.quiet()

/** What the display has decoded since a moment, and how late it was. */
const decodedSince = (at: number, clock: number) => {
  const frames = readFrames(tv.frames).filter(frame => frame.at / 1000 >= at)
  const late = frames.map(frame => latency(frame)).filter(time => time !== null).map(time => {
    // The time in the picture is that of the phone.
    const real = time + clock
    return real > 0x800000 ? real - 0x1000000 : real
  }).sort((a, b) => a - b)
  const seconds = frames.length > 1 ? (frames.at(-1)!.at - frames[0]!.at) / 1e6 : 0
  return { frames, readable: late.length, late: late[Math.floor(late.length / 2)] ?? NaN, p95: late[Math.floor(late.length * 0.95)] ?? NaN, fps: seconds ? (frames.length - 1) / seconds : 0 }
}

/** Puts a picture that has arrived on the display with the others, for whoever wonders what is wrong with it. */
function keep({ pixels, width, height, at }: Frame, name: string): void {
  const picture = new PNG({ width: 640, height: pixels.length / 640 })
  for (let i = 0; i < pixels.length; i++) picture.data.set([pixels[i]!, pixels[i]!, pixels[i]!, 255], i * 4)
  writeFileSync(join(folder, `${name}-${at}-${width}x${height}.png`), PNG.sync.write(picture))
}

/** How much the picture on the display varies. One plain colour is nought. */
const varied = () => {
  const { pixels } = readFrames(tv.frames).at(-1)!
  const mean = pixels.reduce((sum, value) => sum + value, 0) / pixels.length
  return Math.sqrt(pixels.reduce((sum, value) => sum + (value - mean) ** 2, 0) / pixels.length)
}

const idle = () => tv.waitFor('the home screen', ({ showing, cast }) => showing === 'home' && cast.state === 'idle', 20_000)

/** What the phone says about the pictures that it sends. */
const sending = async () => (await $`adb logcat -d -s Contrail:I`.quiet().nothrow().text()).split('\n').filter(line => line.includes('sending: ')).slice(-3).map(line => line.replace(/.*sending: /, '')).join('; ')

/** The display again, from wherever the last step has left the phone. */
async function atTheDisplay(): Promise<void> {
  if (phone.view?.scene === 'ready' && phone.view.display?.name === 'Kitchen TV') return phone.front()
  await phone.say('stop')
  await phone.say('home')
  await phone.scene('home')
  await phone.front()
  await phone.tap('Kitchen TV')
  await phone.scene('ready', 'remote')
}

/** Says yes at the display, once the phone and its emulator have come so far. */
const approve = () => until('someone to ask', async () => (await tv.status()).approval, 120_000).then(() => tv.approve())

/** Shares the screen, unless it is shared already. */
async function share(): Promise<void> {
  if (phone.view?.scene === 'mirror') return
  // A display that does not know the phone yet has not said its name.
  if (phone.view?.scene === 'ready') await phone.front()
  else await atTheDisplay()
  // On a slow emulator the part of the system that asks may hang and be ended, and our app with it.
  for (let i = 1; ; i++) {
    await phone.tap('Share this screen')
    try {
      await phone.agreeToFilm()
      break
    } catch (error) {
      if (i === 6) throw error
      await phone.front()
      await phone.scene('ready')
    }
  }
  await phone.scene('mirror')
}

/** At the display again, but as somebody whom it does not know. */
async function atTheDisplayAsAStranger(): Promise<void> {
  const known = phone.view?.displays.find(({ name, known }) => known && name === 'Kitchen TV')
  await phone.say('home')
  if (known) await phone.say(`forget ${known.id}`)
  await Bun.sleep(1500)
  await phone.say(`open ${(await tv.status()).pairing.url}`)
  await phone.scene('ready')
  await phone.front()
}

/** Nothing of the app films the screen or keeps it lit. */
const atRest = () => until('the app to come to rest', async () => {
  const services = await phone.shell('dumpsys', 'activity', 'services', APP).text()
  const power = await phone.shell('dumpsys', 'power').text()
  // Newer versions list what was held in the past as well.
  const held = /Wake Locks: size=\d+([\s\S]*?)(Suspend Blockers|\n\n)/.exec(power)?.[1] ?? ''
  return !(services.includes('SharingService') && /isForeground=true/.test(services)) && !held.includes('contrail:sharing')
}, 15_000)

/** Pulls down the notifications, until ours is there. A keyboard that is just coming up pushes them back. */
async function notifications(words: string | RegExp): Promise<void> {
  for (let i = 1; ; i++) {
    await phone.shell('cmd', 'statusbar', 'expand-notifications')
    try {
      await phone.find(words, 8000)
      return
    } catch (error) {
      if (i === 6) throw error
    }
  }
}

/** Puts a file where photos and films are, and gives its address there. */
async function inTheGallery(name: string, kind: 'images' | 'video'): Promise<string> {
  const path = `/sdcard/${kind === 'images' ? 'Pictures' : 'Movies'}/${name}`
  await phone.shell('mkdir', '-p', path.slice(0, path.lastIndexOf('/')))
  await $`adb push ${join(made.folder, name)} ${path}`.quiet()
  await phone.shell('content', 'call', '--method', 'scan_volume', '--uri', 'content://media', '--arg', 'external_primary').nothrow()
  await phone.shell('am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', `file://${path}`).nothrow()
  const all = `content://media/external/${kind}/media`
  const id = await until(`${name} in the gallery`, async () => /_id=(\d+)/.exec(await phone.shell('content', 'query', '--uri', all, '--projection', '_id:_display_name', '--where', `"_display_name='${name}'"`).text())?.[1], 30_000)
  return `${all}/${id}`
}

/** "Send to Contrail" in the share sheet of another app, which lends the file for as long as our screen is there. */
const shareFile = (address: string, type: string) =>
  phone.shell('am', 'start', '-W', '-a', 'android.intent.action.SEND', '-d', address, '-t', type, '--eu', 'android.intent.extra.STREAM', address, '--grant-read-uri-permission', '-n', `${APP}/sh.contrail.phone.MainActivity`)

/**
 * Makes one network of the phone and this computer, as at home. An emulator sits behind a network of its own, so
 * whatever is meant for the phone's address there is taken to the app through adb. Neither the phone nor the display
 * knows of it. The way takes the place of a Wi-Fi, and nothing else is different.
 */
async function oneNetwork(): Promise<() => Promise<void>> {
  const uid = /uid:(\d+)/.exec(await phone.shell('pm', 'list', 'packages', '-U', APP).text())![1]!
  const waysIn = new Map<number, number>()
  const wayIn = async () => {
    const sockets = await phone.shell('cat', '/proc/net/tcp6', '/proc/net/tcp').nothrow().text()
    // 0A is the state of a port that somebody waits at.
    const port = sockets.split('\n').map(line => line.trim().split(/\s+/)).find(([, , , state, , , , owner]) => state === '0A' && owner === uid)?.[1]
    if (!port) throw new Error('the app waits at no port')
    const there = parseInt(port.split(':').at(-1)!, 16)
    if (!waysIn.has(there)) waysIn.set(there, Number((await $`adb forward tcp:0 tcp:${there}`.quiet().text()).trim()))
    return waysIn.get(there)!
  }
  const server = createServer(async socket => {
    socket.pause().on('error', () => socket.destroy())
    try {
      const there = connect(await wayIn(), '127.0.0.1')
      there.on('error', () => socket.destroy()).on('close', () => socket.destroy())
      socket.on('close', () => there.destroy())
      socket.pipe(there).pipe(socket)
    } catch (error) {
      console.log(`      nobody at the phone to take it: ${(error as Error).message}`)
      socket.destroy()
    }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  const rule = ['OUTPUT', '-d', '10.0.2.0/24', '-p', 'tcp', '-j', 'REDIRECT', '--to-ports', String(port)]
  await $`sudo iptables -t nat -A ${rule}`.quiet()
  return async () => {
    await $`sudo iptables -t nat -D ${rule}`.quiet()
    server.close()
    for (const way of waysIn.values()) await $`adb forward --remove tcp:${way}`.quiet().nothrow()
  }
}

let browser: Browser | undefined

const steps: Record<string, () => Promise<string | void>> = {
  async 'the first start'() {
    await phone.open({ server: relay.host, name: 'Sam’s phone', hour: '13.0' }, { forget: true })
    await phone.find(/^(Share to a display|On this network)$/)
    await Bun.sleep(4000)
    const picture = await phone.picture('start')
    expect(look(picture, [0.1, 0.1, 0.9, 0.4]).varied > 0.005 && look(picture, [0.1, 0.1, 0.9, 0.4]).light > 0.15, 'there is no sky')
  },

  async 'a no on the display, while the phone still asks what to share'() {
    await atTheDisplayAsAStranger()
    await phone.tap('Share this screen')
    const { approval } = await tv.waitFor('the question', ({ approval }) => approval !== null, 60_000)
    await tv.call('POST', 'approval', { id: approval!.id, allow: false })
    await phone.scene('trouble')
    // The question of the system is still there, and the person says yes to it.
    await phone.agreeToFilm()
    await Bun.sleep(1500)
    await atRest()
    const { cast } = await tv.status()
    expect(cast.state === 'idle', `the display shows ${JSON.stringify(cast)}`)
    expect(phone.view?.failure?.reason === 'declined', `the phone says ${JSON.stringify(phone.view?.failure)}`)
    const said = await $`adb logcat -d -s Contrail:I`.quiet().nothrow().text()
    expect(said.includes('the screen was let go of'), 'the test did not get as far as filming the screen')
    await phone.front()
    await phone.picture('declined')
  },

  async 'stop in the notification, while the display still asks'() {
    const asking = 'Putting your screen on Kitchen TV'
    const askAndStop = async () => {
      await atTheDisplayAsAStranger()
      await phone.tap('Share this screen')
      await phone.agreeToFilm()
      // This display has no buttons to press, so it may show a number.
      await phone.scene('approve', 'number')
      await tv.waitFor('the question', ({ approval }) => approval !== null, 60_000)
      // The keyboard for the number comes up at about the same time, and can take the notifications away again.
      // A look at the screen takes a slow emulator seconds, so there is one a turn.
      let seen = false
      while ((await tv.status()).approval) {
        const nodes = await phone.nodes(), ours = nodes.find(({ text }) => text === asking)
        if (!ours) {
          await phone.shell('cmd', 'statusbar', 'expand-notifications')
          await Bun.sleep(700)
          continue
        }
        if (!seen) await phone.picture('notification-asking')
        seen = true
        const next = (words: RegExp) => nodes.filter(({ text, label }) => words.test(text) || words.test(label)).sort((a, b) => Math.abs(a.y - ours.y) - Math.abs(b.y - ours.y))[0]
        const key = next(/^Stop$/i) ?? next(/^Expand/i)
        if (key) await phone.shell('input', 'tap', String(Math.round(key.x)), String(Math.round(key.y)))
        await Bun.sleep(1000)
      }
      await phone.shell('cmd', 'statusbar', 'collapse')
      await phone.scene('ready')
    }
    try { await askAndStop() } catch (error) {
      // A display asks for a minute. An emulator that needs longer for all this gets a second one.
      console.log(`      once more, because the question had run out: ${(error as Error).message.slice(0, 120)}`)
      await phone.shell('cmd', 'statusbar', 'collapse')
      await phone.say('home')
      await phone.scene('home')
      await phone.front()
      await askAndStop()
    }
    await atRest()
    await phone.scene('ready')
    await Bun.sleep(1500)
    expect((await tv.status()).cast.state === 'idle', 'the screen went up after all')
    await phone.say('home')
    await phone.scene('home')
    await phone.front()
  },

  async 'a mirror by typed code, with someone at the display saying yes'() {
    await phone.tap('Type a code')
    await Bun.sleep(1200)
    await phone.picture('code')
    const { code } = (await tv.status()).pairing
    await phone.typeInto('Code on the display', code!.replaceAll(' ', ''))
    await phone.scene('ready')
    expect((await tv.status()).approval === null, 'the display asked before anyone pressed Share')
    await Bun.sleep(1200)
    await phone.picture('ready')
    const approval = approve()
    await share()
    await approval
    await tv.waitFor('the picture', ({ cast }) => cast.state === 'playing' && cast.session?.mode === 'mirror')
    expect(phone.view?.display?.known, 'the display is not remembered')
    await Bun.sleep(1500)
    await phone.picture('mirror')
    await until('the screen on the display', () => readFrames(tv.frames).length > 3 && varied() > 10, 30_000)
      .catch(async error => { throw new Error(`${(error as Error).message}. ${readFrames(tv.frames).length} pictures came, the last one varies by ${varied()}. The phone: ${await sending()}`) })
  },

  async 'the mirror shows another app, on time and turned'() {
    await share()
    const asks = () => world.log('Kitchen TV').split('asking for a fresh one').length - 1
    const asked = asks()
    await phone.shell('settings', 'put', 'system', 'accelerometer_rotation', '0')
    const clock = await phone.clock()
    await phone.shell('am', 'start', '-W', '-n', `${APP}/sh.contrail.phone.PatternActivity`)
    await Bun.sleep(4000)
    const from = Date.now()
    await Bun.sleep(8000)
    // Without a graphics card there may be one a second. So the rate is told and not judged, and these are enough for the rest.
    await until('ten pictures', () => decodedSince(from, clock).frames.length >= 10, 25_000)
      .catch(async () => { throw new Error(`only ${decodedSince(from, clock).frames.length} pictures came out of the decoder. The phone: ${await sending()}`) })
    const seen = decodedSince(from, clock)
    const last = seen.frames.at(-1)
    expect(last!.width > last!.height && last!.width <= 1920 && last!.height <= 1080, `the picture is ${last!.width} by ${last!.height}`)
    if (seen.readable < seen.frames.length * 0.8) for (const frame of seen.frames.slice(-6)) keep(frame, 'arrived')
    expect(seen.readable >= seen.frames.length * 0.8, `${seen.frames.length - seen.readable} of ${seen.frames.length} pictures were damaged`)
    await phone.press('BACK')
    await phone.press('HOME')
    await phone.waitFor('the mirror to go on', view => view.scene === 'mirror')
    // A tablet lies on its side to begin with, and never turned.
    const [wide, high] = /Physical size: (\d+)x(\d+)/.exec(await phone.shell('wm', 'size').text())!.slice(1).map(Number) as [number, number]
    if (high > wide) await until('the picture to stand upright again', () => { const { width, height } = readFrames(tv.frames).at(-1)!; return height > width })
    return `${last!.width}x${last!.height} at ${seen.fps.toFixed(1)} a second, ${Math.round(seen.late)} ms from drawn to decoded (95%: ${Math.round(seen.p95)} ms), clocks ${Math.round(clock)} ms apart, ${asks() - asked} times a whole picture asked for`
  },

  async 'a screen on which nothing moves goes on, pauses, and stops from the notification'() {
    if (phone.view?.scene !== 'mirror') {
      await share()
      await phone.press('HOME')
    }
    await Bun.sleep(1500)
    const before = readFrames(tv.frames).length
    await Bun.sleep(4000)
    expect(readFrames(tv.frames).length - before >= 6, `only ${readFrames(tv.frames).length - before} pictures in 4 seconds`)
    await notifications(/Your screen is on Kitchen TV/)
    await Bun.sleep(800)
    await phone.picture('notification')
    // Some versions fold the buttons away.
    const nodes = await phone.nodes()
    if (!nodes.some(node => /^Stop$/i.test(node.text))) await phone.tap(/^Expand/i).catch(() => {})
    await phone.tap(/^Pause$/i)
    await phone.waitFor('the pause', view => view.showing?.held)
    await Bun.sleep(1500)
    const held = readFrames(tv.frames).length
    await Bun.sleep(3000)
    expect(readFrames(tv.frames).length <= held + 1, 'pictures arrive during a pause')
    await notifications(/^Stop$/i)
    await phone.tap(/^Stop$/i)
    await phone.shell('cmd', 'statusbar', 'collapse')
    await idle()
    await phone.scene('ready')
    const services = await phone.shell('dumpsys', 'activity', 'services', APP).text()
    expect(!services.includes('SharingService') || !/isForeground=true/.test(services), 'the app still films the screen')
  },

  async 'a mirror goes on when the phone changes its network'() {
    await share()
    await phone.shell('am', 'start', '-W', '-n', `${APP}/sh.contrail.phone.PatternActivity`)
    // The app does less once nobody has looked at it for half a minute.
    await Bun.sleep(35_000)
    const { sid } = (await tv.status()).cast.session!
    const network = async () => /\(?(WIFI|MOBILE|CELLULAR)/.exec((await phone.shell('dumpsys', 'connectivity').text()).split('\n').find(line => /Active default network/.test(line)) ?? '')?.[1]
      ?? (await phone.shell('ip', 'route', 'get', here).text()).split('\n')[0]?.trim()
    /** Switches the Wi-Fi, and says for how long the display then had no new picture. */
    const wifi = async (to: 'enable' | 'disable', watch: number) => {
      const at = Date.now()
      await phone.shell('svc', 'wifi', to)
      let last = 0
      while (Date.now() - at < 60_000 && !(Date.now() - at > watch && Date.now() - last < 3000)) {
        await Bun.sleep(1000)
        last = (readFrames(tv.frames).at(-1)?.at ?? 0) / 1000
      }
      const { cast } = await tv.status()
      expect(cast.state === 'playing' && cast.session?.sid === sid, `after "wifi ${to}" the display says ${JSON.stringify(cast)}, and the phone ${phone.view?.scene}`)
      expect(Date.now() - last < 5000, `no picture came any more after "wifi ${to}". The phone: ${await sending()}`)
      const times = readFrames(tv.frames).map(frame => frame.at / 1000).filter(time => time > at - 3000)
      return Math.max(...times.slice(1).map((time, i) => time - times[i]!)) / 1000
    }
    // 3 is the lock that works behind another app, up to Android 13. 0 is none.
    const lock = (await phone.shell('dumpsys', 'wifi').nothrow().text()).split('\n').map(line => line.trim()).find(line => /^m?Current ?op(erating)? ?mode/i.test(line)) ?? 'the system does not say which lock there is on the Wi-Fi'
    const before = await network()
    const away = await wifi('disable', 20_000)
    const meanwhile = await network()
    const back = await wifi('enable', 45_000)
    await phone.press('BACK')
    await phone.press('HOME')
    await phone.say('stop')
    await idle()
    return `from ${before} to ${meanwhile} in ${away.toFixed(1)} s without a picture, and back in ${back.toFixed(1)} s. ${lock}`
  },

  async 'the sound of the phone plays on the display'() {
    if (!speakers) return 'not run'
    await atTheDisplay()
    await phone.tap('Send the sound too')
    await share()
    await phone.picture('mirror-with-sound')
    await phone.shell('am', 'start', '-W', '-n', `${APP}/sh.contrail.phone.PatternActivity`, '--ei', 'tone', '440')
    let heard = 0
    await until('the tone', async () => near(heard = await speakers.listen(TV), 440, 25), 40_000).catch(error => { throw new Error(`${(error as Error).message} What plays has ${heard} Hz`) })
    await phone.press('BACK')
    await phone.press('HOME')
    await phone.say('stop')
    await idle()
    await phone.front()
    await phone.tap('Send the sound too')
    return `${heard} Hz, of 440`
  },

  async 'a locked phone stops sharing, or goes on, and says which'() {
    await share()
    await phone.press('SLEEP')
    await Bun.sleep(5000)
    const scene = phone.view!.scene
    await phone.press('WAKEUP')
    await phone.shell('wm', 'dismiss-keyguard')
    await Bun.sleep(1000)
    await phone.front()
    if (scene !== 'mirror') {
      await idle()
      expect(String(phone.view!.note) === 'ended_here', `the phone says ${phone.view!.note}`)
      await phone.picture('locked')
    } else {
      await phone.say('stop')
      await idle()
    }
    return scene === 'mirror' ? 'this Android goes on' : 'this Android ends it'
  },

  async 'a link from another app, and the remote control'() {
    await phone.say('home')
    await phone.scene('home')
    await phone.shell('am', 'start', '-W', '-a', 'android.intent.action.SEND', '-t', 'text/plain', '--es', 'android.intent.extra.TEXT', `'${film}'`, '-n', `${APP}/sh.contrail.phone.MainActivity`)
    await phone.find(/^Where should/)
    await Bun.sleep(800)
    await phone.picture('shared')
    await phone.tap('Kitchen TV')
    await tv.waitFor('the film', ({ cast }) => cast.state === 'playing' && near(cast.media?.duration, 60_000, 500))
    await phone.waitFor('the remote control', view => view.scene === 'remote' && view.playing?.state === 'playing')
    await Bun.sleep(1000)
    await phone.picture('remote')
    const loud = (await tv.status()).cast.volume.level
    await phone.press('VOLUME_DOWN', 'VOLUME_DOWN')
    await tv.waitFor('the volume', ({ cast }) => cast.volume.level === loud - 10, 5000)
    await phone.say('pause')
    await tv.waitFor('the pause', ({ cast }) => cast.state === 'paused', 5000)
    await phone.tap('Forward 10 seconds')
    await tv.waitFor('the jump', ({ cast }) => (cast.media?.position ?? 0) > 9000, 5000)
    await phone.tap('Play')
    await tv.waitFor('the film again', ({ cast }) => cast.state === 'playing', 5000)
    // The film goes on when the phone does not.
    await phone.shell('am', 'force-stop', APP)
    await Bun.sleep(1500)
    expect((await tv.status()).cast.state === 'playing', 'the film ended with the app')
    phone.view = undefined
    await phone.front()
    await phone.tap('Kitchen TV')
    await phone.waitFor('what is on', view => view.scene === 'remote' && view.playing?.ours)
    await phone.say('pause')
    await phone.tap('Stop')
    await idle()
  },

  async 'a stream, and somebody else with a browser in step'() {
    await atTheDisplay()
    await phone.say(`play ${made.origin}/hls/index.m3u8`)
    await tv.waitFor('the stream', ({ cast }) => cast.state === 'playing' && near(cast.media?.duration, 60_000, 1500), 40_000)
    await phone.waitFor('the remote control', view => view.scene === 'remote' && view.playing?.state === 'playing')
    await Bun.sleep(1000)
    await phone.picture('stream')
    // Ana presses Share, hears that something is on, leaves it on and has its remote control.
    browser ??= await startBrowser()
    const ana = await Person.arrive(browser)
    await ana.openPattern()
    await ana.scan(tv)
    await ana.click('Share this screen')
    await approve()
    await ana.click('Leave it on')
    const button = (name: string) => ana.page.getByRole('button', { name, exact: true }).first()
    const slider = (name: string | RegExp) => ana.page.getByRole('slider', { name }).evaluate(input => (input as HTMLInputElement).valueAsNumber)
    await button('Pause').click()
    await tv.waitFor('the pause', ({ cast }) => cast.state === 'paused', 5000)
    await phone.waitFor('her pause', view => view.playing?.state === 'paused', 5000)
    await phone.front()
    await phone.tap('Forward 10 seconds')
    const at = (await tv.waitFor('the jump', ({ cast }) => (cast.media?.position ?? 0) > 9500, 8000)).cast.media!.position
    await until('her page to follow the jump', async () => near((await slider('Position')) * 1000, at, 1100), 10_000)
    await phone.tap('Play')
    await tv.waitFor('the stream again', ({ cast }) => cast.state === 'playing', 5000)
    await button('Pause').waitFor({ timeout: 5000 })
    await phone.say('volume 30')
    await until('her page to follow the volume', async () => near(await slider(/volume/i), 30, 1), 10_000)
    await ana.page.getByRole('slider', { name: /volume/i }).focus()
    await ana.page.keyboard.press('ArrowDown')
    const { cast } = await tv.waitFor('a lower volume', ({ cast }) => cast.volume.level < 30, 5000)
    await phone.waitFor('her volume', view => view.playing?.level === cast.volume.level, 5000)
    await phone.tap('Stop')
    await idle()
    await phone.scene('ready')
    await ana.leave()
  },

  async 'a photo from another app'() {
    await phone.say('home')
    await shareFile(await inTheGallery('plan.png', 'images'), 'image/png')
    await phone.tap('Kitchen TV')
    // This phone is behind a network of its own, so the display cannot fetch it, and it takes the other way.
    const { cast } = await tv.waitFor('the photo', ({ cast }) => cast.state === 'playing' && cast.media?.mime === 'image/png', 60_000)
    await phone.waitFor('the photo on the card', view => view.scene === 'remote' && view.playing?.mime === 'image/png')
    await Bun.sleep(2500)
    await phone.picture('photo')
    // The display has all of it by now, and nothing moves on the connection for as long as people look at it.
    await Bun.sleep(25_000)
    expect((await tv.status()).cast.state === 'playing', 'the photo did not stay')
    await phone.tap('Stop')
    await idle()
    const way = `as ${cast.session?.mode}`
    if (sdk < 31) return `${way}. This Android does not know the pictures that not every display knows`
    // One of a kind that not every display knows is made into one that it does.
    await $`ffmpeg -loglevel error -y -i ${join(made.folder, 'plan.png')} -frames:v 1 -c:v libaom-av1 -cpu-used 8 -still-picture 1 ${join(made.folder, 'harbour.avif')}`
    await phone.say('home')
    await shareFile(await inTheGallery('harbour.avif', 'images'), 'image/avif')
    await phone.tap('Kitchen TV')
    await tv.waitFor('the converted photo', ({ cast }) => cast.state === 'playing' && cast.media?.mime === 'image/jpeg' && cast.media.title === 'harbour', 60_000)
    await phone.say('stop')
    await idle()
    return `${way}, and an AVIF as JPEG`
  },

  async 'a photo and a file that are picked on the phone'() {
    if (sdk < 31) return 'not run: the list of files of this Android takes no taps from a test'
    await atTheDisplay()
    await inTheGallery('plan.png', 'images')
    /** Whatever the system calls it: a photo with its date in the picker for photos, and its name among the files. */
    const pick = async (name: string) => {
      await Bun.sleep(1500)
      await phone.picture(name)
      // A tap that comes while the list is still being filled is lost.
      for (let i = 0; i < 4 && phone.view?.scene === 'ready'; i++) {
        await phone.tap(/^plan\.png|^(photo|image|picture|media)\b.*\d/i, 40_000).catch(error => { if (phone.view?.scene === 'ready') throw error })
        await Bun.sleep(1500)
        const more = (await phone.nodes()).find(({ text }) => /^(Done|Add|Select|Open)\b/i.test(text))
        if (more) await phone.tap(more.text)
      }
      // Whichever photo stands first. The one of the step before is a JPEG by now.
      await tv.waitFor('the photo', ({ cast }) => cast.state === 'playing' && (cast.media?.mime ?? '').startsWith('image/'), 60_000)
      await phone.waitFor('the photo on the card', view => view.scene === 'remote' && view.playing?.mime?.startsWith('image/'))
      await phone.tap('Stop')
      await idle()
      await phone.scene('ready')
    }
    await phone.tap('Show a photo or a video')
    await pick('picker')
    await phone.tap('Play a file')
    await pick('picker-files')
  },

  async 'one app and not the whole screen'() {
    if (sdk < 34) return 'not run: this Android has only the whole screen'
    await atTheDisplay()
    await phone.tap('Share this screen')
    await phone.agreeToFilm('Clock')
    await tv.waitFor('the app', ({ cast }) => cast.state === 'playing' && cast.session?.mode === 'mirror', 40_000)
    await until('the app on the display', () => readFrames(tv.frames).length > 3 && varied() > 5, 30_000)
    await Bun.sleep(3000)
    const { width, height } = readFrames(tv.frames).at(-1)!
    await phone.picture('one-app')
    keep(readFrames(tv.frames).at(-1)!, 'one-app-arrived')
    await phone.front()
    await phone.waitFor('the mirror to go on', view => view.scene === 'mirror')
    await phone.tap('Stop sharing')
    await idle()
    await atRest()
    return `${width}x${height}`
  },

  async 'a video straight across the network, also after the app was swiped away'() {
    await phone.say('home')
    const apart = await oneNetwork()
    try {
      await $`cp ${join(made.folder, 'film.mp4')} ${join(made.folder, 'quay.mp4')}`.quiet()
      const address = await inTheGallery('quay.mp4', 'video')
      await shareFile(address, 'video/mp4')
      await phone.find(/^Where should/)
      // Its code says where the display is on the network, which it cannot tell the emulator by itself.
      await phone.say(`open ${(await tv.status()).pairing.url}`)
      const { cast } = await tv.waitFor('the video', ({ cast }) => cast.state === 'playing' && cast.media?.title === 'quay', 60_000)
      expect(cast.session?.mode === 'url', `it came as ${cast.session?.mode}`)
      await phone.waitFor('the remote control', view => view.scene === 'remote')
      const lent = async () => (await phone.shell('dumpsys', 'activity', 'permissions').nothrow().text()).split('\n').some(line => new RegExp(`${address.replace('content://', '')}\\b`).test(line))
      const process = async () => (await phone.shell('pidof', APP).nothrow().text()).trim()
      const [was, before] = [await lent(), await process()]
      // What a swipe in the list of recent apps does. The permission to open the file goes with the screen.
      const stacks = (await phone.shell('am', 'stack', 'list').text()).split(/\n(?=\s*(?:Root)?(?:Task|Stack) id=)/)
      const stack = /(?:Task|Stack) id=(\d+)/.exec(stacks.find(text => text.includes(`${APP}/`)) ?? '')?.[1]
      expect(stack, `the app has no task: ${stacks.join(' | ').slice(0, 400)}`)
      await phone.shell('am', 'stack', 'remove', stack)
      await until('the app to be gone from the screen', async () => !(await phone.shell('am', 'stack', 'list').text()).includes(`${APP}/`), 15_000)
      await Bun.sleep(1500)
      const now = await lent()
      await phone.say('seek 40000')
      await tv.waitFor('the jump', ({ cast }) => (cast.media?.position ?? 0) > 39_000 && cast.state === 'playing', 20_000)
      await Bun.sleep(4000)
      const later = (await tv.status()).cast
      expect(later.state === 'playing' && later.session?.mode === 'url' && later.session.sid === cast.session.sid, `the display says ${JSON.stringify(later)}`)
      expect(before && await process() === before, 'the app has started again')
      await phone.say('stop')
      await idle()
      await atRest()
      expect(was && !now, `the permission to open the file: ${was} before the swipe, ${now} after it`)
      return `as ${cast.session.mode}, although the permission to open it was gone`
    } finally {
      await apart()
      await phone.front()
    }
  },

  async 'a video of this phone, with a jump into it'() {
    await atTheDisplay()
    await $`adb push ${join(made.folder, 'film.mp4')} /data/local/tmp/harbour.mp4`.quiet()
    await phone.shell('chmod', '644', '/data/local/tmp/harbour.mp4')
    await phone.say('file /data/local/tmp/harbour.mp4')
    await tv.waitFor('the video', ({ cast }) => cast.state === 'playing' && cast.media?.title === 'harbour', 60_000)
    await phone.waitFor('the remote control', view => view.scene === 'remote')
    await phone.say('seek 40000')
    const { cast } = await tv.waitFor('the jump', ({ cast }) => (cast.media?.position ?? 0) > 39_000 && cast.state === 'playing', 15_000)
    // Behind another app it goes on.
    await phone.press('HOME')
    await Bun.sleep(6000)
    expect((await tv.status()).cast.state === 'playing', 'the video stopped behind another app')
    await phone.front()
    await phone.picture('video')
    await phone.say('stop')
    await idle()
    return `as ${cast.session?.mode}`
  },

  async 'the camera'() {
    await atTheDisplay()
    await phone.tap('Show the camera')
    await phone.scene('mirror')
    await tv.waitFor('the camera', ({ cast }) => cast.state === 'playing' && cast.session?.mode === 'mirror')
    const arrived = () => readFrames(tv.frames).length
    const before = arrived()
    // An old Android gives a picture of the room behind this camera only every twenty seconds.
    await until('a picture of the camera', () => arrived() > before, 60_000)
    await Bun.sleep(1500)
    await phone.picture('camera')
    const back = readFrames(tv.frames).at(-1)!
    // The other camera looks at a pattern, which costs the emulator nothing.
    await phone.tap('Turn')
    await Bun.sleep(2000)
    const turned = arrived()
    await until('pictures of the other camera', () => arrived() > turned + 15, 30_000)
    await phone.picture('camera-turned')
    const front = readFrames(tv.frames).at(-1)!
    await phone.tap('Stop the camera')
    await idle()
    return `${back.width}x${back.height}, turned ${front.width}x${front.height}`
  },

  async 'the scanner reads the code that hangs in front of the camera'() {
    await phone.say('home')
    await phone.front()
    await phone.tap(/^Scan the code/)
    await phone.find('Scan the display').catch(() => {})
    await phone.picture('scan')
    // The one on poster.png. Nobody has a display with it, so all there is to see is that it was read.
    await phone.waitFor('the display on the poster', view => view.display?.id === 'mfrggzdfmztwq2lknnwg', 60_000)
  },

  async 'a link of a display opens the app'() {
    await phone.say('home')
    const { url } = (await tv.status()).pairing
    const link = url!.replace(/^https?:\/\/[^/]*\//, 'contrail://')
    await phone.shell('am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', `'${link}'`)
    await phone.waitFor('the display behind the link', view => view.scene === 'ready' && view.display?.name === 'Kitchen TV')
    await phone.say('home')
    await phone.shell('am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-n', `${APP}/sh.contrail.phone.MainActivity`, '-d', `'${url}'`)
    await phone.waitFor('the display behind the link of a server', view => view.scene === 'ready' && view.display?.name === 'Kitchen TV')
  },

  async 'the settings, in the dark'() {
    await phone.shell('cmd', 'uimode', 'night', 'yes')
    await phone.say('home')
    await phone.front()
    await Bun.sleep(1500)
    await phone.picture('home-dark')
    await phone.tap('Settings')
    await phone.find('Known displays')
    await Bun.sleep(800)
    await phone.picture('settings-dark')
    await phone.tap('Known displays')
    await phone.tap('Remove Kitchen TV')
    await phone.waitFor('the display to be forgotten', view => !view.displays.some(display => display.known))
    await phone.press('BACK')
    await phone.tap('About Contrail')
    await phone.find(/^Contrail \d/)
    await phone.press('BACK', 'BACK')
    await phone.shell('cmd', 'uimode', 'night', 'no')
  },

  async 'the sky behind the screens, and the living one when it is told to'() {
    await phone.open()
    await until('a word about the sky', () => phone.sky, 90_000)
    expect(phone.sky.startsWith('finished pictures'), `it draws with the processor: ${phone.sky}`)
    const why = phone.sky
    // The processor draws it here, some pictures a minute, so the phone is a small one.
    await phone.shell('wm', 'size', '270x600')
    await phone.shell('wm', 'density', '105')
    try {
      await phone.open({ sky: 'pictures' })
      await Bun.sleep(6000)
      const still = await phone.picture('sky-finished')
      await phone.open({ sky: 'living' })
      await until('the sky, or a word about why not', () => phone.sky, 900_000)
      const { stdout } = await phone.shell('dumpsys', 'package', 'com.google.android.webview', 'com.android.webview').nothrow()
      const version = Number(/versionName=(\d+)/.exec(stdout.toString())?.[1] ?? 0)
      expect(phone.sky.startsWith('living') || version < 99, `there is no living sky with version ${version} of the WebView: ${phone.sky}`)
      if (!phone.sky.startsWith('living')) return `${why}; then ${phone.sky}`
      // It comes out from behind the picture in as many frames as the processor manages.
      await until('another sky than the finished one', async () => {
        const now = await phone.picture('sky-living')
        let apart = 0
        let count = 0
        for (let at = Math.floor(now.height * 0.1) * now.width * 4; at < Math.floor(now.height * 0.55) * now.width * 4; at += 28) {
          apart += Math.abs(now.data[at]! - still.data[at]!)
          count++
        }
        return apart / count > 5
      }, 180_000)
      return `${why}; then ${phone.sky}`
    } finally {
      await phone.shell('wm', 'size', 'reset')
      await phone.shell('wm', 'density', 'reset')
      await phone.open({ sky: '' })
    }
  },

  async 'the conformance suite, as a sender'() {
    const doing: [RegExp, (...found: string[]) => Promise<void>][] = [
      [/(http\S+\/c\/\S+#k=\S+)/, async link => {
        await phone.say(`open ${link}`)
        await phone.scene('ready')
        await phone.say('play https://example.org/film.mp4')
      }],
      [/ask for a number. Type (\d+)/, async number => {
        await phone.scene('number')
        await Bun.sleep(1500)
        await phone.picture('number')
        await phone.typeInto('Number on the display', number!)
      }],
      [/Press pause/, async () => {
        // The clock that plays the film in the suite starts a moment after it was asked to.
        await phone.waitFor('the film', view => view.playing?.state === 'playing')
        await phone.say('pause')
      }],
      [/Seek to/, () => phone.say('seek 12000')],
      [/Press play/, () => phone.say('resume')],
      [/Change the volume/, () => phone.say('volume 40')],
      [/Stop the cast/, () => phone.say('stop')],
      [/mirror a screen/, async () => {
        await phone.scene('ready')
        await phone.front()
        await phone.tap('Share this screen')
        await phone.agreeToFilm()
      }],
    ]
    await phone.say('home')
    await phone.front()
    let trouble: unknown
    const code = await suite(['sender', '--port', '0', '--host', here, '--wait', '60'], line => {
      for (const [asked, act] of doing) {
        const found = asked.exec(line)
        if (found) void act(...found.slice(1)).catch(error => (trouble = error))
      }
    })
    if (trouble) throw trouble
    expect(code === 0, 'the suite found something')
    await phone.say('home')
  },

  async 'the conformance suite, as a display'() {
    await phone.say('home')
    await phone.front()
    await phone.tap(/^Use this (phone|tablet) as a display$/)
    const { url } = await phone.waitForDisplay('a link', state => state.phase === 'HOME' && state.url && !state.problem)
    await Bun.sleep(5000)
    await phone.picture('display')
    let asked = 0
    const code = await suite(['receiver', url!, '--insecure', '--media', filmFromAfar, '--wait', '60'], line => {
      if (!/should ask about|shows a two-digit number/.test(line)) return
      asked++
      void phone.waitForDisplay('buttons', state => state.approval && !state.number, 20_000).then(() => Bun.sleep(1200)).then(async () => {
        if (asked === 1) await phone.picture('display-prompt')
        await phone.tap('Allow')
      }).catch(error => console.log(String(error)))
    })
    expect(code === 0, 'the suite found something')
    await phone.press('BACK')
    await phone.waitFor('the card', () => true)
  },
}

if (release) {
  steps['the build that people get'] = async () => {
    await $`adb uninstall ${APP}`.quiet()
    await $`adb install -g ${release}`.quiet()
    await phone.shell('am', 'start', '-W', '-n', `${APP}/sh.contrail.phone.MainActivity`)
    await phone.find(/^(Share to a display|On this network)$/, 60_000)
    await phone.tap('Settings')
    await phone.tap(/^Server$/)
    await Bun.sleep(1000)
    await phone.press(...Array<string>('contrail.sh'.length).fill('DEL'))
    await phone.typeInto('Address of the server', relay.host)
    await phone.tap('Save')
    await phone.press('BACK')
    await phone.tap('Type a code')
    await Bun.sleep(1000)
    await phone.typeInto('Code on the display', (await tv.status()).pairing.code!.replaceAll(' ', ''))
    await phone.tap('Share this screen', 40_000)
    const approval = approve()
    phone.view = undefined
    await phone.agreeToFilm()
    await approval
    await tv.waitFor('the picture', ({ cast }) => cast.state === 'playing' && cast.session?.mode === 'mirror', 30_000)
    await Bun.sleep(1500)
    await phone.picture('release')
    await phone.tap('Stop sharing')
    await idle()
    // Each of these needs a part of its own that the build could have left out.
    await phone.press('BACK')
    await phone.shell('am', 'start', '-W', '-a', 'android.intent.action.SEND', '-t', 'text/plain', '--es', 'android.intent.extra.TEXT', `'${film}'`, '-n', `${APP}/sh.contrail.phone.MainActivity`)
    await phone.tap('Kitchen TV')
    await tv.waitFor('the film', ({ cast }) => cast.state === 'playing' && cast.session?.mode === 'url', 30_000)
    await phone.tap('Stop')
    await idle()
    await phone.press('BACK')
    await phone.tap(/^Scan/)
    await phone.find('The display is not online', 60_000)
  }
}

let failed = 0
const [[first, setUp]] = Object.entries(steps) as [[string, () => Promise<unknown>]]
if (!isWanted(first)) await setUp()
for (const [name, step] of Array.from({ length: times }, () => Object.entries(steps)).flat()) {
  if (!isWanted(name)) continue
  const began = performance.now()
  try {
    const said = await step()
    const hung = (await $`adb logcat -d -s ActivityManager:E`.quiet().nothrow().text()).split('\n').find(line => line.includes(`ANR in ${APP}`))
    expect(!hung, `the app stopped answering: ${hung}`)
    console.log(`pass  ${name}  ${((performance.now() - began) / 1000).toFixed(1)} s${said ? `  ${said}` : ''}`)
  } catch (error) {
    failed++
    console.log(`FAIL  ${name}\n      ${(error as Error).message}\n      It went through ${phone.scenes.slice(-8).join(', ')}`)
    await phone.picture(`failed-${name.split(/[ ,:]/).slice(0, 3).join('-')}`).catch(() => {})
    await $`adb logcat -d > ${join(folder, `failed-${failed}.txt`)}`.quiet().nothrow()
    await $`adb logcat -c`.quiet().nothrow()
    // What was left over from this step would stand in the way of the next one.
    await phone.press('WAKEUP').catch(() => {})
    await phone.open({}).catch(() => {})
    await tv.end().catch(() => {})
    // Its code changes when nobody answers, and that would be in the middle of the next step.
    const { approval } = await tv.status()
    if (approval) await tv.call('POST', 'approval', { id: approval.id, allow: false }).catch(() => {})
    await phone.shell('cmd', 'statusbar', 'collapse').nothrow()
    await Bun.sleep(3000)
  }
}
writeFileSync(join(folder, 'display.txt'), world.log('Kitchen TV'))
console.log(failed ? `${failed} failed` : 'All passed')
phone.close()
await browser?.close()
made.close()
void films.stop(true)
if (failed) console.log(world.logs(40))
await world.close(false)
process.exit(failed ? 1 : 0)
