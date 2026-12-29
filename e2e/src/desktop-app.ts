/**
 * The desktop app itself, on a Linux desktop that nobody sees (Xvfb), against a relay and a display without a screen.
 *
 *   bun run --cwd apps/desktop build
 *   cargo build -p contrail-desktop -p contrail-receiver && cargo build -p contrail-desktop --examples
 *   bun src/desktop-app.ts            everything, or only the tests with some word in their name
 *   SHOTS=<folder> bun src/desktop-app.ts     keeps a picture of the window at every step
 */
import { $, spawn } from 'bun'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Desk } from './desk.ts'
import { measure, readFrames } from './frames.ts'
import { Screen, WebView } from './screen.ts'
import { expect, GUESTS, LATENCY_LIMIT, run, type Tests } from './tests.ts'
import { lines, NotRun, type Relay, TARGET, until, type World } from './world.ts'

const APP = process.env['CONTRAIL_DESKTOP'] ?? join(TARGET, 'debug/contrail')
const PANEL = join(TARGET, 'debug/examples/tray')
const SHOTS = process.env['SHOTS']
/** What the app is called on the bus while it runs. */
const SINGLE = 'sh.contrail.Desktop.SingleInstance'

/** The settings of an app that has never been started, but knows our relay. */
async function settings(world: World, relay: Relay, more: Record<string, unknown> = {}): Promise<string[]> {
  const folder = join(world.folder, 'settings')
  mkdirSync(folder, { recursive: true })
  await Bun.write(join(folder, 'desktop.json'), JSON.stringify({ name: 'Sam’s laptop', relay: relay.host, ...more }))
  return ['--settings', folder, '--state', join(world.folder, 'state')]
}

async function shot(view: WebView, name: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  await Bun.sleep(350)
  await view.shot(join(SHOTS, `${name}.png`))
}

/** The local API of the display that the app has started. */
async function display(screen: Screen, method: string, path: string, body?: unknown): Promise<unknown> {
  const key = (await Bun.file(join(screen.env['HOME']!, '.local/state/contrail/api-key')).text()).trim()
  const answer = await fetch(`http://127.0.0.1:27272/v1/${path}`, { method, headers: { authorization: `Bearer ${key}` }, ...(body !== undefined && { body: JSON.stringify(body) }) })
  if (!answer.ok) throw new Error(`${path}: ${await answer.text()}`)
  return answer.json()
}

interface Icon {
  title: string
  icon: string
  menu: string[]
}

