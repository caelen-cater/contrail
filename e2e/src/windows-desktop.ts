/** The desktop of a computer with Windows, which is this one: its windows, its keys, and browsers to put on it. */
import { spawn, type Subprocess } from 'bun'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Browser, chromium, type Page } from 'playwright'
import { NotHere, until, WINDOWS, type World } from './world.ts'

export interface Window {
  name: string
  x: number
  y: number
  width: number
  height: number
}

/** The numbers that Windows has for keys. */
const KEYS: Record<string, number> = { Ctrl: 17, Alt: 18, Shift: 16, Enter: 13, Escape: 27, F4: 115, F11: 122 }

export class Desktop {
  readonly #hands: Subprocess<'pipe', 'pipe', 'inherit'>
  readonly #lines: AsyncIterator<string>

  private constructor(hands: Subprocess<'pipe', 'pipe', 'inherit'>) {
    this.#hands = hands
    this.#lines = lines(hands.stdout)
  }

  static start(world: World): Desktop {
    if (!WINDOWS) throw new NotHere('this is not Windows')
    const script = fileURLToPath(new URL('windows.ps1', import.meta.url))
    const hands = spawn(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' })
    world.keep('hands', hands)
    return new Desktop(hands)
  }

  async #ask<T>(...words: (string | number)[]): Promise<T> {
    this.#hands.stdin.write(`${words.join('\t')}\n`)
    this.#hands.stdin.flush()
    const { value } = await this.#lines.next()
    const answer = JSON.parse(value ?? '{"error":"it is gone"}') as T & { error?: string }
    if (answer.error) throw new Error(`${words[0]}: ${answer.error}`)
    return answer
  }

  async windows(name?: string): Promise<Window[]> {
    const { windows } = await this.#ask<{ windows: Window[] }>('windows')
    return name ? windows.filter(window => window.name === name) : windows
  }

  shot(path: string): Promise<{ width: number; height: number }> {
    mkdirSync(dirname(path), { recursive: true })
    return this.#ask('shot', path)
  }

  async keys(...keys: string[]): Promise<void> {
    await this.#ask('keys', ...keys.map(key => KEYS[key] ?? key.charCodeAt(0)))
  }

  async drag([x, y]: [number, number], [toX, toY]: [number, number]): Promise<void> {
    await this.#ask('drag', x, y, toX, toY)
  }

  async press(x: number, y: number): Promise<void> {
    await this.drag([x, y], [x, y])
  }

  async rightClick(x: number, y: number): Promise<void> {
    await this.#ask('right', x, y)
  }

  /** Hides a window of ours, or shows it again. */
  async show(name: string, on: boolean): Promise<boolean> {
    return (await this.#ask<{ there: boolean }>('show', name, on ? 'on' : 'off')).there
  }

  /** Where something with this name is, on the taskbar or anywhere else. */
  async find(name: string): Promise<Window | null> {
    const found = await this.#ask<Partial<Window>>('find', name)
    return found.width ? { ...(found as Window), name } : null
  }

  /** What the menu of a file has in it. Presses one of them, if it is named. */
  async verbs(file: string, press = ''): Promise<string[]> {
    return (await this.#ask<{ verbs: string[] }>('verbs', file, press)).verbs
  }

  /** The test pattern in a window of its own, `whole` of the screen or 1280 by 720 of it. */
  async pattern(whole: boolean): Promise<{ page: Page; browser: Browser }> {
    const browser = await chromium.launch({
      headless: false,
      args: ['--hide-scrollbars', '--window-position=0,0', '--window-size=1280,720', '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion'],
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
}

async function* lines(stream: Subprocess<'pipe', 'pipe', 'inherit'>['stdout']): AsyncGenerator<string> {
  let rest = ''
  for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
    const all = (rest + chunk).split('\n')
    rest = all.pop()!
    yield* all.map(line => line.trimEnd())
  }
}

/** The window of the app. Its pages are drawn by Edge, which lets itself be looked into. */
export class AppWindow {
  readonly page: Page
  readonly #browser: Browser

  private constructor(browser: Browser, page: Page) {
    this.#browser = browser
    this.page = page
  }

  static async open(world: World, program: string, words: string[], env: Record<string, string> = {}): Promise<AppWindow> {
    const port = 20_000 + Math.floor(Math.random() * 20_000)
    world.run('app', [program, ...words], {
      RUST_LOG: process.env['APP_LOG'] ?? 'info,contrail_sender=debug,contrail_media=debug', CONTRAIL_INSPECT: String(port), ...env,
    })
    const browser = await until('the window to be open to us', () => chromium.connectOverCDP(`http://127.0.0.1:${port}`), 60_000)
    const page = await until('the page in the window', () => browser.contexts().flatMap(context => context.pages()).find(page => page.url().includes('tauri.localhost')))
    return new AppWindow(browser, page)
  }

  /** The heading that people read. */
  async heading(): Promise<string> {
    return ((await this.page.locator('h1').first().textContent()) ?? '').replaceAll('\u00a0', ' ')
  }

  async reads(text: RegExp, timeout?: number): Promise<string> {
    let last = ''
    try {
      return await until(`the window to say ${text}`, async () => text.test((last = await this.heading())) && last, timeout)
    } catch (error) {
      throw new Error(`${(error as Error).message}. It says "${last}"`)
    }
  }

  async click(name: string): Promise<void> {
    const button = `//button[normalize-space(.)="${name}" or @aria-label="${name}" or .//span[starts-with(normalize-space(.), "${name}")]]`
    await this.page.locator(`xpath=${button}`).filter({ visible: true }).first().click({ timeout: 15_000 })
  }

  async shot(path: string): Promise<void> {
    mkdirSync(dirname(path), { recursive: true })
    await Bun.sleep(350)
    await this.page.screenshot({ path })
  }

  async close(): Promise<void> {
    await this.#browser.close()
  }
}

/** Where a person has the settings of programs. */
export type Profile = { APPDATA: string; LOCALAPPDATA: string }

/** Folders for everything that a program of ours keeps in this test. */
export function profile(world: World): Profile {
  const [APPDATA, LOCALAPPDATA] = [join(world.folder, 'Roaming'), join(world.folder, 'Local')]
  for (const folder of [APPDATA, LOCALAPPDATA]) mkdirSync(folder, { recursive: true })
  return { APPDATA, LOCALAPPDATA }
}
