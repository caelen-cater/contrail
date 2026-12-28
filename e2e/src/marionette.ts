/**
 * Firefox as its own tests drive it: a line of JSON over TCP, with a way into the browser's own windows. WebDriver has
 * no word for the popup of an extension, and Playwright's Firefox takes no extensions.
 */
import { connect, type Subprocess } from 'bun'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Screen } from './screen.ts'
import { until, type World } from './world.ts'

const PREFERENCES: Record<string, string | number | boolean> = {
  'marionette.port': 0,
  // Those would make Firefox handle the keyboard as nobody else's does.
  'remote.prefs.recommended': false,
  'app.update.disabledForTesting': true,
  'browser.aboutwelcome.enabled': false,
  'browser.shell.checkDefaultBrowser': false,
  'browser.startup.homepage_override.mstone': 'ignore',
  'browser.startup.page': 0,
  'browser.tabs.inTitlebar': 0,
  'datareporting.policy.dataSubmissionEnabled': false,
  'termsofuse.acceptedVersion': 999,
  'termsofuse.bypassNotification': true,
  'toolkit.telemetry.reportingpolicy.firstRun': false,
  'extensions.ui.notifyHidden': false,
  // There are no servers of Mozilla in a test.
  'app.normandy.enabled': false,
  'browser.safebrowsing.malware.enabled': false,
  'browser.safebrowsing.phishing.enabled': false,
  'extensions.getAddons.cache.enabled': false,
  'network.captive-portal-service.enabled': false,
  'network.connectivity-service.enabled': false,
  'network.proxy.type': 0,
  'services.settings.server': 'data:,none',
  'ui.popup.disable_autohide': false,
  'widget.gtk.overlay-scrollbars.enabled': true,
}

export class Firefox {
  readonly #waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
  #write: (text: string) => void = () => {}
  #heard = Buffer.alloc(0)
  #count = 0
  readonly process: Subprocess

  private constructor(process: Subprocess) {
    this.process = process
  }

  static async start(world: World, screen: Screen, name = 'firefox', program = process.env['FIREFOX'] ?? 'firefox'): Promise<Firefox> {
    const profile = join(world.folder, `${name}-profile`)
    mkdirSync(profile, { recursive: true })
    writeFileSync(join(profile, 'user.js'), Object.entries(PREFERENCES).map(([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});\n`).join(''))
    const firefox = new Firefox(screen.run(name, [program, '--marionette', '--no-remote', '--profile', profile, '--width', '1280', '--height', '720', 'about:blank'], { MOZ_ENABLE_WAYLAND: '0', MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1', TMPDIR: world.folder }))
    const port = Number(await until('Firefox', () => readFileSync(join(profile, 'MarionetteActivePort'), 'utf8').trim(), 60_000))
    await firefox.#connect(port)
    await firefox.send('WebDriver:NewSession', { capabilities: { alwaysMatch: { acceptInsecureCerts: true, unhandledPromptBehavior: 'ignore' } } })
    return firefox
  }

  async #connect(port: number): Promise<void> {
    const greeted = new Promise<void>(resolve => {
      this.#waiting.set(-1, { resolve: () => resolve(), reject() {} })
    })
    const socket = await connect({
      hostname: '127.0.0.1', port,
      socket: { data: (_, chunk) => this.#hear(chunk), close: () => this.#gone(), error: () => this.#gone() },
    })
    this.#write = text => void socket.write(text)
    await greeted
  }

  #gone(): void {
    for (const { reject } of this.#waiting.values()) reject(new Error('Firefox is gone'))
    this.#waiting.clear()
  }

  #hear(chunk: Uint8Array): void {
    this.#heard = Buffer.concat([this.#heard, chunk])
    for (;;) {
      const colon = this.#heard.indexOf(':')
      if (colon < 0) return
      const end = colon + 1 + Number(this.#heard.toString('latin1', 0, colon))
      if (this.#heard.length < end) return
      const message = JSON.parse(this.#heard.toString('utf8', colon + 1, end)) as unknown
      this.#heard = this.#heard.subarray(end)
      const [, id, error, result] = Array.isArray(message) ? (message as [number, number, { message: string } | null, unknown]) : [1, -1, null, null]
      const waiting = this.#waiting.get(id)
      this.#waiting.delete(id)
      if (error) waiting?.reject(new Error(error.message))
      else waiting?.resolve(result)
    }
  }

  send<T>(command: string, parameters: object = {}): Promise<T> {
    const id = ++this.#count
    const text = JSON.stringify([0, id, command, parameters])
    this.#write(`${Buffer.byteLength(text)}:${text}`)
    return new Promise((resolve, reject) => this.#waiting.set(id, { resolve: resolve as (value: unknown) => void, reject }))
  }

  /** Runs the body of an `async` function with `args`, in the page or in the browser's own window. */
  async run<T>(where: 'page' | 'browser', body: string, ...args: unknown[]): Promise<T> {
    await this.send('Marionette:SetContext', { value: where === 'page' ? 'content' : 'chrome' })
    try {
      const script = `const done = arguments[arguments.length - 1], args = [...arguments].slice(0, -1);\n(async (...args) => { ${body} })(...args).then(value => done({ value: value ?? null }), error => done({ error: String(error) + '\\n' + error.stack }))`
      const { value } = await this.send<{ value: { value: T; error?: string } }>('WebDriver:ExecuteAsyncScript', { script, args, newSandbox: true, sandbox: where === 'page' ? 'default' : 'system' })
      if (value.error !== undefined) throw new Error(value.error)
      return value.value
    } finally {
      await this.send('Marionette:SetContext', { value: 'content' })
    }
  }

  install(folder: string): Promise<unknown> {
    return this.send('Addon:Install', { path: folder, temporary: true })
  }

  goto(url: string): Promise<unknown> {
    return this.send('WebDriver:Navigate', { url })
  }

  async stop(): Promise<void> {
    await this.send('Marionette:Quit', { flags: ['eForceQuit'] }).catch(() => {})
    await this.process.exited
  }
}
