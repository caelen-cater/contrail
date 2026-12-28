/** Somebody with the extension in their Chromium, on a desktop that nobody sees. */
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type BrowserContext, type Page } from 'playwright'
import { Inspector } from './inspector.ts'
import type { Screen } from './screen.ts'
import { type Receiver, type Relay, ROOT, until, type World } from './world.ts'

/** As much of it as is used here, inside the extension's own documents. */
declare const chrome: {
  storage: Record<'local' | 'session', { set(values: Record<string, unknown>): Promise<void> }>
}

const BUILT = join(ROOT, 'apps/extension/dist/chrome')
if (!existsSync(join(BUILT, 'manifest.json'))) throw new Error('Run node apps/extension/scripts/build.mjs first')
/** Lets the test listen to the hidden document: what it sends, and what it plays on this computer. */
const EAR = `
const Real = RTCPeerConnection
globalThis.peers = []
globalThis.RTCPeerConnection = class extends Real { constructor(...given) { super(...given); peers.push(this) } }
const { connect } = AudioNode.prototype
AudioNode.prototype.connect = function (to, ...rest) {
  if (to === this.context.destination) {
    globalThis.ear = this.context.createAnalyser()
    connect.call(this, ear)
  }
  return connect.call(this, to, ...rest)
}
globalThis.loudness = () => {
  const wave = new Float32Array(ear.fftSize)
  ear.getFloatTimeDomainData(wave)
  return Math.max(...wave.map(Math.abs))
}
globalThis.sentSound = async () => {
  const stats = [...(await peers.at(-1).getStats()).values()]
  const source = stats.find(({ type, kind }) => type === 'media-source' && kind === 'audio')
  const sent = stats.find(({ type, kind }) => type === 'outbound-rtp' && kind === 'audio')
  return { energy: source?.totalAudioEnergy ?? 0, packets: sent?.packetsSent ?? 0 }
}
`

export class User {
  static readonly all: User[] = []
  readonly context: BrowserContext
  readonly inspector: Inspector
  readonly #id: string
  readonly #port: number

  private constructor(context: BrowserContext, id: string, inspector: Inspector, port: number) {
    this.context = context
    this.inspector = inspector
    this.#id = id
    this.#port = port
    User.all.push(this)
  }

  /** `asked`: has said yes to sending tabs before. Otherwise the browser's own question comes up. */
  static async arrive(world: World, screen: Screen, relay: Relay, { asked = true, name = 'user' } = {}): Promise<User> {
    const folder = join(world.folder, `${name}-extension`)
    if (!existsSync(folder)) {
      cpSync(BUILT, folder, { recursive: true })
      const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'))
      if (asked) manifest.permissions.push(...manifest.optional_permissions.splice(0))
      writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifest))
      writeFileSync(join(folder, 'ear.js'), EAR)
      writeFileSync(join(folder, 'offscreen.html'), readFileSync(join(folder, 'offscreen.html'), 'utf8').replace('<script', '<script src="ear.js"></script>\n<script'))
    }
    const profile = join(world.folder, `${name}-profile`)
    if (!existsSync(profile)) {
      mkdirSync(join(profile, 'Default'), { recursive: true })
      // Without it, an extension from a folder is gone once it has started itself again.
      writeFileSync(join(profile, 'Default/Preferences'), JSON.stringify({ extensions: { ui: { developer_mode: true } } }))
    }
    const port = 20_000 + Math.floor(Math.random() * 20_000)
    // `chrome` and `msedge` are the browsers that people have. They take an extension only from the inspector.
    const channel = process.env['BROWSER_CHANNEL'] ?? 'chromium'
    const context = await chromium.launchPersistentContext(profile, {
      channel, headless: false, viewport: null, env: screen.env,
      args: [
        '--enable-unsafe-extension-debugging', '--no-first-run', `--remote-debugging-port=${port}`, '--no-proxy-server', '--no-sandbox', '--disable-gpu',
        '--window-position=0,0', '--window-size=1280,720', '--hide-scrollbars',
      ],
      ignoreDefaultArgs: ['--enable-automation', '--mute-audio', '--disable-extensions'],
    })
    const inspector = await context.browser()!.newBrowserCDPSession()
    const load = (inspector.send as (method: string, params: object) => Promise<unknown>).bind(inspector)
    await load('Extensions.loadUnpacked', { path: folder })
    const worker = context.serviceWorkers().find(({ url }) => url().endsWith('/background.js')) ?? (await context.waitForEvent('serviceworker', worker => worker.url().endsWith('/background.js')))
    await worker.evaluate(host => chrome.storage.local.set({ 'contrail.site': host }), relay.host)
    return new User(context, new URL(worker.url()).host, await Inspector.open(port), port)
  }

  async open(address: string): Promise<Page> {
    const page = await this.context.newPage()
    await page.goto(address)
    await page.bringToFront()
    return page
  }

  /** Leaves an address where the menu on the right mouse button does, for the next popup. */
  async point(url: string): Promise<void> {
    await this.context.serviceWorkers()[0]!.evaluate(url => chrome.storage.session.set({ wish: { kind: 'media', from: 'link', url, title: 'film' } }), url)
  }

  /** Presses the icon in the toolbar while `page` is in front. */
  async press(page: Page): Promise<Page> {
    await page.bringToFront()
    const tab = await until('the tab', async () => (await this.inspector.targets([{ type: 'tab' }])).find(({ url }) => url === page.url()))
    await this.inspector.send('Extensions.triggerAction', { id: this.#id, targetId: tab.targetId })
    return this.popup()
  }

  /** The popup that is open, or is about to be. */
  async popup(): Promise<Page> {
    await until('the popup', async () => (await this.inspector.targets()).some(({ url }) => url.endsWith('/popup.html')))
    // The first connection of Playwright leaves popups out. A new one finds them.
    const again = await chromium.connectOverCDP(`http://127.0.0.1:${this.#port}`)
    const popup = await until('the popup', () => again.contexts().flatMap(context => context.pages()).find(page => page.url().endsWith('/popup.html')))
    await popup.getByRole('heading', { level: 1 }).waitFor()
    return popup
  }

  async hasPopup(): Promise<boolean> {
    return (await this.inspector.targets()).some(({ url }) => url.endsWith('/popup.html'))
  }

  /** Ends the background, as the browser does by itself when nothing has happened there for a while. */
  async stopBackground(): Promise<void> {
    const find = async () => (await this.inspector.targets()).find(({ type, url }) => type === 'service_worker' && url.endsWith('/background.js'))
    const worker = await until('the background', find)
    await this.inspector.send('Target.closeTarget', { targetId: worker.targetId })
    await until('the background to end', async () => (await find())?.targetId !== worker.targetId)
  }

  async type(popup: Page, receiver: Receiver): Promise<void> {
    const code = await until('a code', async () => (await receiver.status()).pairing.code)
    await popup.getByLabel('Code on').fill('')
    await popup.keyboard.type(code.toLowerCase(), { delay: 30 })
  }

  async leave(): Promise<void> {
    User.all.splice(User.all.indexOf(this), 1)
    this.inspector.close()
    await this.context.close()
  }
}

export const reads = (popup: Page, title: string) => popup.getByRole('heading', { level: 1, name: title }).waitFor({ timeout: 15_000 })
export const click = (popup: Page, name: string) => popup.getByRole('button', { name, exact: true }).click()
export const choose = (popup: Page, name: string) => popup.getByRole('radio', { name }).click()
