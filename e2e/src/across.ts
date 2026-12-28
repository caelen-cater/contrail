/**
 * From Windows to Linux: this computer sends, and the display is a Linux inside of it (WSL 2), with a kernel and a
 * network of its own. For a computer that nobody uses.
 *
 *   wsl -d <Linux> -u root -- apt-get install ./contrail.deb
 *   cargo build -p contrail-sender --examples        or CONTRAIL_SEND for one that is built already
 *   CONTRAIL_LINUX=<Linux> bun src/across.ts
 */
import { spawn, spawnSync } from 'bun'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Desk } from './desk.ts'
import { measure, readFrames } from './frames.ts'
import { serveMedia } from './media.ts'
import { pitch } from './sound.ts'
import { expect, GUESTS, LATENCY_LIMIT, near, run, type Tests } from './tests.ts'
import { Desktop } from './windows-desktop.ts'
import { lines, NotHere, privateAddress, Receiver, type Relay, until, WINDOWS, type World } from './world.ts'

const LINUX = process.env['CONTRAIL_LINUX']
/** The real screen, and not the picture that other tests draw. */
const REAL = { CONTRAIL_SHARE_PATTERN: '' }
const inside = (...words: string[]) => ['wsl', '-d', LINUX!, '-u', 'root', '--exec', ...words]
/** What a file of Windows is called there. */
const there = (path: string) => `/mnt/${path[0]!.toLowerCase()}${path.slice(2).replaceAll('\\', '/')}`

/** A display on that Linux, as the package installs it. */
async function display(world: World, name: string, relay: Relay): Promise<Receiver & { heard: string }> {
  if (!WINDOWS || !LINUX) throw new NotHere('this is for a Windows with a Linux in it')
  const place = (ending: string) => join(world.folder, `${name}.${ending}`)
  const port = 20_000 + Math.floor(Math.random() * 20_000)
  writeFileSync(place('toml'), `name = ${JSON.stringify(name)}\nrelay = ${JSON.stringify(relay.host)}\nport = ${port}\n${GUESTS}`)
  const state = `/tmp/${name}-${port}`
  const env = { CONTRAIL_FRAMES_TO: there(place('frames')), CONTRAIL_SOUND_TO: there(place('raw')), RUST_LOG: 'info,contrail_receiver=debug,contrail_display=debug,contrail_media=debug' }
  world.run(name, inside('env', ...Object.entries(env).map(([key, value]) => `${key}=${value}`), 'contrail-receiver', '--display', 'headless', '--config', there(place('toml')), '--state', state))
  const key = await until('the display to write its key', () => spawnSync(inside('cat', `${state}/api-key`), { stderr: 'ignore' }).stdout.toString().trim(), 60_000)
  // Windows passes on what goes to this port of its own.
  const tv = new Receiver('Linux', `http://127.0.0.1:${port}`, key, place('frames'))
  await until('a code', async () => (await tv.status()).pairing.code, 30_000)
  return Object.assign(tv, { heard: place('raw') })
}