/** A panel with a tray, of which there is none here. */
function panel(world: World, screen: Screen): { said: Icon[]; press(entry: string): void; open(): void } {
  if (!existsSync(PANEL)) throw new NotRun(`there is no ${PANEL}`)
  const process_ = spawn([PANEL], { env: screen.env, stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' })
  world.keep('panel', process_)
  const said: Icon[] = []
  void (async () => {
    for await (const line of lines(process_.stdout)) {
      const word = JSON.parse(line) as Icon & { error?: string }
      if (word.error) console.log(`      the panel says: ${word.error}`)
      if (word.menu) said.push(word)
    }
  })()
  const tell = (line: string) => {
    process_.stdin.write(`${line}\n`)
    process_.stdin.flush()
  }
  return { said, press: entry => tell(`press ${entry}`), open: () => tell('activate') }
}

const tests: Tests = {
  async 'the whole screen, started from the command line'({ world, relay }) {
    const tv = await world.receiver('Kitchen TV', relay, GUESTS)
    const screen = await Screen.start(world)
    const { browser } = await screen.pattern(true)
    screen.run('app', [APP, ...(await settings(world, relay)), '--hidden', (await tv.status()).pairing.url!, '--share', 'screen'], { RUST_LOG: 'info,contrail_sender=debug' })
    await tv.waitFor('the picture', ({ cast }) => cast.state === 'playing', 30_000)
    await Bun.sleep(8000)
    if (SHOTS) await screen.shot(join(SHOTS, '0-pattern.png'))
    const seen = measure(readFrames(tv.frames))
    await browser.close()
    expect(seen.frames > 100, `only ${seen.frames} pictures came out of the decoder`)
    expect(seen.unreadable <= seen.frames * 0.05, `${seen.unreadable} of ${seen.frames} pictures were damaged`)
    expect(seen.width === 1280 && seen.height === 720, `the picture is ${seen.width} by ${seen.height}`)
    expect(seen.median < LATENCY_LIMIT, `the picture is ${seen.median} ms late`)
    return `${seen.width}x${seen.height} at ${seen.fps} fps, ${seen.median} ms from drawn in a browser to decoded (95%: ${seen.p95} ms)`
  },

  async 'by hand: a code, a yes, a screen, a pause, a stop'({ world, relay }) {
    const tv = await world.receiver('Kitchen TV', relay)
    const screen = await Screen.start(world, { size: '1600x1000' })
    const view = await WebView.open(screen, APP, await settings(world, relay))
    await view.reads(/Enter the code on your display|Displays on this network/)
    expect(!(await view.run('return matchMedia("(prefers-color-scheme: dark)").matches')), 'the window is dark, and the desktop is not')
    await shot(view, '1-code')
    // Sent as soon as it is whole, as somebody types it.
    await view.type('#code', (await tv.status()).pairing.code!.toLowerCase())
    await view.reads(/Share to Kitchen TV|Share to this display/)
    await shot(view, '2-ready')
    expect((await tv.status()).approval === null, 'the display asked before anyone pressed Share')
    await view.click('Share this screen')
    await view.reads(/Say yes on Kitchen TV|Type the number Kitchen TV shows/)
    await shot(view, '3-approve')
    await tv.approve()
    await view.reads(/Your screen is on Kitchen TV/)
    await shot(view, '4-mirror')
    await tv.waitFor('the picture', ({ cast }) => cast.state === 'playing')
    await until('pictures', () => readFrames(tv.frames).length > 20)
    await view.click('Pause')
    await view.reads(/Paused on Kitchen TV/)
    await view.click('Resume')
    await view.reads(/Your screen is on Kitchen TV/)
    // The keys work whichever window has the keyboard.
    await screen.keys('ctrl+alt+s')
    await tv.waitFor('the home screen', ({ showing }) => showing === 'home')
    await view.reads(/Share to Kitchen TV/)
    await view.click('Back')
    await view.reads(/Your displays/)
    await shot(view, '5-displays')
    await view.close()
  },

  async 'one window, and only that'({ world, relay }) {
    const tv = await world.receiver('Office', relay, GUESTS)
    const screen = await Screen.start(world, { size: '1900x1000' })
    const { browser } = await screen.pattern(false)
    const view = await WebView.open(screen, APP, [...(await settings(world, relay)), (await tv.status()).pairing.url!])
    await view.reads(/Share to Office/)
    await view.click('Share a window')
    await view.reads(/Which window/)
    await shot(view, '6-windows')
    await view.click('Contrail test pattern')
    try {
      await view.reads(/Your window is on Office/)
    } catch (error) {
      throw browser.isConnected() ? error : new Error('the browser with the window ended by itself', { cause: error })
    }
    await Bun.sleep(4000)
    await shot(view, '7-window')
    const frames = readFrames(tv.frames)
    const seen = frames.at(-1)!
    expect(seen.width >= 1200 && seen.width <= 1300, `the picture is ${seen.width} by ${seen.height}`)
    // Whoever closes the window has stopped sharing it.
    await browser.close()
    await tv.waitFor('the home screen', ({ showing }) => showing === 'home', 20_000)
    await view.reads(/Share to Office|closed/)
    await view.close()
  },

  async 'a part of the screen, drawn with the mouse'({ world, relay }) {
    const tv = await world.receiver('Studio', relay, GUESTS)
    const screen = await Screen.start(world, { size: '1600x900' })
    const view = await WebView.open(screen, APP, [...(await settings(world, relay)), (await tv.status()).pairing.url!])
    await view.reads(/Share to Studio/)
    await view.click('Share part of the screen')
    await until('something to draw on', async () => (await screen.windows('Draw a rectangle')).length > 0)
    await Bun.sleep(1500)
    if (SHOTS) await screen.shot(join(SHOTS, '8-region.png'))
    await screen.mouse([200, 150], [1000, 600])
    await Bun.sleep(400)
    if (SHOTS) await screen.shot(join(SHOTS, '9-region-drawn.png'))
    await screen.keys('Return')
    await view.reads(/Part of your screen is on Studio/)
    await until('pictures', () => readFrames(tv.frames).length > 5)
    const seen = readFrames(tv.frames).at(-1)!
    expect(Math.abs(seen.width - 800) <= 4 && Math.abs(seen.height - 450) <= 4, `the picture is ${seen.width} by ${seen.height}`)
    await shot(view, '10-part')
    await view.close()
  },

  async 'this computer as a display, and another one sharing to it'({ world, relay }) {
    const screen = await Screen.start(world, { size: '1920x1080' })
    const view = await WebView.open(screen, APP, await settings(world, relay))
    await view.click('Use this computer as a display')
    await view.reads(/Use this computer as a display/)
    await shot(view, '11-display')
    await view.click('Open the home screen')
    await view.reads(/This computer is a display/, 40_000)
    const code = await until('its code', () => view.run<string>('return document.querySelector(".own-code")?.checkVisibility() ? document.querySelector(".own-code").textContent.replace(" ", "") : ""'))
    await Bun.sleep(4000)
    await shot(view, '12-display-on')
    if (SHOTS) await screen.shot(join(SHOTS, '13-home-screen.png'))
    const ana = await Desk.start(world, 'ana', relay)
    ana.say(`code ${code}`)
    await ana.scene('ready')
    ana.say('share screen')
    // Nobody has pressed a key on this display yet, so it shows a number.
    await ana.scene('number', 'approve')
    if (SHOTS) {
      await Bun.sleep(1000)
      await screen.shot(join(SHOTS, '14-question.png'))
    }
    const { approval } = (await display(screen, 'GET', 'status')) as { approval: { id: string } }
    await display(screen, 'POST', 'approval', { id: approval.id, allow: true, remember: false })
    await ana.scene('mirror')
    await view.reads(/A test is showing something here/)
    if (SHOTS) {
      await Bun.sleep(1500)
      await screen.shot(join(SHOTS, '15-cast.png'))
    }
    await view.click('Stop being a display')
    await view.reads(/Use this computer as a display/)
    await ana.waitFor('the end of the cast', ({ scene }) => scene !== 'mirror', 30_000)
    await view.close()
  },

  async 'the display that the app starts keeps settings of its own'({ world, relay }) {
    const screen = await Screen.start(world)
    const config = join(screen.env['HOME']!, '.config/contrail')
    mkdirSync(config, { recursive: true })
    const file = join(config, 'receiver.toml')
    const status = () => display(screen, 'GET', 'status') as Promise<{ relay: { host: string | null; online: boolean } }>
    const start = async (words: string[]) => {
      const app = screen.run('app', [APP, ...words, '--hidden', '--display'])
      const { relay } = await until('the display', status, 40_000)
      app.kill()
      await app.exited
      await until('the display to be gone', async () => !(await status().catch(() => null)))
      return relay.host
    }
    const words = await settings(world, relay)
    // Nobody has said anything about this display, so it goes where the app goes, and is not held to that.
    expect((await start(words)) === relay.host, 'it does not use the site of the app')
    expect(!/^relay/m.test(await Bun.file(file).text()), 'the site of the app was written into the settings of the display')
    const own = 'name = "Desk"\nrelay = ""\n'
    await Bun.write(file, own)
    expect((await start(words)) === null, 'it signs in at a site although it is to have none')
    expect((await Bun.file(file).text()) === own, `its settings are now ${await Bun.file(file).text()}`)
  },

  async 'a display that breaks comes back by itself, unless it breaks at once'({ world, relay }) {
    const screen = await Screen.start(world)
    const status = () => display(screen, 'GET', 'status').catch(() => null)
    const app = screen.run('app', [APP, ...(await settings(world, relay)), '--hidden', '--display'])
    const pid = async () => (await $`pgrep -P ${app.pid} -f contrail-receiver`.nothrow().text()).trim()
    await until('the display', status, 40_000)
    const first = await pid()
    await Bun.sleep(10_000)
    await $`kill -ABRT ${first}`
    await until('another one', async () => (await pid()) !== '' && (await pid()) !== first && (await status()), 40_000)
    await $`kill -ABRT ${await pid()}`
    await Bun.sleep(5000)
    expect((await pid()) === '', 'a display that breaks right after its start is started again and again')
    app.kill()
    await app.exited
  },

  async 'a home screen that will not open says so, on a dark desktop'({ world, relay }) {
    const screen = await Screen.start(world, { dark: true })
    const config = join(screen.env['HOME']!, '.config/contrail')
    mkdirSync(config, { recursive: true })
    await Bun.write(join(config, 'receiver.toml'), 'this is no settings file')
    const view = await WebView.open(screen, APP, [...(await settings(world, relay)), '--hidden', '--display'])
    await view.reads(/The home screen did not open/, 30_000)
    await until('the window', async () => (await screen.windows('Contrail')).length > 0)
    await until('the window to be dark too', () => view.run<boolean>('return matchMedia("(prefers-color-scheme: dark)").matches'), 5000)
    await shot(view, '17-did-not-open')
    await view.close()
  },

  async 'from the tray alone'({ world, relay }) {
    const tv = await world.receiver('Kitchen TV', relay, GUESTS)
    const screen = await Screen.start(world, { dark: true })
    const tray = panel(world, screen)
    const app = screen.run('app', [APP, ...(await settings(world, relay)), '--hidden', (await tv.status()).pairing.url!, '--share', 'screen'])
    await tv.waitFor('the picture', ({ cast }) => cast.state === 'playing', 30_000)
    await until('the icon to say so', () => tray.said.at(-1)?.title === 'Contrail: sharing to Kitchen TV', 10_000)
    tray.press('Stop sharing to Kitchen TV')
    await tv.waitFor('the home screen', ({ showing }) => showing === 'home')
    await until('the display in the menu', () => tray.said.at(-1)?.menu.includes('Kitchen TV'))
    tray.press('Kitchen TV')
    await tv.waitFor('the picture again', ({ cast }) => cast.state === 'playing', 20_000)
    expect((await screen.windows('Contrail')).length === 0, 'the window came up, and nobody has asked for it')
    tray.open()
    await until('the window', async () => (await screen.windows('Contrail')).length > 0, 10_000)
    if (SHOTS) {
      await Bun.sleep(1500)
      await screen.shot(join(SHOTS, '16-dark.png'))
    }
    tray.press('Quit')
    expect((await Promise.race([app.exited, Bun.sleep(8000)])) === 0, 'it did not quit')
    await tv.waitFor('the home screen', ({ showing }) => showing === 'home', 20_000)
    return `the menu: ${tray.said.at(-1)!.menu.join(', ')}`
  },

  async 'on Wayland the desktop hands out the keys, and hears of other ones'({ world, relay }) {
    const portal = join(TARGET, 'debug/examples/portal')
    if (!existsSync(portal)) throw new NotRun(`there is no ${portal}`)
    const tv = await world.receiver('Kitchen TV', relay, GUESTS)
    const screen = await Screen.start(world)
    const said: { keys?: string; closed?: boolean }[] = []
    const desktop = spawn([portal, '0', '0'], { env: screen.env, stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' })
    world.keep('portal', desktop)
    void (async () => {
      for await (const line of lines(desktop.stdout)) said.push(JSON.parse(line) as (typeof said)[number])
    })()
    const press = () => {
      desktop.stdin.write('keys\n')
      desktop.stdin.flush()
    }
    // There is no compositor, but this name is what programs go by. The window is one of X11.
    const view = await WebView.open(screen, APP, [...(await settings(world, relay)), (await tv.status()).pairing.url!], { WAYLAND_DISPLAY: 'wayland-nowhere', CONTRAIL_SHARE_PATTERN: '1' })
    const share = async () => {
      await view.reads(/Share to Kitchen TV/)
      await view.click('Share this screen')
      await view.reads(/Your screen is on Kitchen TV/)
    }
    await share()
    await until('the first keys', () => said.at(-1)?.keys === 'CTRL+ALT+s')
    press()
    await tv.waitFor('the home screen', ({ showing }) => showing === 'home')
    // Other keys: the desktop is asked again, and the old ones are given back.
    const change = (hotkey: string) => view.run(`window.__TAURI_INTERNALS__.invoke('change_settings', { change: { hotkey: arguments[0] } })`, hotkey)
    await change('Ctrl+Shift+F9')
    await until('the old keys to be given back', () => said.some(({ closed }) => closed))
    await until('the new keys', () => said.at(-1)?.keys === 'CTRL+SHIFT+F9')
    await share()
    press()
    await tv.waitFor('the home screen', ({ showing }) => showing === 'home')
    await change('')
    await until('the last keys to be given back', () => said.filter(({ closed }) => closed).length === 2)
    await share()
    press()
    await Bun.sleep(1500)
    expect((await tv.status()).cast.state === 'playing', 'keys that were taken away still stop it')
    await view.close()
    return `the desktop heard ${said.flatMap(({ keys }) => keys ?? []).join(', then ')}`
  },

  async 'without an icon in a tray it goes when it has nothing left to do'({ world, relay }) {
    const tv = await world.receiver('Kitchen TV', relay, GUESTS)
    const screen = await Screen.start(world)
    const app = screen.run('app', [APP, ...(await settings(world, relay)), (await tv.status()).pairing.url!, '--share', 'screen'])
    await tv.waitFor('the picture', ({ cast }) => cast.state === 'playing', 30_000)
    await until('the window', async () => (await screen.windows('Contrail')).length > 0, 10_000)
    await until('the window to be gone', async () => {
      await screen.keys('alt+F4')
      await Bun.sleep(300)
      return (await screen.windows('Contrail')).length === 0
    })
    // It stays for as long as something is on a display.
    await Bun.sleep(12_000)
    expect(app.exitCode === null && (await tv.status()).cast.state === 'playing', 'it went, and took the picture along')
    await screen.keys('ctrl+alt+s')
    await tv.waitFor('the home screen', ({ showing }) => showing === 'home')
    expect((await Promise.race([app.exited, Bun.sleep(20_000)])) === 0, 'it is still there, and nobody can find it')
    // With nothing running there is nothing to stop.
    for (const word of ['--stop', '--quit']) {
      const end = screen.run('end', [APP, word])
      expect((await Promise.race([end.exited, Bun.sleep(8000)])) === 0, `${word} stays`)
    }
  },

  async 'two starts at the same time are one'({ world, relay, media }) {
    const tv = await world.receiver('Den', relay, GUESTS)
    const screen = await Screen.start(world)
    const config = join(screen.env['HOME']!, '.config/contrail')
    mkdirSync(config, { recursive: true })
    await Bun.write(join(config, 'desktop.json'), JSON.stringify({ name: 'Sam’s laptop', relay: relay.host }))
    const first = screen.run('app', [APP, (await tv.status()).pairing.url!])
    // As soon as it can be spoken to, and long before it is ready.
    await until('its name on the bus', async () => (await $`dbus-send --session --print-reply --dest=org.freedesktop.DBus / org.freedesktop.DBus.NameHasOwner string:${SINGLE}`.env(screen.env).quiet().nothrow()).stdout.toString().includes('true'), 20_000)
    const second = screen.run('second', [APP, `${media.folder}/film.mp4`])
    expect((await second.exited) === 0, `the second one failed: ${world.log('second')}`)
    await tv.waitFor('the film', ({ cast }) => cast.state === 'playing' && cast.media?.title === 'film', 30_000)
    await screen.run('quit', [APP, '--quit']).exited
    expect((await Promise.race([first.exited, Bun.sleep(8000)])) === 0, 'it did not quit')
  },

  async 'a second start hands its file to the first'({ world, relay, media }) {
    const tv = await world.receiver('Den', relay, GUESTS)
    const screen = await Screen.start(world)
    // Without folders of its own it is the one app of this person.
    const config = join(screen.env['HOME']!, '.config/contrail')
    mkdirSync(config, { recursive: true })
    await Bun.write(join(config, 'desktop.json'), JSON.stringify({ name: 'Sam’s laptop', relay: relay.host }))
    const first = screen.run('app', [APP, (await tv.status()).pairing.url!])
    await until('the window', async () => (await screen.windows('Contrail')).length > 0, 30_000)
    await Bun.sleep(1500)
    const second = screen.run('second', [APP, `${media.folder}/film.mp4`])
    expect((await second.exited) === 0, 'the second one failed')
    await tv.waitFor('the film', ({ cast }) => cast.state === 'playing' && cast.media?.title === 'film', 20_000)
    await screen.run('stop', [APP, '--stop']).exited
    await tv.waitFor('the home screen', ({ showing }) => showing === 'home')
    await screen.run('quit', [APP, '--quit']).exited
    expect((await Promise.race([first.exited, Bun.sleep(8000)])) === 0, 'it did not quit')
  },
}

if (!existsSync(APP)) throw new Error(`There is no app at ${APP}. Build it first`)
await run(tests)
