/**
 * The desktop app's way of sending, against a relay and a display without a screen.
 *
 *   cargo build -p contrail-receiver && cargo build -p contrail-sender --examples
 *   bun src/desktop.ts            everything
 *   bun src/desktop.ts mirror     only the tests with "mirror" in their name
 */
import { Cable } from './cable.ts'
import { Desk } from './desk.ts'
import { measure, readFrames } from './frames.ts'
import { PipeWire, TV } from './pipewire.ts'
import { Screen } from './screen.ts'
import { expect, GUESTS, LATENCY_LIMIT, near, run, type Tests } from './tests.ts'
import { until, WINDOWS } from './world.ts'

const tests: Tests = {
  async 'mirror by typed code, with someone at the display saying yes'({ world, relay }) {
    const tv = await world.receiver('Kitchen TV', relay)
    const sam = await Desk.start(world, 'sam', relay)
    sam.say(`code ${(await tv.status()).pairing.code}`)
    await sam.scene('ready')
    expect((await tv.status()).approval === null, 'the display asked before anyone pressed Share')
    const pressed = performance.now()
    sam.say('share screen')
    await sam.scene('approve', 'number')
    await tv.approve()
    await tv.waitFor('the picture', ({ cast }) => cast.state === 'playing')
    const took = Math.round(performance.now() - pressed)
    const view = await sam.scene('mirror')
    expect(view.showing?.source === 'screen' && view.display?.name === 'Kitchen TV' && view.display.known, `the window says ${JSON.stringify(view)}`)
    await Bun.sleep(6000)
    const seen = measure(readFrames(tv.frames))
    expect(seen.frames > 100, `only ${seen.frames} pictures came out of the decoder`)
    expect(seen.unreadable <= seen.frames * 0.01, `${seen.unreadable} of ${seen.frames} pictures were damaged`)
    expect(seen.width === 1280 && seen.height === 720, `the picture is ${seen.width} by ${seen.height}`)
    expect(seen.median < LATENCY_LIMIT, `the picture is ${seen.median} ms late`)
    sam.say('stop')
    await tv.waitFor('the home screen', ({ showing, cast }) => showing === 'home' && cast.state === 'idle')
    await sam.scene('ready')
    return `picture up ${took} ms after the press, ${seen.width}x${seen.height} at ${seen.fps} fps, ${seen.median} ms from drawn to decoded (95%: ${seen.p95} ms)`
  },

  async 'a link connects without a question, and the next time without a code'({ world, relay }) {
    const tv = await world.receiver('Lobby', relay)
    const ana = await Desk.start(world, 'ana', relay)
    ana.say(`open ${(await tv.status()).pairing.url}`)
    await ana.scene('ready')
    ana.say('share screen')
    await tv.approve()
    await ana.scene('mirror')
    ana.say('home')
    await tv.waitFor('the home screen', ({ showing }) => showing === 'home')
    // There may be displays of others on this network, which it does not know.
    const known = (await ana.scene('home')).displays.filter(display => display.known)
    expect(known.length === 1 && known[0]!.name === 'Lobby', `it knows ${JSON.stringify(known)}`)
    ana.say(`display ${known[0]!.id}`)
    await ana.scene('ready')
    ana.say('share screen')
    await ana.scene('mirror')
    await tv.waitFor('the picture', ({ cast, approval }) => cast.state === 'playing' && approval === null)
    // The program ends, and what it showed goes with it.
    ana.say('quit')
    await tv.waitFor('the home screen again', ({ showing }) => showing === 'home', 5000)
  },

  async 'a code of a display on this network goes straight to it'({ world, relay }) {
    const tv = await world.receiver('Porch', relay, GUESTS)
    const sam = await Desk.start(world, 'sam', relay)
    const { half, id } = (await sam.waitFor('the display to be found', view => view.displays.some(({ name }) => name === 'Porch'), 10_000)).displays.find(({ name }) => name === 'Porch')!
    const code = (await tv.status()).pairing.code!
    expect(code.startsWith(half!), `${half} is not the beginning of ${code}`)
    await relay.stop()
    sam.say(`code ${code}`)
    const { display } = await sam.scene('ready')
    expect(display?.id === id, 'that is another display')
    await Bun.sleep(1000)
    sam.say('share screen')
    await sam.scene('mirror')
    await until('pictures', () => readFrames(tv.frames).length > 20)
  },

  async 'a wrong code says so, and does not ask on the display'({ world, relay }) {
    const tv = await world.receiver('Office', relay)
    const sam = await Desk.start(world, 'sam', relay)
    const code = (await tv.status()).pairing.code!
    sam.say(`code ${code.slice(0, -1)}${code.endsWith('A') ? 'C' : 'A'}`)
    const { failure } = await sam.scene('trouble')
    expect(failure?.reason === 'bad_code', `it says ${JSON.stringify(failure)}`)
    const status = await tv.status()
    expect(status.approval === null && status.showing === 'home', 'the display reacted to a wrong code')
    sam.say('home')
    sam.say('code 22 2222')
    const { codeFailure } = await sam.waitFor('a word about the code', view => view.codeFailure !== null)
    expect(codeFailure?.reason === 'code_unknown', `it says ${JSON.stringify(codeFailure)}`)
  },

  async 'the display asks for a number when nobody can press a button on it'({ world, relay, media }) {
    const tv = await world.receiver('Corridor', relay, '[policy]\napproval_method = "number"\n')
    const ana = await Desk.start(world, 'ana', relay)
    ana.say(`open ${(await tv.status()).pairing.url}`)
    ana.say(`play ${media.origin}/film.mp4`)
    await ana.scene('number')
    const { approval } = await tv.waitFor('the question', status => status.approval?.method === 'number')
    ana.say(`number ${approval!.number === '11' ? '12' : '11'}`)
    await ana.waitFor('a word about the number', view => view.numberWrong)
    ana.say(`number ${approval!.number}`)
    await tv.waitFor('the film', ({ cast }) => cast.state === 'playing')
    await ana.scene('remote')
  },

  async 'a link plays, pauses, jumps and gets louder, and goes on when its sender leaves'({ world, relay, media }) {
    const tv = await world.receiver('Den', relay, GUESTS)
    const sam = await Desk.start(world, 'sam', relay)
    sam.say(`open ${(await tv.status()).pairing.url}`)
    sam.say(`play ${media.origin}/hls/index.m3u8`)
    await tv.waitFor('the stream', ({ cast }) => cast.state === 'playing' && near(cast.media?.duration, 60_000, 1500))
    const view = await sam.waitFor('the remote control', view => view.scene === 'remote' && view.playing?.state === 'playing')
    expect(view.playing!.ours && view.playing!.title === 'index', `it says ${JSON.stringify(view.playing)}`)
    sam.say('pause')
    await tv.waitFor('a pause', ({ cast }) => cast.state === 'paused', 3000)
    sam.say('seek 30000')
    // To where a picture stands on its own.
    await tv.waitFor('a jump', ({ cast }) => near(cast.media?.position, 30_000, 4100), 5000)
    sam.say('volume 33')
    await tv.waitFor('another volume', ({ cast }) => cast.volume.level === 33, 3000)
    sam.say('resume')
    await tv.waitFor('the stream again', ({ cast }) => cast.state === 'playing', 5000)
    sam.say('quit')
    await Bun.sleep(1500)
    expect((await tv.status()).cast.state === 'playing', 'the stream ended with its sender')
  },

  async 'two computers with the same film have the same remote control'({ world, relay, media }) {
    const tv = await world.receiver('Lounge', relay, GUESTS)
    const link = (await tv.status()).pairing.url
    const sam = await Desk.start(world, 'sam', relay)
    sam.say(`open ${link}`)
    sam.say(`play ${media.origin}/film.mp4`)
    await sam.waitFor('the film', view => view.scene === 'remote' && view.playing?.state === 'playing')
    const ana = await Desk.start(world, 'ana', relay)
    // Nobody hears what is on before the display has let them in. She presses Share, hears of the film, and leaves it on.
    ana.say(`open ${link}`)
    await ana.scene('ready')
    ana.say('share screen')
    await ana.scene('replace')
    ana.say('cancel')
    const joined = await ana.waitFor('the film of the other', view => view.scene === 'remote' && view.playing?.state === 'playing')
    expect(!joined.playing!.ours, 'she thinks that it is hers')
    /** How far apart the two and the display say that the film is. */
    const apart = async () => {
      const { cast } = await tv.status()
      const now = Date.now()
      const places = [sam, ana].map(({ view }) => view!.playing!.position + (view!.playing!.state === 'playing' ? now - view!.playing!.at : 0))
      return Math.max(...places, cast.media!.position!) - Math.min(...places, cast.media!.position!)
    }
    const playing = await apart()
    ana.say('seek 30000')
    ana.say('pause')
    for (const one of [sam, ana]) await one.waitFor('the pause', ({ playing }) => playing?.state === 'paused' && near(playing.position, 30_000, 1500), 5000)
    const paused = await apart()
    expect(playing < 400 && paused < 250, `they are ${playing} ms apart, and ${paused} ms in a pause`)
    sam.say('volume 20')
    await ana.waitFor('the volume', ({ playing }) => playing?.level === 20, 3000)
    sam.say('stop')
    await ana.waitFor('the end', ({ scene }) => scene !== 'remote', 5000)
    return `${Math.round(playing)} ms apart while it plays, ${Math.round(paused)} ms in a pause`
  },

  async 'a file goes straight across the network'({ world, relay, media }) {
    const tv = await world.receiver('Studio', relay, GUESTS)
    const ana = await Desk.start(world, 'ana', relay)
    ana.say(`open ${(await tv.status()).pairing.url}`)
    ana.say(`file ${media.folder}/film.mp4`)
    const { cast } = await tv.waitFor('the file', ({ cast }) => cast.state === 'playing' && near(cast.media?.duration, 60_000, 500))
    expect(cast.session?.mode === 'url' && cast.media?.title === 'film', `it is ${JSON.stringify(cast)}`)
    await ana.scene('remote')
    ana.say('seek 40000')
    await tv.waitFor('a jump into the file', ({ cast }) => (cast.media?.position ?? 0) > 39_000 && cast.state === 'playing', 8000)
    ana.say('quit')
    await tv.waitFor('the end, because its sender left', ({ showing }) => showing === 'home', 10_000)
  },

  async 'a file goes over the media connection when a relay is in between'({ world, relay, media }) {
    const tv = await world.receiver('Annexe', relay, GUESTS)
    const ana = await Desk.start(world, 'ana', relay)
    // A code says nothing about where the display is.
    ana.say(`code ${(await tv.status()).pairing.code}`)
    await ana.scene('ready')
    ana.say(`file ${media.folder}/film.mp4`)
    await tv.waitFor('the file', ({ cast }) => cast.state === 'playing' && cast.session?.mode === 'file' && near(cast.media?.duration, 60_000, 500))
    await ana.scene('remote')
    ana.say('seek 40000')
    await tv.waitFor('a jump into the file', ({ cast }) => (cast.media?.position ?? 0) > 39_000 && cast.state === 'playing', 8000)
    ana.say(`file ${media.folder}/plan.png`)
    await tv.waitFor('a picture after it', ({ cast }) => cast.state === 'playing' && cast.media?.mime === 'image/png')
  },

  async 'a photo stays on, although the display has all of it'({ world, relay, media }) {
    const tv = await world.receiver('Mantelpiece', relay, GUESTS)
    const ana = await Desk.start(world, 'ana', relay)
    ana.say(`code ${(await tv.status()).pairing.code}`)
    await ana.scene('ready')
    ana.say(`file ${media.folder}/plan.png`)
    const { cast } = await tv.waitFor('the photo', ({ cast }) => cast.state === 'playing' && cast.session?.mode === 'file')
    for (const end = performance.now() + 30_000; performance.now() < end; await Bun.sleep(500)) {
      const now = await tv.status()
      expect(now.cast.state === 'playing' && now.cast.session?.sid === cast.session?.sid, `it did not stay on: ${JSON.stringify(now.cast)}`)
      expect(ana.view?.scene === 'remote', `the window says ${JSON.stringify(ana.view)}`)
    }
    expect(world.log('ana').split('a new media connection').length === 2, 'this end took the connection for broken')
  },

  async 'someone else is asked about before their cast is replaced'({ world, relay, media }) {
    const tv = await world.receiver('Hall', relay, GUESTS)
    const [sam, ana] = [await Desk.start(world, 'sam', relay), await Desk.start(world, 'ana', relay)]
    const { url } = (await tv.status()).pairing
    sam.say(`open ${url}`)
    sam.say(`play ${media.origin}/film.mp4`)
    const first = await tv.waitFor('the film', ({ cast }) => cast.state === 'playing')
    // Ana does not know yet that something is on.
    ana.say(`open ${url}`)
    ana.say('share screen')
    const { replace } = await ana.scene('replace')
    expect(replace === 'A test', `it names ${replace}`)
    expect((await tv.status()).cast.session?.sid === first.cast.session?.sid, 'the film was replaced without asking')
    ana.say('replace')
    await tv.waitFor('the new cast', ({ cast }) => cast.session?.mode === 'mirror' && cast.state === 'playing')
    await sam.waitFor('the first one to be told', view => view.note === 'replaced')
    // Whoever sees whose cast it is has agreed to replace it.
    await sam.waitFor('the name of the other', view => view.scene === 'remote' && view.playing?.ours === false)
    sam.say(`play ${media.origin}/film.mp4`)
    await tv.waitFor('the film again', ({ cast }) => cast.session?.mode === 'url' && cast.state === 'playing')
    expect(!sam.scenes.includes('replace'), 'it asked although it had said')
  },

  async 'a mirror pauses for longer than a lost connection may last'({ world, relay }) {
    const tv = await world.receiver('Gallery', relay, GUESTS)
    const ana = await Desk.start(world, 'ana', relay)
    ana.say(`open ${(await tv.status()).pairing.url}`)
    ana.say('share screen')
    await ana.scene('mirror')
    await until('pictures', () => readFrames(tv.frames).length > 20)
    const { sid } = (await tv.status()).cast.session!
    ana.say('pause')
    await ana.waitFor('the pause', view => view.showing?.held === true)
    await Bun.sleep(500)
    const before = readFrames(tv.frames).length
    await Bun.sleep(17_000)
    const paused = await tv.status()
    expect(paused.cast.state === 'playing' && paused.cast.session?.sid === sid, `a pause ended the cast: ${JSON.stringify(paused.cast)}`)
    expect(readFrames(tv.frames).length <= before + 1, 'pictures arrive during a pause')
    ana.say('resume')
    await until('pictures again', () => readFrames(tv.frames).length > before + 20)
  },

  async 'a cast outlives a restart of the relay'({ world, relay }) {
    const tv = await world.receiver('Foyer', relay, GUESTS)
    const sam = await Desk.start(world, 'sam', relay)
    sam.say(`code ${(await tv.status()).pairing.code}`)
    await sam.scene('ready')
    sam.say('share screen')
    await sam.scene('mirror')
    await relay.stop()
    await sam.waitFor('a word about the connection', view => !view.connected)
    const before = readFrames(tv.frames).length
    await until('pictures without a relay', () => readFrames(tv.frames).length > before + 30)
    await relay.start()
    await sam.waitFor('the connection again', view => view.connected, 40_000)
    sam.say('stop')
    await tv.waitFor('the home screen', ({ showing }) => showing === 'home', 40_000)
  },

  async 'a strip of the screen that is too narrow for a graphics chip'({ world, relay }) {
    const tv = await world.receiver('Bar', relay, GUESTS)
    const sam = await Desk.start(world, 'sam', relay, { CONTRAIL_STAND_IN: 'nvh264enc,128' })
    sam.say(`open ${(await tv.status()).pairing.url}`)
    await sam.scene('ready')
    const sizes: string[] = []
    // The second is wider than it can be enlarged to, so it gets bars above and below.
    for (const [width, height, wide, high] of [[400, 40, 1280, 128], [1200, 24, 1920, 128]] as const) {
      sam.say('share region')
      await sam.scene('region')
      sam.say(`region 40 80 ${width} ${height}`)
      await sam.scene('mirror')
      const from = readFrames(tv.frames).length
      await until('pictures of the strip', () => readFrames(tv.frames).length > from + 30)
      const seen = readFrames(tv.frames).at(-1)!
      expect(seen.width === wide && seen.height === high, `${width}x${height} came as ${seen.width}x${seen.height}`)
      sizes.push(`${width}x${height} as ${seen.width}x${seen.height}`)
      sam.say('stop')
      await sam.scene('ready')
    }
    expect(/encoder="?nvh264enc/.test(Bun.stripANSI(world.log('sam'))), 'the stand-in was not used')
    return sizes.join(', ')
  },

  async 'a full desktop, which moves and then stands still'({ world, relay }) {
    const tv = await world.receiver('Office', relay, GUESTS)
    const sam = await Desk.start(world, 'sam', relay, { CONTRAIL_SHARE_PATTERN: 'full' })
    sam.say(`open ${(await tv.status()).pairing.url}`)
    const pressed = performance.now()
    sam.say('share screen')
    await until('the first picture', () => readFrames(tv.frames).length > 0)
    const took = Math.round(performance.now() - pressed)
    await until('more pictures', () => readFrames(tv.frames).length > 150, 25_000)
    const frames = readFrames(tv.frames)
    const { width, height } = frames.at(-1)!
    expect(width === 1920 && height === 1080, `the picture is ${width} by ${height}`)
    // Four a second come while nothing moves.
    const gaps = frames.slice(1).map(({ at }, index) => Math.round((at - frames[index]!.at) / 1000))
    const asked = (world.log('Office').match(/asking for a fresh one/g) ?? []).length
    expect(asked === 0 && Math.max(...gaps) < 600, `the display asked for a fresh picture ${asked} times, and had none for ${Math.max(...gaps)} ms`)
    return `the first picture ${took} ms after the press, and never more than ${Math.max(...gaps)} ms without a new one`
  },

  async 'an encoder that fails in the middle is replaced by the next'({ world, relay }) {
    const took: string[] = []
    for (const how of ['error', 'quiet']) {
      const tv = await world.receiver(`Loft ${how}`, relay, GUESTS)
      const sam = await Desk.start(world, `sam-${how}`, relay, { CONTRAIL_STAND_IN: `nvh264enc,16,90,${how}` })
      sam.say(`open ${(await tv.status()).pairing.url}`)
      sam.say('share screen')
      await sam.scene('mirror')
      const { sid } = (await tv.status()).cast.session!
      const log = () => Bun.stripANSI(world.log(`sam-${how}`))
      await until('the encoder to fail', () => log().includes('the encoder failed'), 20_000)
      const failed = performance.now()
      await until('another encoder', () => /encoder="?(?!nvh264enc)\w/.test(log()))
      const from = readFrames(tv.frames).length
      await until('pictures from it', () => readFrames(tv.frames).length > from + 30)
      took.push(`${Math.round(performance.now() - failed)} ms after ${how}`)
      const { cast } = await tv.status()
      expect(cast.state === 'playing' && cast.session?.sid === sid, `the cast is ${JSON.stringify(cast)}`)
      expect(!sam.scenes.includes('trouble'), `it said ${sam.scenes.join(', ')}`)
      // The next cast knows better from the start.
      sam.say('stop')
      await sam.scene('ready')
      sam.say('share screen')
      await sam.scene('mirror')
      expect(log().match(/encoder="?nvh264enc/g)!.length === 2, 'the encoder that failed was taken again')
      sam.say('quit')
    }
    return `31 pictures from the next one ${took.join(', ')}`
  },

  async 'the network is gone for a while'({ world }) {
    const cable = await Cable.lay()
    try {
      const relay = await world.relayOnTheNetwork()
      const tv = await world.receiver('Terrace', relay, GUESTS)
      const sam = await Desk.start(world, 'sam', relay, {}, cable.through)
      sam.say(`open ${(await tv.status()).pairing.url}`)
      sam.say('share screen')
      await sam.scene('mirror')
      const pictures = () => readFrames(tv.frames).length
      await until('pictures', () => pictures() > 20)
      const { sid } = (await tv.status()).cast.session!
      // Shorter than the time that a display waits for somebody.
      await cable.pull()
      await Bun.sleep(9000)
      const before = pictures()
      await cable.plug()
      let back = performance.now()
      await until('pictures again', () => pictures() > before + 10, 8000)
      const short = Math.round(performance.now() - back)
      expect((await tv.status()).cast.session?.sid === sid, 'it is another cast')
      // Longer. The display gives up on the picture, and the app has to find its way back to it.
      await cable.pull()
      await sam.waitFor('a word about the connection', view => !view.connected, 40_000)
      // By now it tries every half a minute, and has just done so.
      await Bun.sleep(37_000)
      await cable.plug()
      back = performance.now()
      await sam.waitFor('the display again', view => view.connected, 6000)
      const long = Math.round(performance.now() - back)
      await Bun.sleep(1000)
      // "The display did not answer", if it says so, and then something new.
      sam.say('else')
      await sam.scene('ready')
      sam.say('share screen')
      await sam.scene('mirror')
      return `pictures ${short} ms after 9 seconds without it, and the display ${long} ms after a longer time`
    } finally {
      await cable.remove()
    }
  },

  async 'mirror through a TURN server'({ world }) {
    const relay = await world.relay(await world.turn())
    const tv = await world.receiver('Shed', relay, GUESTS)
    const sam = await Desk.start(world, 'sam', relay, { CONTRAIL_ONLY_RELAYED: '3600' })
    sam.say(`code ${(await tv.status()).pairing.code}`)
    await sam.scene('ready')
    sam.say('share screen')
    await sam.scene('mirror')
    await Bun.sleep(4000)
    const seen = measure(readFrames(tv.frames))
    expect(seen.median < 250, `the picture is ${seen.median} ms late`)
    return `${seen.width}x${seen.height} at ${seen.fps} fps, ${seen.median} ms from drawn to decoded (95%: ${seen.p95} ms)`
  },

  async 'a cast through a TURN server outlives the credentials for it'({ world }) {
    const relay = await world.relay(await world.turn())
    const tv = await world.receiver('Garage', relay, GUESTS)
    const sam = await Desk.start(world, 'sam', relay, { CONTRAIL_ONLY_RELAYED: '4' })
    sam.say(`code ${(await tv.status()).pairing.code}`)
    await sam.scene('ready')
    sam.say('share screen')
    await sam.scene('mirror')
    const { sid } = (await tv.status()).cast.session!
    await until('another connection', () => (world.log('sam').match(/making another one/g) ?? []).length >= 2, 15_000)
    const before = readFrames(tv.frames).length
    await until('pictures over it', () => readFrames(tv.frames).length > before + 30)
    const { cast } = await tv.status()
    expect(cast.state === 'playing' && cast.session?.sid === sid, `the cast is ${JSON.stringify(cast)}`)
  },

  async 'the sound of this computer plays on the display'({ world, relay }) {
    const audio = await PipeWire.start(world)
    const { XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS, PULSE_SERVER } = audio.env as Record<string, string> & { XDG_RUNTIME_DIR: string }
    const env = { XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: DBUS_SESSION_BUS_ADDRESS!, PULSE_SERVER: PULSE_SERVER! }
    const tv = await world.receiver('Music room', relay, GUESTS, { ...env, PULSE_SINK: TV })
    const sam = await Desk.start(world, 'sam', relay, env)
    audio.play(440)
    sam.say(`open ${(await tv.status()).pairing.url}`)
    sam.say('share screen')
    const { showing } = await sam.scene('mirror')
    expect(showing?.sound === true, 'it says that there is no sound')
    await until('the tone', async () => near(await audio.listen(TV), 440, 3), 20_000)
    sam.say('pause')
    await Bun.sleep(1000)
    expect((await audio.listen(TV)) === 0, 'it plays on during a pause')
    sam.say('resume')
    await until('the tone again', async () => near(await audio.listen(TV), 440, 3), 10_000)
    // Losing the sound for a moment is no reason to lose the picture.
    const { sid } = (await tv.status()).cast.session!
    await audio.cut('Contrail')
    await until('a word about it', () => world.log('sam').includes('the sound has stopped'))
    await until('the tone once more', async () => near(await audio.listen(TV), 440, 3), 10_000)
    expect((await tv.status()).cast.session?.sid === sid && !sam.scenes.includes('trouble'), 'the picture was lost with the sound')
  },

  async 'the screen of a Wayland desktop, through the portal and PipeWire'({ world, relay }) {
    const audio = await PipeWire.start(world)
    const screen = await Screen.start(world)
    await screen.pattern(true)
    const node = await audio.show(['ximagesrc', 'use-damage=false', '!', 'video/x-raw,framerate=30/1'], { DISPLAY: screen.env['DISPLAY']! })
    const said = await audio.portal(node)
    const tv = await world.receiver('Kitchen TV', relay, GUESTS)
    const env = { ...audio.env, CONTRAIL_SHARE_PATTERN: '', PULSE_SERVER: 'unix:/nowhere' }
    const ana = await Desk.start(world, 'ana', relay, env)
    await ana.waitFor('the portal to be found', view => view.chooser === 'system')
    ana.say(`open ${(await tv.status()).pairing.url}`)
    ana.say('share screen')
    await ana.scene('mirror')
    await Bun.sleep(5000)
    const seen = measure(readFrames(tv.frames))
    expect(seen.frames > 60, `only ${seen.frames} pictures came out of the decoder`)
    expect(seen.unreadable <= seen.frames * 0.1, `${seen.unreadable} of ${seen.frames} pictures were damaged`)
    expect(seen.width === 1280 && seen.height === 720, `the picture is ${seen.width} by ${seen.height}`)
    expect(seen.median < LATENCY_LIMIT, `the picture is ${seen.median} ms late`)
    // 4 is for sleeping, and 8 for a screen that turns itself off.
    expect(said.findLast(line => 'awake' in line)?.['awake'] === 12, 'the computer may go to sleep while its screen is on the display')
    ana.say('stop')
    await until('the permission to be given back', () => said.some(line => line['closed']))
    await until('the computer to be allowed to sleep', () => said.findLast(line => 'awake' in line)?.['awake'] === 0)
    // The answer to the first question is good for the second.
    ana.say('share screen')
    await ana.scene('mirror')
    const asked = said.flatMap(line => (line['select'] ? [line['select'] as Record<string, unknown>] : []))
    expect(asked.length === 2 && asked[0]!['token'] === '' && asked[1]!['token'] === 'token-1', `it asked ${JSON.stringify(asked)}`)
    expect(asked[0]!['cursor'] === 2 && asked[0]!['persist'] === 2 && asked[0]!['types'] === 1, `it asked ${JSON.stringify(asked)}`)
    // A window is another one each time.
    ana.say('stop')
    await ana.scene('ready')
    ana.say('share window')
    await ana.scene('mirror')
    const last = () => said.flatMap(line => (line['select'] ? [line['select'] as Record<string, unknown>] : [])).at(-1)!
    expect(last()['types'] === 2 && last()['token'] === '' && last()['persist'] === 0, `for a window it asked ${JSON.stringify(last())}`)
    // The stand-in gives a token for the window all the same. The screen is asked for with its own, or it would be the window again.
    ana.say('stop')
    await ana.scene('ready')
    ana.say('share screen')
    await ana.scene('mirror')
    expect(last()['types'] === 1 && last()['token'] === 'token-2', `for the screen after a window it asked ${JSON.stringify(last())}`)
    return `${seen.width}x${seen.height} at ${seen.fps} fps, ${seen.median} ms from drawn in a browser to decoded (95%: ${seen.p95} ms)`
  },

  async 'a screen on which nothing moves is there all the same'({ world, relay }) {
    const audio = await PipeWire.start(world)
    const said = await audio.portal(await audio.show(['videotestsrc', 'is-live=true', 'pattern=smpte', '!', 'video/x-raw,width=1280,height=720,framerate=1/4']))
    const tv = await world.receiver('Hallway', relay, GUESTS)
    const ana = await Desk.start(world, 'ana', relay, { ...audio.env, CONTRAIL_SHARE_PATTERN: '', PULSE_SERVER: 'unix:/nowhere' })
    ana.say(`open ${(await tv.status()).pairing.url}`)
    ana.say('share screen')
    await ana.scene('mirror')
    await until('the first picture', () => readFrames(tv.frames).length > 0)
    const before = readFrames(tv.frames).length
    await Bun.sleep(4000)
    // One in 4 seconds comes from the desktop. The others are the same again, for a display that has lost one.
    expect(readFrames(tv.frames).length - before >= 8, `only ${readFrames(tv.frames).length - before} pictures in 4 seconds`)
    expect(said.filter(line => line['remote']).length === 1, 'it asked for the picture more than once')
  },

  async 'the display asks about the name that was chosen while the code was already typed'({ world, relay, media }) {
    const tv = await world.receiver('Pantry', relay)
    const mia = await Desk.start(world, 'mia', relay)
    mia.say(`code ${(await tv.status()).pairing.code}`)
    await mia.scene('ready')
    mia.say('name Mia')
    mia.say(`play ${media.origin}/film.mp4`)
    const asked = await tv.waitFor('the question', ({ approval }) => approval !== null)
    expect(asked.approval!.name === 'Mia' && mia.view?.me === 'Mia', `the display asks about ${asked.approval!.name}, and the window says ${mia.view?.me}`)
    await tv.approve()
    await tv.waitFor('the film', ({ cast }) => cast.state === 'playing' && cast.session?.owner.name === 'Mia')
    mia.say('name Mia’s laptop')
    await until('the display to hear of the next name', async () => ((await tv.call('GET', 'devices')) as unknown as { devices: { name: string }[] }).devices[0]?.name === 'Mia’s laptop', 5000)
  },

  async 'a display that is switched off is said to be, and one that loses its power is not waited for without end'({ world, relay, media }) {
    for (const [name, off, reason] of [['Porch', 'switched off', 'switched_off'], ['Shed', 'unplugged', 'offline']] as const) {
      // Whoever ends a program on Windows does not ask it, so it cannot say goodbye either.
      if (WINDOWS && off === 'switched off') continue
      const tv = await world.receiver(name, relay, GUESTS)
      const sam = await Desk.start(world, `sam at ${name}`, relay)
      sam.say(`open ${(await tv.status()).pairing.url}`)
      sam.say(`play ${media.origin}/film.mp4`)
      await sam.scene('remote')
      await tv.waitFor('the film', ({ cast }) => cast.state === 'playing')
      if (off === 'unplugged') await world.unplug(name)
      else await world.switchOff(name)
      const view = await sam.waitFor(`the reason for a display that is ${off}`, view => view.failure !== null, off === 'unplugged' ? 90_000 : 5000)
      expect(view.failure?.reason === reason, `it says ${JSON.stringify(view.failure)}`)
    }
  },

  async 'media that cannot be played says so, and a display that is off is said to be off'({ world, relay, media }) {
    const tv = await world.receiver('Attic', relay, GUESTS)
    const sam = await Desk.start(world, 'sam', relay)
    sam.say(`open ${(await tv.status()).pairing.url}`)
    sam.say(`play ${media.origin}/missing.mp4`)
    const missing = await sam.scene('trouble')
    expect(missing.failure?.reason === 'load_failed', `it says ${JSON.stringify(missing.failure)}`)
    sam.say('home')
    await world.unplug('Attic')
    const { displays } = await sam.scene('home')
    sam.say(`display ${displays.find(display => display.known)!.id}`)
    const off = await sam.waitFor('the reason', view => view.failure !== null, 25_000)
    expect(off.failure?.reason === 'offline', `it says ${JSON.stringify(off.failure)}`)
  },
}

await run(tests)
