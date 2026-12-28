/** A Linux desktop that nobody sees: an X server, a window manager, a bus, and browsers to put on it. */
import { $, spawn, type Subprocess } from 'bun'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright'
import { environment, NotRun, until, type World } from './world.ts'

export class Screen {
  /** Everything a program on this desktop gets. */
  readonly env: Record<string, string>
  readonly #world: World
  readonly #own: Record<string, string | undefined>

  private constructor(world: World, own: Record<string, string | undefined>) {
    this.#world = world
    this.#own = own
    this.env = environment({ ...process.env, ...own })
  }

  /** `dark` is what the desktop says about its colours. */
  static async start(world: World, { size = '1280x720', dark = false } = {}): Promise<Screen> {
    for (const program of ['Xvfb', 'openbox', 'dbus-daemon', 'xdotool']) if (!Bun.which(program)) throw new NotRun(`${program} is not installed`)
    const server = spawn(['Xvfb', '-displayfd', '1', '-screen', '0', `${size}x24`, '-nolisten', 'tcp'], { stdout: 'pipe', stderr: 'ignore', stdin: 'ignore' })
    world.keep('screen', server)
    const display = `:${(await firstLine(server)).trim()}`
    const another = (name: string) => {
      for (let number = 1; ; number++) {
        const folder = join(world.folder, number === 1 ? name : `${name}${number}`)
        if (!existsSync(folder)) return folder
      }
    }
    const home = another('home')
    // What programs ask the desktop, and what GTK reads by itself.
    await Bun.write(join(home, '.config/glib-2.0/settings/keyfile'), `[org/gnome/desktop/interface]\ncolor-scheme='${dark ? 'prefer-dark' : 'prefer-light'}'\n`)
    await Bun.write(join(home, '.config/gtk-3.0/settings.ini'), `[Settings]\ngtk-application-prefer-dark-theme=${dark}\ngtk-theme-name=${dark ? 'Adwaita-dark' : 'Adwaita'}\n`)
    // Named as short as can be: WebKit makes sockets in it, and their names may only have 107 characters.
    const run = another('r')
    mkdirSync(run, { mode: 0o700 })
    const own: Record<string, string | undefined> = {
      XDG_RUNTIME_DIR: run, DISPLAY: display, HOME: home, GDK_BACKEND: 'x11', GSETTINGS_BACKEND: 'keyfile', XDG_CURRENT_DESKTOP: 'GNOME',
      // There is no graphics card here.
      LIBGL_ALWAYS_SOFTWARE: '1', WEBKIT_DISABLE_DMABUF_RENDERER: '1',
      WAYLAND_DISPLAY: undefined, XDG_CONFIG_HOME: undefined, XDG_STATE_HOME: undefined, XDG_DATA_HOME: undefined, XDG_CACHE_HOME: undefined, DBUS_SESSION_BUS_ADDRESS: undefined,
    }
    // What the bus starts, the portal for one, gets the environment of the bus.
    const bus = spawn(['dbus-daemon', '--session', '--print-address=1', '--nofork'], { env: environment({ ...process.env, ...own }), stdout: 'pipe', stderr: 'ignore', stdin: 'ignore' })
    world.keep('bus', bus)
    own['DBUS_SESSION_BUS_ADDRESS'] = (await firstLine(bus)).trim()
    const screen = new Screen(world, own)
    screen.run('windows', ['openbox'])
    return screen
  }

  run(name: string, command: string[], env: Record<string, string> = {}): Subprocess {
    return this.#world.run(name, command, { ...this.#own, ...env })
  }

  /** The test pattern in a window of its own, `whole` of the screen or 1280 by 720. */
  async pattern(whole: boolean): Promise<{ page: Page; browser: Browser }> {
    const browser = await chromium.launch({
      headless: false, env: this.env,
      args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--window-position=0,0', '--window-size=1280,720', ],
      ignoreDefaultArgs: ['--enable-automation'],
    })
    const context = await browser.newContext({ viewport: null })
    const page = await context.newPage()
    await page.goto(new URL('../pages/pattern.html', import.meta.url).href)
    await page.bringToFront()
    if (whole) {
      const inspector = await browser.newBrowserCDPSession()
      const { targetInfos } = await inspector.send('Target.getTargets')
      const { windowId } = await inspector.send('Browser.getWindowForTarget', { targetId: targetInfos.find(({ type }) => type === 'page')!.targetId })
      await inspector.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'fullscreen' } })
      await until('the pattern to fill the screen', () => page.evaluate(() => innerHeight === screen.height))
    }
    return { page, browser }
  }

  async keys(...keys: string[]): Promise<void> {
    await $`xdotool key ${keys}`.env(this.env).quiet()
  }

  /** Presses at one place, or drags to another. */
  async mouse(from: [number, number], to?: [number, number]): Promise<void> {
    const steps = ['mousemove', '--sync', String(from[0]), String(from[1]), 'mousedown', '1']
    if (to) for (let step = 1; step <= 8; step++) {
      steps.push('mousemove', '--sync', ...[0, 1].map(axis => String(Math.round(from[axis]! + ((to[axis]! - from[axis]!) * step) / 8))))
    }
    await $`xdotool ${steps} mouseup 1`.env(this.env).quiet()
  }

  /** The windows with a name like this. */
  async windows(name: string): Promise<string[]> {
    const { stdout } = await $`xdotool search --onlyvisible --name ${name}`.env(this.env).quiet().nothrow()
    return stdout.toString().trim().split('\n').filter(Boolean)
  }

  async shot(path: string): Promise<void> {
    if (Bun.which('import')) await $`import -window root ${path}`.env(this.env).quiet().nothrow()
  }
}

