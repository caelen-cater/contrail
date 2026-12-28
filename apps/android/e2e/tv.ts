/** A television, or an emulator of one, seen through adb: what its screen shows, and the keys of its remote. */
import { $, spawn, type Subprocess } from 'bun'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import jsQR from 'jsqr'
import { PNG } from 'pngjs'
import { until } from '../../../e2e/src/world.ts'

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
  notice?: string
  devices: number
}

export class Television {
  state: State = { phase: 'HOME', devices: 0 }
  readonly history: State[] = []
  readonly #log: Subprocess<'ignore', 'pipe', 'inherit'>
  #pictures = 0

  private constructor(readonly folder: string) {
    mkdirSync(folder, { recursive: true })
    this.#log = spawn(['adb', 'logcat', '-v', 'raw', '-T', '1', '-s', 'ContrailState:I'], { stdout: 'pipe', stderr: 'inherit', stdin: 'ignore' })
    void this.#listen()
  }

  async #listen(): Promise<void> {
    let rest = ''
    for await (const chunk of this.#log.stdout.pipeThrough(new TextDecoderStream())) {
      const lines = (rest + chunk).split('\n')
      rest = lines.pop()!
      for (const line of lines) {
        if (!line.startsWith('{')) continue
        this.state = JSON.parse(line) as State
        this.history.push(this.state)
      }
    }
  }

  static async on(folder: string): Promise<Television> {
    await $`adb wait-for-device`.quiet()
    await $`adb logcat -c`.quiet().nothrow()
    return new Television(folder)
  }

  /** Starts the app afresh, with settings that only a debug build takes. */
  async open(settings: Record<string, string> = {}, { forget = false } = {}): Promise<void> {
    await $`adb shell am force-stop ${APP}`.quiet()
    if (forget) await $`adb shell pm clear ${APP}`.quiet()
    this.state = { phase: 'HOME', devices: 0 }
    const extras = Object.entries(settings).flatMap(([key, value]) => ['--es', key, `'${value}'`])
    await $`adb shell am start -W -n ${APP}/.MainActivity ${extras}`.quiet()
  }

  async waitFor(what: string, test: (state: State) => unknown, timeout = 20_000): Promise<State> {
    try {
      return await until(what, () => (test(this.state) ? this.state : null), timeout)
    } catch (error) {
      throw new Error(`${(error as Error).message}. The television says: ${JSON.stringify(this.state)}`)
    }
  }

  /** Presses keys of the remote, one after the other. */
  async press(...keys: string[]): Promise<void> {
    for (const key of keys) {
      await $`adb shell input keyevent KEYCODE_${key}`.quiet()
      await Bun.sleep(350)
    }
  }

  async type(text: string): Promise<void> {
    await $`adb shell input text ${text.replaceAll(' ', '%s')}`.quiet()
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
    const bytes = Buffer.from(await $`adb exec-out screencap -p`.quiet().arrayBuffer())
    writeFileSync(join(this.folder, `${String(++this.#pictures).padStart(2, '0')}-${name}.png`), bytes)
    return PNG.sync.read(bytes)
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
