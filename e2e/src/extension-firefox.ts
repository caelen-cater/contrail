/**
 * The browser extension in a real Firefox, on a desktop that nobody sees, against a relay and a receiver. Everything a
 * person would press is pressed with the mouse and the keyboard of that desktop.
 *
 *   node apps/extension/scripts/build.mjs && FIREFOX=/path/to/firefox bun e2e/src/extension-firefox.ts [filter]
 */
import { $ } from 'bun'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { measure, readFrames } from './frames.ts'
import { Firefox } from './marionette.ts'
import { serveMedia, type MediaServer } from './media.ts'
import { untilPattern } from './pattern.ts'
import { Screen } from './screen.ts'
import { type Receiver, type Relay, ROOT, until, World } from './world.ts'

const BUILT = join(ROOT, 'apps/extension/dist/firefox')
if (!existsSync(join(BUILT, 'manifest.json'))) throw new Error('Run node apps/extension/scripts/build.mjs first')
const PATTERN = `file://${ROOT}e2e/pages/pattern.html`
const LATENCY_LIMIT = Number(process.env['LATENCY_LIMIT'] ?? 400)
const BUTTON = 'extension_contrail_sh'

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

interface Point { x: number; y: number }
type Place = 'popup' | 'window'

/** Finds what a person would read on a button, a field or a choice, and says where it is on the screen. */
const FIND = `
  const shown = node => node.getClientRects().length > 0
  const nameOf = node => (node.getAttribute('aria-label') || node.labels?.[0]?.textContent || node.textContent || '').trim()
  const node = [...content.document.querySelectorAll('button, input, a')].find(node => shown(node) && nameOf(node).startsWith(name))
  if (!node) return null
  const { left, top, width, height } = node.getBoundingClientRect()
  return { x: Math.round(content.mozInnerScreenX + left + width / 2), y: Math.round(content.mozInnerScreenY + top + height / 2) }
`

/** Somebody with the extension in their Firefox. */
class User {
  readonly firefox: Firefox
  readonly #screen: Screen

  private constructor(firefox: Firefox, screen: Screen) {
    this.firefox = firefox
    this.#screen = screen
  }

  static async arrive(world: World, screen: Screen, relay: Relay): Promise<User> {
    const firefox = await Firefox.start(world, screen)
    await firefox.install(BUILT)
    await firefox.run('browser', `
      const { CustomizableUI } = ChromeUtils.importESModule('moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs')
      CustomizableUI.addWidgetToArea(args[0] + '-browser-action', CustomizableUI.AREA_NAVBAR)`, BUTTON)
    const user = new User(firefox, screen)
    await user.#useSite(relay.host)
    return user
  }

