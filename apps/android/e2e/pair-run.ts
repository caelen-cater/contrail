/**
 * The phone app casts to the television app, each on an emulator of its own:
 *
 *   bun apps/android/e2e/pair-run.ts <debug apk of the phone> <debug apk of the television> [folder for pictures]
 *
 * PHONE and TELEVISION name the two as adb does, such as emulator-5556. Each emulator sits behind a network of its own,
 * as two people with two providers do, so everything goes through the server and a TURN server beside it.
 */
import { $ } from 'bun'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { serveMedia } from '../../../e2e/src/media.ts'
import { until, World } from '../../../e2e/src/world.ts'
import type { PNG } from 'pngjs'
import { Phone } from './phone.ts'
import { look, Television } from './tv.ts'

const [phoneApk, tvApk, folder = 'pictures'] = process.argv.slice(2)
const [phoneName, tvName] = [process.env['PHONE'] ?? 'emulator-5556', process.env['TELEVISION'] ?? 'emulator-5554']
if (!phoneApk || !tvApk) throw new Error('Give both APKs')

const here = Object.values(networkInterfaces()).flatMap(entries => entries ?? []).find(({ family, address }) => family === 'IPv4' && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(address))!.address

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

const world = new World()
const relay = await world.relayOnTheNetwork(await world.turn())
const made = await serveMedia(join(world.folder, 'media'))
const films = Bun.serve({
  port: 0,
  hostname: '0.0.0.0',
  fetch: request => fetch(new URL(new URL(request.url).pathname, made.origin), { method: request.method, headers: request.headers }),
})
await $`adb -s ${tvName} install -r -g ${tvApk}`.quiet()
await $`adb -s ${phoneName} install -r -g ${phoneApk}`.quiet()
const tv = await Television.on(join(folder, 'television'), tvName)
const phone = await Phone.on(join(folder, 'phone'), phoneName)

const home = (state: { phase: string; url?: string; problem?: string }) => state.phase === 'HOME' && state.url && !state.problem
/** An emulator without a graphics card takes its time to put a picture on its screen. */
const settle = () => Bun.sleep(4000)
const shows = (name: string) => until(`more than one plain colour for ${name}`, async () => look(await tv.picture(name), [0.2, 0.2, 0.8, 0.8]).varied > 0.03, 30_000)

