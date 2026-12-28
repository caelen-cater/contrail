/**
 * The desktop app on Windows, on the desktop of the computer that runs this, against a relay and a display without a screen.
 * It opens windows, moves the mouse and presses keys, so it is for a computer that nobody uses.
 *
 *   bun run --cwd apps/desktop build
 *   cargo build -p contrail-desktop -p contrail-receiver && cargo build -p contrail-sender --examples
 *   bun src/desktop-windows.ts            everything, or only the tests with some word in their name
 *   SHOTS=<folder> bun src/desktop-windows.ts     keeps pictures
 */
import { spawnSync } from 'bun'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { alike, type Colour, middle, paint, parts, type Rgb } from './colours.ts'
import { Desk } from './desk.ts'
import { measure, readFrames } from './frames.ts'
import { pitch } from './sound.ts'
import { expect, GUESTS, LATENCY_LIMIT, near, run, type Tests } from './tests.ts'
import { AppWindow, Desktop, type Profile, profile } from './windows-desktop.ts'
import { built, NotRun, type Relay, until, type World } from './world.ts'

const APP = process.env['CONTRAIL_DESKTOP'] ?? built('contrail')
const SHOTS = process.env['SHOTS']
const MENU = 'Send to Contrail'
/** The real screen, and not the picture that other tests draw. */
const REAL = { CONTRAIL_SHARE_PATTERN: '' }

const shot = async (desktop: Desktop, name: string) => void (SHOTS && (await desktop.shot(join(SHOTS, `${name}.png`))))

/** Opens an app that has never been started, but knows our relay. */
async function open(world: World, relay: Relay, words: string[] = [], more: Record<string, unknown> = {}): Promise<{ app: AppWindow; own: Profile }> {
  const own = profile(world)
  await settings(own, relay, more)
  const folders = ['--settings', join(own.APPDATA, 'Contrail'), '--state', join(own.LOCALAPPDATA, 'Contrail')]
  try {
    return { app: await AppWindow.open(world, APP, [...folders, ...words], own), own }
  } catch (error) {
    await shot(Desktop.start(world), 'no-window')
    throw error
  }
}

async function settings(own: Profile, relay: Relay, more: Record<string, unknown> = {}): Promise<void> {
  mkdirSync(join(own.APPDATA, 'Contrail'), { recursive: true })
  await Bun.write(join(own.APPDATA, 'Contrail/desktop.json'), JSON.stringify({ name: 'Sam’s PC', relay: relay.host, ...more }))
}

/** The local API of the display that the app has started. */
async function display(own: Profile, method: string, path: string, body?: unknown): Promise<unknown> {
  const key = (await Bun.file(join(own.LOCALAPPDATA, 'Contrail/api-key')).text()).trim()
  const answer = await fetch(`http://127.0.0.1:27272/v1/${path}`, { method, headers: { authorization: `Bearer ${key}` }, ...(body !== undefined && { body: JSON.stringify(body) }) })
  if (!answer.ok) throw new Error(`${path}: ${await answer.text()}`)
  return answer.json()
}