  /** The way a person does it, in the settings. */
  async #useSite(host: string): Promise<void> {
    await this.open()
    await this.click('popup', 'Settings')
    await this.reads('popup', 'Settings')
    await this.click('popup', 'Site next to the code')
    await this.#screen.keys('ctrl+a')
    await this.#type(host.startsWith('localhost') ? `http://${host}` : host)
    await this.#screen.keys('Return')
    await until('the site to be kept', () => this.inside<string>('popup', `return content.document.getElementById('site').value`).then(value => value.endsWith(host)))
    await this.click('popup', 'Back')
    await this.close()
  }

  async #type(text: string): Promise<void> {
    await $`xdotool type --delay 40 ${text}`.env(this.#screen.env).quiet()
  }

  async press({ x, y }: Point, button = 1): Promise<void> {
    await $`xdotool mousemove --sync ${x} ${y} click ${button}`.env(this.#screen.env).quiet()
  }

  /** Runs the body of a function in the popup, or in the window for sharing. `content` is its window there. */
  inside<T>(where: Place, body: string, name = ''): Promise<T> {
    return this.firefox.run('browser', `
      const [where, body, name] = args
      const windows = [...Services.wm.getEnumerator('navigator:browser')]
      const browser = where === 'popup'
        ? windows.map(({ document }) => document.querySelector('.webextension-popup-browser')).find(Boolean)
        : windows.map(({ gBrowser }) => gBrowser.selectedBrowser).find(({ currentURI }) => currentURI.spec.endsWith('/share.html'))
      if (!browser) throw new Error('there is no ' + where)
      const channel = JSON.stringify('contrail:' + Math.random())
      const answer = new Promise(resolve => browser.messageManager.addMessageListener(JSON.parse(channel), function hear({ data }) {
        browser.messageManager.removeMessageListener(JSON.parse(channel), hear)
        resolve(data)
      }))
      const code = '(async name => {' + body + '})(' + JSON.stringify(name) + ').then(value => sendAsyncMessage(' + channel + ', { value: value ?? null }), error => sendAsyncMessage(' + channel + ', { error: String(error) }))'
      browser.messageManager.loadFrameScript('data:application/javascript;charset=utf-8,' + encodeURIComponent(code), false)
      // Firefox puts a popup into another place while it opens it, and what was asked there is lost.
      const { value, error } = await Promise.race([answer, new Promise(resolve => setTimeout(resolve, 2000, { error: 'there was no answer' }))])
      if (error) throw new Error(error)
      return value`, where, body, name)
  }

  async click(where: Place, name: string): Promise<void> {
    // A popup grows and moves while it opens.
    let last: Point | null = null
    await this.press(await until(`"${name}" to keep still`, async () => {
      const [before, now] = [last, (last = await this.inside<Point | null>(where, FIND, name))]
      if (now && before?.x === now.x && before.y === now.y) return now
      await Bun.sleep(150)
      return null
    }))
  }

  async reads(where: Place, title: string): Promise<void> {
    let last: string | undefined
    const read = () => this.inside<string>(where, `return content.document.querySelector('h1').textContent.replace(/\\u00a0/g, ' ')`)
    await until(`"${title}"`, async () => (last = await read()) === title).catch(error => {
      throw new Error(`${(error as Error).message}. It says "${last}"`)
    })
  }

  /** What the icon in the toolbar says, and whether it is the one for while something is on a display. */
  icon(): Promise<{ title: string; isOn: boolean }> {
    return this.firefox.run('browser', `
      const item = document.getElementById(args[0] + '-browser-action')
      const button = document.getElementById(args[0] + '-BAP')
      return { title: button.getAttribute('label') || button.tooltipText, isOn: /icons\\/on-/.test(item.getAttribute('style') + button.getAttribute('style')) }`, BUTTON)
  }

  /** Presses the icon in the toolbar. */
  async open(): Promise<void> {
    await this.press(await until('the icon', () => this.firefox.run<Point | null>('browser', `
      const box = document.getElementById(args[0] + '-BAP')?.getBoundingClientRect()
      return box?.width ? { x: Math.round(mozInnerScreenX + box.x + box.width / 2), y: Math.round(mozInnerScreenY + box.y + box.height / 2) } : null`, BUTTON)))
    await this.popup()
  }

  async popup(): Promise<void> {
    await until('the popup', () => this.inside('popup', `return Boolean(content.document.querySelector('h1')?.textContent)`))
  }

  async close(): Promise<void> {
    await this.#screen.keys('Escape')
    await until('the popup to go', () => this.inside('popup', 'return true').then(() => false, () => true))
  }

  async type(receiver: Receiver): Promise<void> {
    const code = await until('a code', async () => (await receiver.status()).pairing.code)
    await until('the box for the code', () => this.inside('popup', `return content.document.activeElement?.id === 'code'`))
    await until('the popup to have the keyboard', () => this.firefox.run('browser', `return Services.focus.focusedElement?.matches('.webextension-popup-browser') ?? false`))
    const wanted = code.replace(/\W/g, '')
    for (let tries = 1; tries <= 3; tries++) {
      await this.#type(wanted.toLowerCase())
      await Bun.sleep(400)
      // On a slow machine the first letters can come before the popup listens to them. A whole code has already been sent.
      const typed = await this.inside<string | null>('popup', `return content.document.getElementById('code')?.value ?? null`).catch(() => null)
      if (typed === null || typed.replace(/\W/g, '') === wanted) return
      await this.#screen.keys('ctrl+a')
    }
  }
}

interface Stage {
  world: World
  relay: Relay
  media: MediaServer
  screen: Screen
}

