/**
 * What comes out of the speakers of a display, recorded where it leaves the computer: on Linux from PipeWire, and on
 * Windows from a virtual cable (https://vb-audio.com/Cable), which has to be the usual speakers and the usual microphone.
 *
 *   bun src/speakers.ts        needs the web sender (`WEB_DIR` or apps/web/dist)
 */
import { join } from 'node:path'
import { Person, startBrowser } from './browser.ts'
import { Desk } from './desk.ts'
import { PipeWire, TV } from './pipewire.ts'
import { pitch } from './sound.ts'
import { expect, GUESTS, near, run, type Tests } from './tests.ts'
import { NotRun, until, WINDOWS, type World } from './world.ts'

interface Speakers {
  /** What a display needs to use them. */
  env: Record<string, string>
  /** The pitch of what comes out of them now, or 0 for silence. */
  listen(): Promise<number>
}

async function speakers(world: World): Promise<Speakers> {
  if (!WINDOWS) {
    const audio = await PipeWire.start(world)
    const { XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS, PULSE_SERVER } = audio.env as Record<string, string>
    return {
      env: { XDG_RUNTIME_DIR: XDG_RUNTIME_DIR!, DBUS_SESSION_BUS_ADDRESS: DBUS_SESSION_BUS_ADDRESS!, PULSE_SERVER: PULSE_SERVER!, PULSE_SINK: TV },
      listen: () => audio.listen(TV),
    }
  }
  if (!Bun.which('gst-launch-1.0')) throw new NotRun('there is no gst-launch-1.0 to record with')
  const heard = join(world.folder, 'speakers.raw')
  const form = 'audio/x-raw,format=S16LE,rate=48000,channels=1'
  world.run('recorder', ['gst-launch-1.0', '-q', 'wasapi2src', '!', 'audioconvert', '!', 'audioresample', '!', form, '!', 'filesink', 'buffer-mode=unbuffered', `location=${heard.replaceAll('\\', '/')}`])
  await until('the recorder', () => Bun.file(heard).size > 100_000)
  return {
    env: {},
    listen: async () => {
      await Bun.sleep(1000)
      return pitch(await Bun.file(heard).arrayBuffer())
    },
  }
}

const tests: Tests = {
  async 'a film from a link'({ world, relay, media }) {
    const { env, listen } = await speakers(world)
    expect((await listen()) === 0, 'something is playing already')
    const tv = await world.receiver('Cinema', relay, GUESTS, env)
    const sam = await Desk.start(world, 'sam', relay)
    sam.say(`open ${(await tv.status()).pairing.url}`)
    sam.say(`play ${media.origin}/film.mp4`)
    await until('the tone of the film', async () => near(await listen(), 440, 3), 20_000)
    sam.say('pause')
    await until('silence', async () => (await listen()) === 0, 10_000)
    sam.say('resume')
    await until('the tone again', async () => near(await listen(), 440, 3), 10_000)
    sam.say('stop')
    await until('silence at the end', async () => (await listen()) === 0, 10_000)
  },

  async 'a page that somebody shares from a browser'({ world, relay }) {
    const { env, listen } = await speakers(world)
    const tv = await world.receiver('Music room', relay, GUESTS, env)
    const browser = await startBrowser({ sound: true })
    try {
      const ana = await Person.arrive(browser)
      const pattern = await ana.openPattern()
      await pattern.evaluate(() => {
        const context = new AudioContext()
        const tone = new OscillatorNode(context, { frequency: 550 })
        tone.connect(new GainNode(context, { gain: 0.3 })).connect(context.destination)
        tone.start()
        return context.resume()
      })
      await Bun.sleep(500)
      expect((await listen()) === 0, 'the browser itself can be heard, so nobody can tell what the display plays')
      await ana.scan(tv)
      await ana.click('Share this screen')
      await tv.waitFor('the picture', ({ cast }) => cast.state === 'playing')
      await until('the tone of the page', async () => near(await listen(), 550, 3), 20_000)
      await ana.click(/^stop/i)
      await until('silence', async () => (await listen()) === 0, 10_000)
    } finally {
      await browser.close()
    }
  },
}

await run(tests)