async function firstLine(process_: Subprocess<'ignore', 'pipe', 'ignore'>): Promise<string> {
  let text = ''
  for await (const chunk of process_.stdout.pipeThrough(new TextDecoderStream())) {
    text += chunk
    if (text.includes('\n')) return text.split('\n')[0]!
  }
  throw new Error('it ended without a word')
}

/** A page inside a program that uses WebKitGTK, driven the way WebDriver has it (https://www.w3.org/TR/webdriver2/). */
export class WebView {
  readonly #session: string

  private constructor(session: string) {
    this.#session = session
  }

  static async open(screen: Screen, program: string, words: string[], env: Record<string, string> = {}): Promise<WebView> {
    if (!Bun.which('WebKitWebDriver')) throw new NotRun('WebKitWebDriver is not installed')
    const port = 20_000 + Math.floor(Math.random() * 20_000)
    screen.run('driver', ['WebKitWebDriver', `--port=${port}`, '--host=127.0.0.1'], { TAURI_WEBVIEW_AUTOMATION: 'true', RUST_LOG: process.env['APP_LOG'] ?? 'info,contrail_sender=debug,contrail_media=debug', ...env })
    const origin = `http://127.0.0.1:${port}`
    await until('the driver', async () => (await fetch(`${origin}/status`)).ok)
    const answer = await fetch(`${origin}/session`, {
      method: 'POST',
      body: JSON.stringify({ capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: program, args: words } } } }),
      signal: AbortSignal.timeout(60_000),
    })
    const { value } = (await answer.json()) as { value: { sessionId?: string; message?: string } }
    if (!value.sessionId) throw new Error(`the app did not start: ${value.message}`)
    return new WebView(`${origin}/session/${value.sessionId}`)
  }

  async #ask<T>(method: string, path: string, body?: unknown): Promise<T> {
    const answer = await fetch(`${this.#session}/${path}`, { method, ...(body !== undefined && { body: JSON.stringify(body) }) })
    const { value } = (await answer.json()) as { value: T & { error?: string; message?: string } }
    if (!answer.ok) throw new Error(`${path}: ${value.error} ${value.message}`)
    return value
  }

  run<T>(script: string, ...args: unknown[]): Promise<T> {
    return this.#ask<T>('POST', 'execute/sync', { script, args })
  }

  /** The heading that people read. */
  heading(): Promise<string> {
    return this.run<string>('return document.querySelector("h1")?.textContent.replaceAll("\\u00a0", " ") ?? ""')
  }

  async reads(text: RegExp, timeout?: number): Promise<string> {
    let last = ''
    try {
      return await until(`the window to say ${text}`, async () => text.test((last = await this.heading())) && last, timeout)
    } catch (error) {
      throw new Error(`${(error as Error).message}. It says "${last}"`)
    }
  }

  async #find(xpath: string): Promise<string> {
    const found = await until(`something to press: ${xpath}`, async () => {
      const all = await this.#ask<Record<string, string>[]>('POST', 'elements', { using: 'xpath', value: xpath })
      for (const one of all) {
        const id = Object.values(one)[0]!
        if (await this.#ask<boolean>('GET', `element/${id}/displayed`)) return id
      }
      return null
    })
    return found
  }

  async click(name: string): Promise<void> {
    const id = await this.#find(`//button[normalize-space(.)="${name}" or @aria-label="${name}" or .//span[starts-with(normalize-space(.), "${name}")]]`)
    await this.#ask('POST', `element/${id}/click`, {})
  }

  async type(selector: string, text: string): Promise<void> {
    const id = Object.values(await this.#ask<Record<string, string>>('POST', 'element', { using: 'css selector', value: selector }))[0]!
    await this.#ask('POST', `element/${id}/value`, { text })
  }

  async shot(path: string): Promise<void> {
    await Bun.write(path, Buffer.from(await this.#ask<string>('GET', 'screenshot'), 'base64'))
  }

  async close(): Promise<void> {
    await fetch(this.#session, { method: 'DELETE' }).catch(() => {})
  }
}
