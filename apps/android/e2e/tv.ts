/** A television, or an emulator of one, seen through adb: what its screen shows, and the keys of its remote. */
import { $, spawn, type Subprocess } from 'bun'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import jsQR from 'jsqr'
import { PNG } from 'pngjs'
import { until } from '../../../e2e/src/world.ts'

const STACKS = Boolean(process.env['STACKS'])
const APP = 'sh.contrail.tv'

/** What a debug build tells the log about its display. */
export interface State {
  phase: 'HOME' | 'STARTING' | 'LIVE' | 'ENDING'
  url?: string
  code?: string
  site?: string
  problem?: string
  approval?: string
  number?: string
  title?: string
  by?: string
  paused?: boolean
  sound?: boolean
  /** Where in the film it is, in steps of five seconds. */
  position?: number
  notice?: string
  devices: number
  /** What it was set to last. It is kept a few seconds after it has changed. */
  volume?: number
  /** Whether the sky behind the home screen is painted. */
  sky?: boolean
  /** Whether that is the living one, and what the app says about it. */
  living?: boolean
  why?: string
}

export class Television {
  state: State = { phase: 'HOME', devices: 0 }
  readonly history: State[] = []
  /** The displays that this one finds on its network, itself included, once it was asked to look. */
  nearby = ''
  readonly #log: Subprocess<'ignore', 'pipe', 'inherit'>
  #pictures = 0

  private constructor(readonly folder: string, readonly device: string[]) {
    mkdirSync(folder, { recursive: true })
    this.#log = spawn(['adb', ...device, 'logcat', '-v', 'raw', '-T', '1', '-s', 'ContrailState:I'], { stdout: 'pipe', stderr: 'inherit', stdin: 'ignore' })
    void this.#listen()
  }