/** From the icon to a whole screen on a display. `isKnown`: the display knows this browser. */
async function sendScreen(user: User, receiver: Receiver, world: World, screen: Screen, isKnown = false): Promise<void> {
  const { name } = await receiver.status()
  await user.open()
  if (isKnown) {
    await user.click('popup', name)
  } else {
    await user.reads('popup', 'Enter the code on your display')
    await user.type(receiver)
    await until('the window', () => user.inside('window', `return Boolean(content.document.querySelector('h1'))`))
    await receiver.approve()
  }
  await user.reads('window', `Now choose what goes on ${name}`)
  await screen.shot(join(world.folder, 'window.png'))
  await user.click('window', 'Choose a window or screen')
  // Firefox's own question, with a list of what there is.
  const answer = (what: 'list' | 'screen' | 'allow') => user.firefox.run<Point | null>('browser', `
    const window = [...Services.wm.getEnumerator('navigator:browser')].find(({ PopupNotifications }) => PopupNotifications?.panel?.state === 'open')
    if (!window) return null
    const { document, mozInnerScreenX, mozInnerScreenY } = window
    const list = document.getElementById('webRTC-selectWindow-menulist')
    if (args[0] === 'screen') {
      const item = [...list.menupopup.children].find(item => item.mediaSource === 'screen')
      list.selectedItem = item
      item.doCommand()
    }
    const node = args[0] === 'allow' ? document.getElementById('webRTC-shareDevices-notification').button : list
    if (!node || (args[0] === 'allow' && node.disabled)) return null
    const { x, y, width, height } = node.getBoundingClientRect()
    return { x: Math.round(mozInnerScreenX + x + width / 2), y: Math.round(mozInnerScreenY + y + height / 2) }`, what)
  await until('the question', () => answer('list'))
  await answer('screen')
  await Bun.sleep(1500)
  await screen.shot(join(world.folder, 'question.png'))
  await user.press(await until('"Allow"', () => answer('allow')))
}

/** Our line in the menu of the right mouse button, on a link to a film. */
async function pointAtLink(user: User, media: MediaServer, world: World, screen: Screen): Promise<void> {
  await user.firefox.goto(`${media.origin}/links.html`)
  await Bun.sleep(1000)
  await user.press(await user.firefox.run<Point>('browser', `
    const { x, y } = gBrowser.selectedBrowser.getBoundingClientRect()
    return { x: Math.round(mozInnerScreenX + x + 30), y: Math.round(mozInnerScreenY + y + 26) }`), 3)
  await screen.shot(join(world.folder, 'menu.png'))
  await user.press(await until('our line in the menu', () => user.firefox.run<Point | null>('browser', `
    const item = [...document.querySelectorAll('#contentAreaContextMenu menuitem')].find(({ label }) => label === 'Send link to Contrail')
    const { width, height } = item?.getBoundingClientRect() ?? {}
    return width ? { x: Math.round(item.screenX + width / 2), y: Math.round(item.screenY + height / 2) } : null`)))
  await user.popup()
}