/** By how many milliseconds the clock over there is ahead of ours. */
async function ahead(): Promise<number> {
  const clock = spawn(inside('bash', '-c', 'while read -r _; do echo "$EPOCHREALTIME"; done'), { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' })
  const said = lines(clock.stdout)
  const answers: { took: number; ahead: number }[] = []
  for (let turn = 0; turn < 40; turn++) {
    const asked = performance.timeOrigin + performance.now()
    clock.stdin.write('\n')
    clock.stdin.flush()
    const now = Number((await said.next()).value) * 1000
    const took = performance.timeOrigin + performance.now() - asked
    answers.push({ took, ahead: now - asked - took / 2 })
  }
  clock.kill()
  // The quickest answer says it best.
  return Math.round(answers.sort((a, b) => a.took - b.took)[0]!.ahead)
}

const tests: Tests = {
  async 'the screen and the sound of Windows'({ world }) {
    const relay = await world.relayOnTheNetwork()
    const tv = await display(world, 'Kitchen', relay)
    const desktop = Desktop.start(world)
    const { browser } = await desktop.pattern(true)
    world.run('tone', ['gst-launch-1.0', '-q', 'audiotestsrc', 'is-live=true', 'freq=440', '!', 'audioconvert', '!', 'audioresample', '!', 'wasapi2sink'])
    const sam = await Desk.start(world, 'sam', relay, REAL)
    sam.say(`code ${(await tv.status()).pairing.code}`)
    await sam.scene('ready')
    sam.say('share screen')
    const { showing } = await sam.scene('mirror')
    expect(showing?.sound === true, 'it says that there is no sound')
    const clock = await ahead()
    await Bun.sleep(8000)
    const seen = measure(readFrames(tv.frames).map(frame => ({ ...frame, at: frame.at - clock * 1000 })))
    await browser.close()
    expect(seen.frames > 60, `only ${seen.frames} pictures came out of the decoder`)
    expect(seen.unreadable <= seen.frames * 0.05, `${seen.unreadable} of ${seen.frames} pictures were damaged`)
    expect(seen.width === 1280 && seen.height === 720, `the picture is ${seen.width} by ${seen.height}`)
    expect(seen.median < LATENCY_LIMIT, `the picture is ${seen.median} ms late, and the clock over there ${clock} ms ahead`)
    await until('the tone', async () => near(pitch(await Bun.file(tv.heard).arrayBuffer()), 440, 3), 20_000)
    sam.say('stop')
    await tv.waitFor('the home screen', ({ showing }) => showing === 'home')
    const system = spawnSync(inside('uname', '-sr')).stdout.toString().trim()
    return `${seen.width}x${seen.height} at ${seen.fps} fps to ${system}, ${seen.median} ms from drawn in a browser to decoded (95%: ${seen.p95} ms), without the ${clock} ms that the clocks are apart`
  },

  async 'a film, a stream and a file, with somebody else at the same remote control'({ world, media }) {
    const relay = await world.relayOnTheNetwork()
    const tv = await display(world, 'Lounge', relay)
    const network = await serveMedia(media.folder, privateAddress())
    try {
      const link = (await tv.status()).pairing.url!
      const [sam, ana] = [await Desk.start(world, 'sam', relay), await Desk.start(world, 'ana', relay)]
      sam.say(`open ${link}`)
      sam.say(`play ${network.origin}/hls/index.m3u8`)
      await tv.waitFor('the stream', ({ cast }) => cast.state === 'playing' && near(cast.media?.duration, 60_000, 1500))
      await sam.scene('remote')
      sam.say(`play ${network.origin}/film.mp4`)
      await tv.waitFor('the film', ({ cast }) => cast.state === 'playing' && cast.media?.title === 'film')
      await sam.waitFor('the film', view => view.scene === 'remote' && view.playing?.title === 'film')
      // She hears of it when she wants to show something, and leaves it on.
      ana.say(`open ${link}`)
      await ana.scene('ready')
      ana.say('share screen')
      await ana.scene('replace')
      ana.say('cancel')
      await ana.waitFor('the film of the other', view => view.scene === 'remote' && view.playing?.state === 'playing')
      ana.say('seek 30000')
      ana.say('pause')
      for (const one of [sam, ana]) await one.waitFor('the pause', ({ playing }) => playing?.state === 'paused' && near(playing.position, 30_000, 1500), 5000)
      sam.say(`file ${media.folder}/film.mp4`)
      const { cast } = await tv.waitFor('the file', ({ cast }) => cast.state === 'playing' && cast.media?.position !== undefined && cast.media.position < 10_000)
      const way = cast.session?.mode === 'url' ? 'straight across the network' : 'over the media connection'
      await sam.waitFor('the remote control of the file', view => view.scene === 'remote' && view.playing?.state === 'playing')
      sam.say('seek 40000')
      await tv.waitFor('a jump into the file', ({ cast }) => (cast.media?.position ?? 0) > 39_000 && cast.state === 'playing', 10_000)
      sam.say('stop')
      await tv.waitFor('the home screen', ({ showing }) => showing === 'home')
      return `the file went ${way}`
    } finally {
      network.close()
    }
  },
}

await run(tests)