  async #listen(): Promise<void> {
    let rest = ''
    for await (const chunk of this.#log.stdout.pipeThrough(new TextDecoderStream())) {
      const lines = (rest + chunk).split('\n')
      rest = lines.pop()!
      for (const line of lines) {
        if (!line.startsWith('{')) continue
        const said = JSON.parse(line) as State & { nearby?: string }
        if (said.nearby !== undefined) {
          this.nearby = said.nearby
          continue
        }
        this.state = said
        this.history.push(this.state)
      }
    }
  }

  /** [serial] names one of several devices. */
  static async on(folder: string, serial?: string): Promise<Television> {
    const device = serial ? ['-s', serial] : []
    await $`adb ${device} wait-for-device`.quiet()
    if (STACKS) await $`adb root && sleep 3 && adb wait-for-device`.quiet().nothrow()
    await $`adb ${device} logcat -c`.quiet().nothrow()
    return new Television(folder, device)
  }

  /** Starts the app afresh, with settings that only a debug build takes. */
  async open(settings: Record<string, string> = {}, { forget = false } = {}): Promise<void> {
    await $`adb ${this.device} shell am force-stop ${APP}`.quiet()
    if (forget) await $`adb ${this.device} shell pm clear ${APP}`.quiet()
    this.state = { phase: 'HOME', devices: 0 }
    const extras = Object.entries(settings).flatMap(([key, value]) => ['--es', key, `'${value}'`])
    const started = $`adb ${this.device} shell am start -W -n ${APP}/.MainActivity ${extras}`.quiet()
    if (STACKS) for (const second of [3, 5, 7]) setTimeout(() => void this.#stacks(second), second * 1000)
    await started
  }

  #starts = 0

  /** Keeps where every thread of the app is. That says what a display that stands still is waiting for. */
  async #stacks(second: number): Promise<void> {
    if (second === 3) this.#starts++
    const file = join(this.folder, `stacks-${this.#starts}-after-${second}s.txt`)
    await Bun.write(file, await $`adb ${this.device} shell ${`debuggerd -b $(pidof ${APP})`}`.quiet().nothrow().text())
  }

  async waitFor(what: string, test: (state: State) => unknown, timeout = 20_000): Promise<State> {
    try {
      return await until(what, () => (test(this.state) ? this.state : null), timeout)
    } catch (error) {
      throw new Error(`${(error as Error).message}. The television says: ${JSON.stringify(this.state)}`)
    }
  }

  /** Holds a key until Android repeats it. */
  async hold(key: string): Promise<void> {
    await $`adb ${this.device} shell input keyevent --longpress KEYCODE_${key}`.quiet()
    await Bun.sleep(350)
  }

  /** Presses keys of the remote, one after the other. */
  async press(...keys: string[]): Promise<void> {
    for (const key of keys) {
      await $`adb ${this.device} shell input keyevent KEYCODE_${key}`.quiet()
      await Bun.sleep(350)
    }
  }

  /**
   * Everything on the display, as the system describes it. Old versions of Android give up on a page where something
   * moves all the time, such as the cursor of a field. Then there is nothing, and never the page from before.
   */
  async #tree(): Promise<string> {
    const file = '/data/local/tmp/ui.xml'
    for (let i = 0; i < 2; i++) {
      await $`adb ${this.device} shell rm -f ${file}`.quiet().nothrow()
      await $`adb ${this.device} shell uiautomator dump ${file}`.quiet().nothrow()
      const tree = await $`adb ${this.device} exec-out cat ${file}`.quiet().nothrow().text()
      if (tree.includes('<hierarchy')) return tree
    }
    return ''
  }

  /** What has the focus, with everything that is written in it. */
  async focused(): Promise<string> {
    const tree = await this.#tree()
    const at = tree.indexOf('focused="true"')
    if (at < 0) return ''
    // The node may have its words itself, or in the nodes inside it, which follow it.
    const from = tree.lastIndexOf('<node', at)
    const next = tree.indexOf('focusable="true"', tree.indexOf('>', at))
    const part = tree.slice(from, next < 0 ? undefined : tree.lastIndexOf('<node', next))
    return [...part.matchAll(/(?:text|content-desc)="([^"]+)"/g)].map(found => found[1]!).join(' ')
  }

  readonly #hung = new Set<string>()

  /** What the system says about our app when it has stopped answering since this was last asked. */
  async hung(): Promise<string | undefined> {
    const log = await $`adb ${this.device} logcat -d -s ActivityManager:E`.quiet().nothrow().text()
    const all = log.split('\n').flatMap((line, i, lines) => line.includes('ANR in sh.contrail.tv') ? [lines.slice(i, i + 4).find(next => next.includes('Reason:')) ?? line] : [])
    const fresh = all.filter(line => !this.#hung.has(line))
    for (const line of fresh) this.#hung.add(line)
    return fresh[0]?.trim()
  }

  /** How many pictures of a mirror came to a view that could not show them yet, and were never seen. */
  async lost(): Promise<number> {
    const log = await $`adb ${this.device} logcat -d -s org.webrtc.Logging:I`.quiet().nothrow().text()
    return log.split('Dropping frame - No surface').length - 1
  }

  /** Whether these words stand on the display by themselves. */
  async says(words: string): Promise<boolean> {
    return (await this.#tree()).includes(`text="${words}"`)
  }

  /** Goes down a list with the remote until the line that begins with these words has the focus, and presses OK. */
  async choose(line: string): Promise<void> {
    await this.reach(line)
    await this.press('DPAD_CENTER')
  }

  async reach(line: string): Promise<void> {
    const seen: string[] = []
    for (let i = 0; i < 16; i++) {
      // Without a look at the page a step down could go past the line.
      const focused = await until('something with the focus', () => this.focused(), 60_000)
      if (focused.startsWith(line)) return
      seen.push(focused)
      await this.press('DPAD_DOWN')
    }
    throw new Error(`there is no "${line}" to choose, only ${seen.join(' | ')}`)
  }

  async type(text: string): Promise<void> {
    await $`adb ${this.device} shell input text ${text.replaceAll(' ', '%s')}`.quiet()
  }

  /** Lets in whoever asks, with the remote. Gives the name on the display. */
  async allow(): Promise<string> {
    const { approval } = await this.waitFor('someone to ask', state => state.approval)
    // A display that no key has reached yet asks with a number. Any key turns that into buttons.
    if (this.state.number) {
      await this.press('DPAD_UP')
      await this.waitFor('buttons', state => !state.number)
    }
    // A key that was on its way to something else lets nobody in.
    await Bun.sleep(1200)
    await this.press('DPAD_CENTER')
    await this.waitFor('the question to go', state => state.approval !== approval)
    return approval!
  }

  /** A picture of the display, kept in the folder under its number and name. */
  async picture(name: string): Promise<PNG> {
    const bytes = Buffer.from(await $`adb ${this.device} exec-out screencap -p`.quiet().arrayBuffer())
    writeFileSync(join(this.folder, `${String(++this.#pictures).padStart(2, '0')}-${name}.png`), bytes)
    return PNG.sync.read(bytes)
  }

  /** How many processes the system has started to draw pages for our app. */
  async pages(): Promise<number> {
    return (await $`adb ${this.device} shell ps -A`.quiet().nothrow().text()).split('\n').filter(line => /webview.*sandboxed_process/.test(line)).length
  }

  /** What the app and the processes that draw pages for it have in memory, in MB: what each has for itself, and its share of what several have. */
  async memory(): Promise<string> {
    const processes = (await $`adb ${this.device} shell ps -A -o PID,NAME`.quiet().nothrow().text()).split('\n').filter(line => /sh\.contrail\.tv|webview/.test(line) && !/webview_zygote/.test(line))
    const sizes = await Promise.all(processes.map(async line => {
      const [pid, name] = line.trim().split(/\s+/)
      const said = await $`adb ${this.device} shell dumpsys meminfo ${pid!}`.quiet().nothrow().text()
      const mb = (pattern: RegExp) => Math.round(Number(pattern.exec(said)?.[1]) / 1024)
      const parts = { java: /Java Heap:\s+(\d+)/, native: /Native Heap:\s+(\d+)/, code: /Code:\s+(\d+)/, graphics: /Graphics:\s+(\d+)/, other: /Private Other:\s+(\d+)/ }
      const split = name!.includes('contrail') ? ` (${Object.entries(parts).map(([part, pattern]) => `${part} ${mb(pattern)}`).join(', ')})` : ''
      return `${name!.split(':')[0]!.split('.').at(-1)} ${mb(/TOTAL(?: PSS)?:?\s+(\d+)/)}${split}`
    }))
    return sizes.join(', ')
  }

  /** Another size for the display, or its own again. */
  async size(size?: string, density?: string): Promise<void> {
    await $`adb ${this.device} shell ${`wm size ${size ?? 'reset'}; wm density ${density ?? 'reset'}`}`.quiet()
    await Bun.sleep(2000)
  }

  close(): void {
    this.#log.kill()
  }
}

/** What a QR code in a picture says. */
export function scan(picture: PNG): string | null {
  return jsQR(new Uint8ClampedArray(picture.data), picture.width, picture.height, { inversionAttempts: 'dontInvert' })?.data ?? null
}

/** The mean lightness of a part of a picture, 0 to 1, and how much it varies. The part is in shares of the picture. */
export function look(picture: PNG, [left, top, right, bottom]: [number, number, number, number]): { light: number; varied: number } {
  let sum = 0
  let squares = 0
  let count = 0
  for (let y = Math.floor(top * picture.height); y < bottom * picture.height; y += 3) {
    for (let x = Math.floor(left * picture.width); x < right * picture.width; x += 3) {
      const at = (y * picture.width + x) * 4
      const light = (0.2126 * picture.data[at]! + 0.7152 * picture.data[at + 1]! + 0.0722 * picture.data[at + 2]!) / 255
      sum += light
      squares += light * light
      count++
    }
  }
  const light = sum / count
  return { light, varied: Math.sqrt(Math.max(0, squares / count - light * light)) }
}