const tests: Record<string, (stage: Stage) => Promise<string | void>> = {
  async 'the whole screen, from a window that stays'({ world, relay, screen }) {
    const receiver = await world.receiver('Kitchen TV', relay)
    const user = await User.arrive(world, screen, relay)
    await user.firefox.goto(PATTERN)
    await sendScreen(user, receiver, world, screen)
    await receiver.waitFor('the screen', ({ cast }) => cast.session?.mode === 'mirror' && cast.state === 'playing')
    await user.reads('window', 'Your screen is on Kitchen TV')
    await screen.shot(join(world.folder, 'sending.png'))

    // The pattern has to fill the screen, or its marks are not where they are looked for.
    const fill = (whole: boolean) => user.firefox.run('browser', `
      const [main, other] = [true, false].map(bars => [...Services.wm.getEnumerator('navigator:browser')].find(({ toolbar }) => toolbar.visible === bars))
      if (args[0]) other.minimize()
      main.focus()
      main.fullScreen = args[0]`, whole)
    await fill(true)
    await untilPattern(receiver.frames)
    const before = readFrames(receiver.frames).length
    await Bun.sleep(5000)
    const seen = measure(readFrames(receiver.frames).slice(before))
    await screen.shot(join(world.folder, 'whole.png'))
    // Firefox encodes in software, and slowly where others are at work.
    expect(seen.frames > 10, `only ${seen.frames} pictures came out of the decoder in 5 seconds`)
    expect(seen.unreadable <= seen.frames * 0.05, `${seen.unreadable} of ${seen.frames} pictures were not the pattern`)
    expect(seen.median < LATENCY_LIMIT, `the picture is ${seen.median} ms late`)
    await fill(false)
    await Bun.sleep(1000)

    // The icon opens the remote control for it too.
    await user.open()
    await user.reads('popup', 'Your screen is on Kitchen TV')
    await user.click('popup', 'Pause')
    await user.reads('popup', 'Paused on Kitchen TV')
    await user.click('popup', 'Stop')
    await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
    await user.close()

    // The next one is a press on the display, and the window of the last one makes way.
    await user.open()
    await user.click('popup', 'Kitchen TV')
    await user.reads('window', 'Now choose what goes on Kitchen TV')
    const windows = await user.firefox.run<number>('browser', `return [...Services.wm.getEnumerator('navigator:browser')].length`)
    expect(windows === 2, `there are ${windows} windows`)
    await user.click('window', 'Cancel')
    await user.reads('window', 'Send your screen to')
    return `${seen.width}x${seen.height} at ${seen.fps} fps, ${seen.median} ms from drawn to decoded`
  },

  async 'closing the window for sharing ends the cast, and the icon says so'({ world, relay, media, screen }) {
    const receiver = await world.receiver('Hall', relay)
    const user = await User.arrive(world, screen, relay)
    await sendScreen(user, receiver, world, screen)
    await receiver.waitFor('the screen', ({ cast }) => cast.state === 'playing')
    await until('the icon to say so', async () => (await user.icon()).title === 'Contrail: on Hall')
    // Firefox asks whether that is meant. This is the answer to it.
    const shut = () => user.firefox.run('browser', `
      const { gBrowser } = [...Services.wm.getEnumerator('navigator:browser')].find(({ toolbar }) => !toolbar.visible)
      gBrowser.removeTab(gBrowser.selectedTab, { skipPermitUnload: true })`)
    await shut()
    await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
    await until('the icon to go back', async () => (await user.icon()).title === 'Send to Contrail')

    // A link that takes the place of the screen does not end with the window.
    await sendScreen(user, receiver, world, screen, true)
    await receiver.waitFor('the screen again', ({ cast }) => cast.state === 'playing')
    await user.firefox.run('browser', `[...Services.wm.getEnumerator('navigator:browser')].find(({ toolbar }) => toolbar.visible).focus()`)
    await pointAtLink(user, media, world, screen)
    await user.click('popup', 'Send this link instead')
    await receiver.waitFor('the film', ({ cast }) => cast.state === 'playing' && cast.media?.title === 'film')
    await user.close()
    await shut()
    await until('the icon to be on again', async () => (await user.icon()).title === 'Contrail: on Hall')
    expect((await receiver.status()).cast.state === 'playing', 'the film ended with the window')
    await receiver.end()
    await until('the icon to go back again', async () => (await user.icon()).title === 'Send to Contrail')
  },

  async 'a no to the browser, which it takes for its answer from then on'({ world, relay, screen }) {
    const receiver = await world.receiver('Attic', relay)
    const user = await User.arrive(world, screen, relay)
    await user.firefox.goto(PATTERN)
    await user.open()
    await user.type(receiver)
    await until('the window', () => user.inside('window', `return Boolean(content.document.querySelector('h1'))`))
    await receiver.approve()
    await user.reads('window', 'Now choose what goes on Attic')
    await user.click('window', 'Choose a window or screen')
    await until('the question', () => user.firefox.run('browser', `return [...Services.wm.getEnumerator('navigator:browser')].some(({ PopupNotifications }) => PopupNotifications?.panel?.state === 'open')`))
    await Bun.sleep(1000)
    await screen.keys('Escape')
    await user.reads('window', 'Send your screen to')
    await user.click('window', 'Attic')
    await user.reads('window', 'Now choose what goes on Attic')
    await user.click('window', 'Choose a window or screen')
    await user.reads('window', 'Your browser remembers that you said no')
  },

  async 'the video on a page, which goes on without the popup'({ world, relay, media, screen }) {
    const receiver = await world.receiver('Den', relay)
    const user = await User.arrive(world, screen, relay)
    await user.firefox.goto(`${media.origin}/page.html`)
    const player = <T>(body: string) => user.firefox.run<T>('page', `const video = document.querySelector('video'); ${body}`)
    const isOn = async (name: string) => {
      const { title, isOn } = await user.icon()
      return title === `Contrail: on ${name}` && isOn
    }
    await player('video.currentTime = 3; await video.play()')
    expect((await user.icon()).title === 'Send to Contrail', `the icon says ${JSON.stringify(await user.icon())}`)
    await user.open()
    await user.click('popup', 'Video')
    await user.type(receiver)
    await receiver.approve()
    const { cast } = await receiver.waitFor('the film', status => status.cast.state === 'playing' && status.cast.media?.title === 'A film on a page')
    expect(cast.media!.position >= 3000 && cast.session!.mode === 'url', `it starts at ${cast.media!.position}`)
    await until('the page to stop its player', () => player<boolean>('return video.paused'))
    await until('pictures', () => readFrames(receiver.frames).length > 60)
    const { width, height, pixels } = readFrames(receiver.frames).at(-1)!
    expect(width === 640 && height === 360 && new Set(pixels).size > 40, `the display decodes ${width}x${height} with ${new Set(pixels).size} greys`)
    await user.reads('popup', 'Playing on Den')
    await screen.shot(join(world.folder, 'film.png'))
    await user.close()

    // Firefox ends what is behind an extension after 30 seconds without a sign of life.
    await Bun.sleep(36_000)
    expect((await receiver.status()).cast.state === 'playing', 'the film stopped with the popup')
    expect(await isOn('Den'), `the icon says ${JSON.stringify(await user.icon())}`)
    await user.open()
    await user.reads('popup', 'Playing on Den')
    await user.click('popup', 'Pause')
    await receiver.waitFor('a pause', status => status.cast.state === 'paused')
    await user.close()

    // Somebody ends it at the display, while nobody looks at the popup.
    const place = (await receiver.status()).cast.media!.position / 1000
    await receiver.end()
    await until('the icon to go back', async () => (await user.icon()).title === 'Send to Contrail')
    await until('the page to go on where the display was', () => player<boolean>(`return Math.abs(video.currentTime - ${place}) < 2`)).catch(async error => {
      throw new Error(`${(error as Error).message}, which is ${place} s. It is at ${await player<number>('return video.currentTime')}`)
    })
    return `the page follows to ${Math.round(place)} s`
  },

  async 'a video in a frame, stopped from a popup that was opened again'({ world, relay, media, screen }) {
    const receiver = await world.receiver('Attic', relay, '[policy]\napproval = "open"\n')
    const user = await User.arrive(world, screen, relay)
    await user.firefox.goto(`${media.origin}/framed.html`)
    const place = () => user.firefox.run<number>('page', `return document.querySelector('iframe').contentDocument.querySelector('video').currentTime`)
    await user.open()
    await user.click('popup', 'Video')
    await user.type(receiver)
    await user.reads('popup', 'Playing on Attic')
    await user.close()
    await user.open()
    await user.reads('popup', 'Playing on Attic')
    await user.click('popup', 'Forward 10 seconds')
    await receiver.waitFor('a jump', status => status.cast.media!.position >= 10_000)
    await user.click('popup', 'Stop')
    await receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
    await until('the page to follow', async () => (await place()) >= 10)
    expect((await user.icon()).title === 'Send to Contrail', `the icon says ${JSON.stringify(await user.icon())}`)
  },

  async 'a link, with the right mouse button'({ world, relay, media, screen }) {
    const receiver = await world.receiver('Porch', relay, '[policy]\napproval = "open"\n')
    const user = await User.arrive(world, screen, relay)
    await pointAtLink(user, media, world, screen)
    await user.type(receiver)
    const { cast } = await receiver.waitFor('the film', status => status.cast.state === 'playing')
    expect(cast.media?.title === 'film' && cast.session!.mode === 'url', `it plays ${JSON.stringify(cast.media)}`)
    await until('pictures', () => readFrames(receiver.frames).length > 30)
    await user.reads('popup', 'Playing on Porch')
  },
}

const shared = new World()
// Making the films takes longer than the tests. `E2E_MEDIA` names a folder that keeps them.
const media = await serveMedia(process.env['E2E_MEDIA'] ?? `${shared.folder}/media`)
// A Firefox from Mozilla brings no H.264 of its own.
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
  await world.close(failed || Boolean(process.env['KEEP']))
}
media.close()
await shared.close(false)
process.exit(failures ? 1 : 0)