const tests: Tests = {
  async 'the whole screen'({ world, relay }) {
    const desktop = Desktop.start(world)
    const tv = await world.receiver('Kitchen TV', relay, GUESTS)
    const { browser } = await desktop.pattern(true)
    await shot(desktop, '0-pattern')
    const sam = await Desk.start(world, 'sam', relay, REAL)
    sam.say(`open ${(await tv.status()).pairing.url}`)
    await sam.scene('ready')
    sam.say('share screen')
    await sam.scene('mirror')
    await Bun.sleep(8000)
    const seen = measure(readFrames(tv.frames))
    await shot(desktop, '0-shared')
    await browser.close()
    // What keeps this computer from sleeping, with the reason that each program gives.
    const awake = () => spawnSync(['powercfg', '/requests']).stdout.toString().includes('Something from this computer is on a display')
    expect(awake(), 'the computer may go to sleep while its screen is on the display')
    sam.say('stop')
    await until('the computer to be allowed to sleep', () => !awake())
    expect(seen.frames > 60, `only ${seen.frames} pictures came out of the decoder`)
    expect(seen.unreadable <= seen.frames * 0.05, `${seen.unreadable} of ${seen.frames} pictures were damaged`)
    expect(seen.width === 1280 && seen.height === 720, `the picture is ${seen.width} by ${seen.height}`)
    expect(seen.median < LATENCY_LIMIT, `the picture is ${seen.median} ms late`)
    const log = Bun.stripANSI(world.log('sam'))
    return `${seen.width}x${seen.height} at ${seen.fps} fps, ${seen.median} ms from drawn in a browser to decoded (95%: ${seen.p95} ms), with ${/encoder="?(\w+)/.exec(log)?.[1]} and ${/yellow line.*/.exec(log)?.[0] ?? 'no yellow line'}`
  },

  async 'one window, also when another one covers it'({ world, relay }) {
    const desktop = Desktop.start(world)
    const tv = await world.receiver('Office', relay, GUESTS)
    const { browser } = await desktop.pattern(false)
    const sam = await Desk.start(world, 'sam', relay, REAL)
    sam.say(`open ${(await tv.status()).pairing.url}`)
    await sam.scene('ready')
    sam.say('share window')
    const { choices } = await sam.scene('picking')
    const pattern = choices.find(({ name }) => name.startsWith('Contrail test pattern'))
    expect(pattern, `it lists ${JSON.stringify(choices)}`)
    sam.say(`pick ${pattern.id}`)
    await sam.scene('mirror')
    await until('pictures', () => readFrames(tv.frames).length > 20)
    const cover = world.run('cover', ['notepad'])
    await Bun.sleep(3000)
    await shot(desktop, '1-covered')
    const from = readFrames(tv.frames).length
    await until('more pictures', () => readFrames(tv.frames).length > from + 30)
    const seen = readFrames(tv.frames).at(-1)!
    cover.kill()
    // Whoever closes the window has stopped sharing it.
    await browser.close()
    await tv.waitFor('the home screen', ({ showing }) => showing === 'home', 20_000)
    const { failure } = await sam.scene('trouble', 'ready')
    return `${seen.width}x${seen.height}, and afterwards it says ${failure?.reason ?? 'nothing'}. It listed ${choices.map(({ name }) => name).join(', ')}`
  },

  async 'the sound of this computer'({ world, relay }) {
    if (!Bun.which('gst-launch-1.0')) throw new NotRun('there is no gst-launch-1.0 to play a tone with')
    const heard = join(world.folder, 'heard.raw')
    const tv = await world.receiver('Music room', relay, GUESTS, { CONTRAIL_SOUND_TO: heard })
    const tone = (name: string) => void world.run(name, ['gst-launch-1.0', '-q', 'audiotestsrc', 'is-live=true', 'freq=440', '!', 'audioconvert', '!', 'audioresample', '!', 'wasapi2sink'])
    tone('tone')
    const sam = await Desk.start(world, 'sam', relay)
    sam.say(`open ${(await tv.status()).pairing.url}`)
    sam.say('share screen')
    const { showing } = await sam.scene('mirror')
    expect(showing?.sound === true, 'it says that there is no sound')
    const listen = async () => pitch(await Bun.file(heard).arrayBuffer())
    await until('the tone', async () => near(await listen(), 440, 3), 20_000)
    sam.say('pause')
    await until('silence', async () => (await listen()) === 0, 10_000)
    sam.say('resume')
    await until('the tone again', async () => near(await listen(), 440, 3), 10_000)
    // The speakers go away under everybody who uses them, as when headphones are pulled out, and come back.
    const { sid } = (await tv.status()).cast.session!
    const restarted = spawnSync(['powershell', '-NoProfile', '-Command', 'Restart-Service Audiosrv -Force'])
    expect(restarted.success, `the sound of Windows could not be started again: ${restarted.stderr}`)
    await Bun.sleep(2000)
    tone('another tone')
    const from = Bun.file(heard).size
    await until('the tone once more', async () => Bun.file(heard).size > from + 200_000 && near(await listen(), 440, 3), 20_000)
    expect((await tv.status()).cast.session?.sid === sid && !sam.scenes.includes('trouble'), 'the picture was lost with the sound')
    return `after a restart of Windows' own sound: ${/the sound has stopped.*/.exec(Bun.stripANSI(world.log('sam')))?.[0] ?? 'nothing was noticed'}`
  },

  async 'the app by hand: a code, a yes, a screen, a pause, the keys to stop'({ world, relay }) {
    const desktop = Desktop.start(world)
    const tv = await world.receiver('Kitchen TV', relay)
    const { app } = await open(world, relay)
    await app.reads(/Enter the code on your display|Displays on this network/)
    await shot(desktop, '2-app')
    const [{ x, y, width, height }, room] = [(await desktop.windows('Contrail'))[0]!, await desktop.room()]
    const inside = x >= room.x && y >= room.y && x + width <= room.x + room.width && y + height <= room.y + room.height
    expect(inside, `the window is at ${x},${y} with ${width}x${height}, and there is room at ${JSON.stringify(room)}`)
    await app.page.locator('#code').pressSequentially((await tv.status()).pairing.code!.toLowerCase())
    await app.reads(/Share to Kitchen TV|Share to this display/)
    await shot(desktop, '3-ready')
    await app.click('Share this screen')
    await app.reads(/Say yes on Kitchen TV|Type the number Kitchen TV shows/)
    await tv.approve()
    await app.reads(/Your screen is on Kitchen TV/)
    await tv.waitFor('the picture', ({ cast }) => cast.state === 'playing')
    await until('pictures', () => readFrames(tv.frames).length > 20)
    await shot(desktop, '4-mirror')
    const icon = await desktop.find('Contrail: sharing to Kitchen TV')
    await app.click('Pause')
    await app.reads(/Paused on Kitchen TV/)
    await app.click('Resume')
    await app.reads(/Your screen is on Kitchen TV/)
    await desktop.keys('Ctrl', 'Shift', 'F9')
    await tv.waitFor('the home screen', ({ showing }) => showing === 'home')
    await app.reads(/Share to Kitchen TV/)
    await app.close()
    return `the icon in the tray: ${JSON.stringify(icon)}`
  },

  async 'a part of the screen, drawn with the mouse'({ world, relay }) {
    const desktop = Desktop.start(world)
    const tv = await world.receiver('Studio', relay, GUESTS)
    const { app } = await open(world, relay, [(await tv.status()).pairing.url!])
    await app.reads(/Share to Studio/)
    await app.click('Share part of the screen')
    await until('something to draw on', async () => (await desktop.windows('Draw a rectangle')).length > 0)
    await Bun.sleep(1500)
    await desktop.drag([200, 150], [840, 510])
    await Bun.sleep(400)
    await shot(desktop, '5-region')
    await desktop.keys('Enter')
    await app.reads(/Part of your screen is on Studio/)
    await until('pictures', () => readFrames(tv.frames).length > 5)
    const seen = readFrames(tv.frames).at(-1)!
    expect(Math.abs(seen.width - 640) <= 4 && Math.abs(seen.height - 360) <= 4, `the picture is ${seen.width} by ${seen.height}`)
    await app.close()
  },

  async 'this computer as a display, with a screen, a film and a page on it'({ world, relay, media }) {
    const desktop = Desktop.start(world)
    const { app, own } = await open(world, relay)
    await app.click('Use this computer as a display')
    await app.click('Open the home screen')
    await app.reads(/This computer is a display/, 40_000)
    const code = await until('its code', async () => (await app.page.locator('.own-code').textContent())?.replaceAll(/\s/g, ''))
    await Bun.sleep(5000)
    await shot(desktop, '6-home-screen')
    const ana = await Desk.start(world, 'ana', relay)
    ana.say(`code ${code}`)
    await ana.scene('ready')
    ana.say('share screen')
    await ana.scene('number', 'approve')
    await Bun.sleep(1500)
    await shot(desktop, '7-question')
    const { approval } = (await display(own, 'GET', 'status')) as { approval: { id: string } }
    await display(own, 'POST', 'approval', { id: approval.id, allow: true, remember: true })
    await ana.scene('mirror')
    await app.reads(/A test is showing something here/)
    await Bun.sleep(2500)
    await shot(desktop, '8-cast')
    // Without the pages, to tell from the pictures which part it is when something is black.
    await desktop.show('Contrail pages', false)
    await shot(desktop, '8-cast-video-alone')
    await desktop.show('Contrail pages', true)
    ana.say('stop')
    await ana.scene('ready')
    ana.say(`play ${media.origin}/film.mp4`)
    await ana.waitFor('the film', view => view.scene === 'remote' && view.playing?.state === 'playing')
    await Bun.sleep(2500)
    await shot(desktop, '9-film')
    ana.say('stop')
    await Bun.sleep(2500)
    await shot(desktop, '10-home-again')
    await app.click('Stop being a display')
    await app.reads(/Use this computer as a display/)
    expect((await desktop.windows()).filter(({ name, height }) => name === 'Contrail' && height >= 720).length === 0, 'the display is still there')
    await app.close()
  },

  async 'one cast after the other can be seen on this computer'({ world, relay, media }) {
    await paint(media)
    const desktop = Desktop.start(world)
    const { app, own } = await open(world, relay)
    await app.click('Use this computer as a display')
    await app.click('Open the home screen')
    await app.reads(/This computer is a display/, 40_000)
    await display(own, 'PUT', 'policy', { approval: 'open' })
    const code = await until('its code', async () => (await app.page.locator('.own-code').textContent())?.replaceAll(/\s/g, ''))
    const ana = await Desk.start(world, 'ana', relay)
    ana.say(`code ${code}`)
    await ana.scene('ready')
    const casts: [Colour, string][] = [['red', 'mp4'], ['green', 'png'], ['blue', 'mp4'], ['violet', 'png']]
    for (const [colour, kind] of casts) {
      ana.say(`play ${media.origin}/${colour}.${kind}`)
      const picture = join(SHOTS ?? world.folder, `colour-${colour}.png`)
      let seen: Rgb = [0, 0, 0]
      try {
        await until(colour, async () => (await desktop.shot(picture), alike((seen = await middle(picture)), colour)), 15_000)
      } catch (error) {
        throw new Error(`the display is ${seen} and not ${colour} (${parts(colour)})`, { cause: error })
      }
    }
    ana.say('stop')
    await app.click('Stop being a display')
    await app.close()
  },

  async 'the menu of a file, a contrail:// link and a second start all reach the app'({ world, relay, media }) {
    const desktop = Desktop.start(world)
    const [tv, other] = [await world.receiver('Den', relay, GUESTS), await world.receiver('Loft', relay, GUESTS)]
    const film = join(media.folder, 'film.mp4')
    // The installer may have done this before.
    expect(spawnSync([APP, '--unregister']).success, 'it could not leave the menu')
    expect(!(await desktop.verbs(film)).includes(MENU), 'it is in the menu, and should not be')
    expect(spawnSync([APP, '--register']).success, 'it could not take its place in the menu')
    // Without folders on the command line it is the one app of this person.
    const own = profile(world)
    await settings(own, relay)
    const env = { ...own, CONTRAIL_SHARE_PATTERN: '1' }
    const first = world.run('app', [APP, (await tv.status()).pairing.url!], env)
    await until('the window', async () => (await desktop.windows('Contrail')).length > 0, 30_000)
    await Bun.sleep(1500)
    const verbs = await desktop.verbs(film, MENU)
    expect(verbs.includes(MENU), `the menu has ${verbs.join(', ')}`)
    await tv.waitFor('the film', ({ cast }) => cast.state === 'playing' && cast.media?.title === 'film', 20_000)
    await world.run('stop', [APP, '--stop'], env).exited
    await tv.waitFor('the home screen', ({ showing }) => showing === 'home')
    const link = (await other.status()).pairing.url!.replace(/^https?:\/\/[^/]+\//, 'contrail://')
    // Windows starts the program for it, and says nothing of when that has handed it over.
    await world.run('link', ['rundll32', 'url.dll,FileProtocolHandler', link], env).exited
    await Bun.sleep(3000)
    await world.run('share', [APP, '--share', 'screen'], env).exited
    await other.waitFor('a picture', ({ cast }) => cast.state === 'playing' && cast.session?.mode === 'mirror', 20_000)
    await world.run('quit', [APP, '--quit'], env).exited
    expect((await Promise.race([first.exited, Bun.sleep(8000)])) === 0, 'it did not quit')
    expect(spawnSync([APP, '--unregister']).success, 'it could not give up its place')
    expect(!(await desktop.verbs(film)).includes(MENU), 'it is still in the menu')
  },

  async 'the icon in the tray, and starting with the computer'({ world, relay }) {
    const desktop = Desktop.start(world)
    const { app } = await open(world, relay)
    const starts = () => spawnSync(['reg', 'query', String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, '/v', 'Contrail']).stdout.toString()
    await app.click('Settings')
    await app.page.getByText('Open when I sign in').click()
    await until('a line in the registry', () => /contrail\.exe" --hidden/.test(starts()))
    await shot(desktop, '11-settings')
    await app.page.getByText('Open when I sign in').click()
    await until('no line in the registry', () => !starts().includes('contrail.exe'))
    await app.close()
    // Closing the window leaves the icon.
    await desktop.keys('Alt', 'F4')
    await until('the window to be gone', async () => (await desktop.windows('Contrail')).length === 0)
    let icon = await desktop.find('Contrail')
    if (!icon) {
      const more = (await desktop.find('Show Hidden Icons')) ?? (await desktop.find('Show hidden icons'))
      expect(more, 'the taskbar has no place for hidden icons')
      await desktop.press(more.x + more.width / 2, more.y + more.height / 2)
      icon = await until('the icon', () => desktop.find('Contrail'))
    }
    const at: [number, number] = [icon.x + icon.width / 2, icon.y + icon.height / 2]
    await Bun.sleep(500)
    await shot(desktop, '12-tray')
    await desktop.rightClick(...at)
    await Bun.sleep(800)
    await shot(desktop, '13-tray-menu')
    await desktop.keys('Escape')
    await desktop.press(...at)
    await until('the window again', async () => (await desktop.windows('Contrail')).length > 0)
  },
}

await run(tests)