const steps: Record<string, () => Promise<string | void>> = {
  async 'both apps start, and the phone is let in with the remote'() {
    await tv.open({ server: relay.host, name: 'Living room', hour: '18.4' }, { forget: true })
    await phone.open({ server: relay.host, name: 'Sam’s phone', hour: '13.0' }, { forget: true })
    const { url } = await tv.waitFor('a link', home, 90_000)
    await phone.shell('am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', `'${url!.replace(/^https?:\/\/[^/]*\//, 'contrail://')}'`)
    await phone.scene('ready')
    await phone.say(`play http://${here}:${films.port}/film.mp4`)
    await tv.allow()
    await tv.waitFor('the film', state => state.phase === 'LIVE', 60_000)
    await phone.waitFor('the remote control', view => view.scene === 'remote' && view.playing?.state === 'playing')
    await settle()
    await shows('film')
  },

  async 'the phone controls the film, and so does the remote'() {
    await phone.say('pause')
    await tv.waitFor('the pause', state => state.paused)
    await tv.press('DPAD_CENTER')
    await phone.waitFor('the film again', view => view.playing?.state === 'playing')
    await tv.press('DPAD_CENTER')
    await phone.waitFor('the pause of the remote', view => view.playing?.state === 'paused')
    await phone.say('seek 30000')
    await phone.waitFor('the jump', view => Math.abs((view.playing?.position ?? 0) - 30_000) < 1500)
    await phone.say('resume')
    await tv.waitFor('the film once more', state => state.paused === false)
    // What the television has set, and what it tells the phone about it.
    await phone.say('volume 35')
    await phone.waitFor('the volume', view => view.playing?.level === 35 && !view.playing.muted, 5000)
    await tv.waitFor('the volume to be kept', state => state.volume === 35, 10_000)
    await phone.front()
    await phone.press('VOLUME_UP', 'VOLUME_UP')
    await phone.waitFor('the volume keys', view => view.playing?.level === 45, 5000)
    await tv.waitFor('the volume keys to be kept', state => state.volume === 45, 10_000)
  },

  async 'a stream and a photo'() {
    await phone.say(`play http://${here}:${films.port}/hls/index.m3u8`)
    await phone.waitFor('the stream', view => view.playing?.title === 'index' && view.playing.state === 'playing', 60_000)
    await settle()
    await shows('stream')
    await phone.say(`play http://${here}:${films.port}/plan.png`)
    await phone.waitFor('the photo', view => view.playing?.mime === 'image/png', 60_000)
    await settle()
    await shows('photo')
  },

  async 'the screen of the phone'() {
    await phone.front()
    await phone.tap(/^Share this screen/)
    await phone.agreeToFilm()
    await phone.waitFor('the mirror', view => view.scene === 'mirror', 60_000)
    await tv.waitFor('the mirror', state => state.phase === 'LIVE', 60_000)
    /** Around the pattern it is grey, left and right alike, when the picture is as wide as the television and nothing is stretched. */
    const isWhole = (picture: PNG) => {
      const grey = (part: [number, number, number, number]) => { const { light, varied } = look(picture, part); return Math.abs(light - 0.53) < 0.06 && varied < 0.05 }
      return look(picture, [0.1, 0.18, 0.9, 0.34]).varied > 0.3 && grey([0.01, 0.15, 0.055, 0.85]) && grey([0.945, 0.15, 0.99, 0.85])
    }
    const lost = await tv.lost()
    let one!: PNG
    // The pattern lies on its side, and what is under it stands upright. Not every turn goes wrong when one can.
    for (let turn = 1; turn <= 4; turn++) {
      await phone.shell('am', 'start', '-W', '-n', 'sh.contrail.app/sh.contrail.phone.PatternActivity')
      await Bun.sleep(7000)
      one = await tv.picture(`mirror-${turn}`)
      expect(isWhole(one), `after turn ${turn} the picture on the television has another shape than the screen of the phone`)
      if (turn === 4) break
      await phone.press('BACK')
      await Bun.sleep(4000)
    }
    // Until there is another picture it would be black, and a phone that lies still may not send one for long.
    expect(await tv.lost() === lost, `${await tv.lost() - lost} pictures came before the view for them after a turn, and were lost`)
    await Bun.sleep(1500)
    expect(Buffer.compare(one.data, (await tv.picture('mirror-later')).data) !== 0, 'the mirror does not move')
    await tv.press('BACK')
    await Bun.sleep(1200)
    await tv.press('DPAD_CENTER')
    await tv.waitFor('home after the remote stopped it', home, 30_000)
    await phone.waitFor('a word about it', view => view.note === 'stopped_there' && view.scene !== 'mirror')
    await phone.front()
    await phone.find('Share this screen')
    await Bun.sleep(1500)
    await phone.picture('stopped-there')
  },
}

let failed = 0
for (const [name, step] of Object.entries(steps)) {
  const began = performance.now()
  try {
    await step()
    console.log(`pass  ${name}  ${((performance.now() - began) / 1000).toFixed(1)} s`)
  } catch (error) {
    failed++
    console.log(`FAIL  ${name}\n      ${(error as Error).message}\n      The television says: ${JSON.stringify(tv.state)}`)
    await tv.picture('failed').catch(() => {})
    await phone.picture('failed').catch(() => {})
    break
  }
}
console.log(failed ? 'It stopped there' : 'All passed')
tv.close()
phone.close()
made.close()
void films.stop(true)
if (failed) console.log(world.logs(40))
await until('everything to end', async () => (await world.close(false), true)).catch(() => {})
process.exit(failed ? 1 : 0)
