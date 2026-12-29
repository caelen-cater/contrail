/** The phone or tablet app on an emulator, seen through adb: what its card says, and a finger on it. */
import { $, spawn, type Subprocess } from 'bun'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import type { View } from '../../desktop/ui/src/bridge.ts'
import { until } from '../../../e2e/src/world.ts'
import type { State } from './tv.ts'

export const APP = 'sh.contrail.app'
const MAIN = `${APP}/sh.contrail.phone.MainActivity`
/** Whether the system was told yes to filming the screen before it asks. The part of it that asks hangs on a slow tablet as soon as its list is opened. */
const BEFOREHAND = Boolean(process.env['BEFOREHAND'])

interface Node { text: string; label: string; typed: boolean; x: number; y: number; bounds: [number, number, number, number] }

export class Phone {
  /** What the desk behind the screens says, in the words of the desktop app's sender. */
  view: View | undefined
  /** What this device says when it is a display itself. */
  display: State | undefined
  /** What the sky behind the screens is, and why. */
  sky = ''
  readonly scenes: string[] = []
  readonly #log: Subprocess<'ignore', 'pipe', 'inherit'>
  #pictures = 0

  private constructor(readonly folder: string, readonly device: string[]) {
    mkdirSync(folder, { recursive: true })
    this.#log = spawn(['adb', ...device, 'logcat', '-v', 'raw', '-T', '1', '-s', 'ContrailDesk:I', 'ContrailState:I', 'ContrailSky:I'], { stdout: 'pipe', stderr: 'inherit', stdin: 'ignore' })
    void this.#listen()
  }

  static async on(folder: string, serial?: string): Promise<Phone> {
    const device = serial ? ['-s', serial] : []
    await $`adb ${device} wait-for-device`.quiet()
    await $`adb ${device} logcat -c`.quiet().nothrow()
    return new Phone(folder, device)
  }

  async #listen(): Promise<void> {
    let rest = ''
    for await (const chunk of this.#log.stdout.pipeThrough(new TextDecoderStream())) {
      const lines = (rest + chunk).split('\n')
      rest = lines.pop()!
      for (const line of lines) {
        if (!line.startsWith('{')) continue
        let said: View | State | { did: number } | { behind: string }
        try {
          said = JSON.parse(line) as typeof said
        } catch {
          continue // The log cuts a line that is too long.
        }
        if ('did' in said) this.#done.add(said.did)
        else if ('behind' in said) this.sky = said.behind
        else if ('phase' in said) this.display = said
        else {
          this.view = said
          if (this.scenes.at(-1) !== said.scene) this.scenes.push(said.scene)
        }
      }
    }
  }

  shell(...words: string[]) {
    return $`adb ${this.device} shell ${words}`.quiet()
  }

  /** Starts the app afresh, with settings that only a debug build takes. */
  async open(settings: Record<string, string> = {}, { forget = false } = {}): Promise<void> {
    await this.shell('am', 'force-stop', APP)
    if (forget) {
      await this.shell('pm', 'clear', APP)
      // That takes back what was granted when it was installed.
      for (const permission of ['CAMERA', 'RECORD_AUDIO', 'POST_NOTIFICATIONS']) await this.shell('pm', 'grant', APP, `android.permission.${permission}`).nothrow()
    }
    if (BEFOREHAND) await this.shell('appops', 'set', APP, 'PROJECT_MEDIA', 'allow')
    this.view = undefined
    this.sky = ''
    await this.shell('am', 'start', '-W', '-n', MAIN, ...Object.entries(settings).flatMap(([key, value]) => ['--es', key, `'${value}'`]))
    await until('the app to start', () => this.view, 60_000)
  }

  /** Back to the app from wherever the phone is. */
  async front(): Promise<void> {
    await this.shell('am', 'start', '-W', '-n', MAIN, '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER')
    await Bun.sleep(1200)
  }

  /** Something that a test does without the screens. The words are those of the desktop app's sender. */
  async say(command: string): Promise<void> {
    const number = ++this.#said
    await this.shell('am', 'broadcast', '--receiver-foreground', '-n', `${APP}/sh.contrail.phone.Puppet`, '--es', 'say', `'${command}'`, '--es', 'number', String(number))
    await until(`the phone to hear "${command}"`, () => this.#done.has(number), 20_000)
  }

  #said = 0
  readonly #done = new Set<number>()

  async waitFor(what: string, test: (view: View) => unknown, timeout = 25_000): Promise<View> {
    try {
      return await until(what, () => (this.view && test(this.view) ? this.view : null), timeout)
    } catch (error) {
      throw new Error(`${(error as Error).message}. The phone says: ${JSON.stringify(this.view)}`)
    }
  }

  scene(...scenes: View['scene'][]): Promise<View> {
    return this.waitFor(`the phone to say ${scenes.join(' or ')}`, view => scenes.includes(view.scene), 40_000)
  }

  async waitForDisplay(what: string, test: (state: State) => unknown, timeout = 60_000): Promise<State> {
    try {
      return await until(what, () => (this.display && test(this.display) ? this.display : null), timeout)
    } catch (error) {
      throw new Error(`${(error as Error).message}. The display says: ${JSON.stringify(this.display)}`)
    }
  }

  /** Everything on the screen that has words. A page on which something moves all the time gives nothing now and then. */
  async nodes(): Promise<Node[]> {
    const file = '/data/local/tmp/ui.xml'
    await this.shell('rm', '-f', file).nothrow()
    await this.shell('uiautomator', 'dump', file).nothrow()
    const tree = await $`adb ${this.device} exec-out cat ${file}`.quiet().nothrow().text()
    return [...tree.matchAll(/<node [^>]*>/g)].flatMap(([node]) => {
      const of = (name: string) => decode(new RegExp(` ${name}="([^"]*)"`).exec(node)?.[1] ?? '')
      const at = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(of('bounds'))?.slice(1).map(Number) as [number, number, number, number] | undefined
      const [text, label] = [of('text'), of('content-desc')]
      return at && (text || label) && at[2] > at[0] && at[3] > at[1] ? [{ text, label, typed: of('class') === 'android.widget.EditText', x: (at[0] + at[2]) / 2, y: (at[1] + at[3]) / 2, bounds: at }] : []
    })
  }

  async find(words: string | RegExp, timeout = 25_000): Promise<Node> {
    const fits = (said: string) => (typeof words === 'string' ? said.replaceAll('\u00a0', ' ') === words : words.test(said.replaceAll('\u00a0', ' ')))
    let last: Node[] = []
    try {
      return await until(`"${words}" on the screen`, async () => {
        const nodes = await this.nodes()
        if (nodes.length) last = nodes
        // The system says so of its own apps too, on a computer that is as slow as this.
        const wait = nodes.some(node => /isn't responding|keeps stopping/.test(node.text)) && nodes.find(node => /^(Wait|Close app)$/.test(node.text))
        if (wait) await this.shell('input', 'tap', String(Math.round(wait.x)), String(Math.round(wait.y)))
        return nodes.find(node => fits(node.text) || fits(node.label))
      }, timeout)
    } catch (error) {
      throw new Error(`${(error as Error).message}. There is: ${last.map(node => node.text || node.label).join(' | ')}`)
    }
  }

  /** Puts a finger on whatever says this. */
  async tap(words: string | RegExp, timeout?: number): Promise<void> {
    const { x, y } = await this.find(words, timeout)
    await this.shell('input', 'tap', String(Math.round(x)), String(Math.round(y)))
    await Bun.sleep(700)
  }

  async type(text: string): Promise<void> {
    await this.shell('input', 'text', text.replaceAll(' ', '%s'))
  }

  /**
   * Types into the field with this label, and looks whether it arrived. An emulator that draws one picture a second
   * loses keys while its keyboard comes up.
   */
  async typeInto(label: string, text: string): Promise<void> {
    await this.find(label)
    let tries = 0
    let gone = 0
    for (let looks = 0; looks < 40 && tries < 8; looks++) {
      const nodes = await this.nodes()
      // A page that moves shows nothing. That is no reason to type again.
      if (!nodes.length) continue
      // It is gone once what was typed has been taken, and out of sight for a moment while the keyboard comes up.
      gone = nodes.some(node => node.label === label) ? 0 : gone + 1
      if (tries > 0 && gone === 3) return
      if (gone) continue
      tries++
      // The words for a screen reader and the text are two nodes.
      const there = nodes.find(node => node.typed)?.text ?? ''
      if (there === text) return
      if (text.startsWith(there)) await this.type(text.slice(there.length))
      else await this.shell('input', 'keyevent', ...Array<string>(there.length).fill('KEYCODE_DEL'))
      await Bun.sleep(1200)
    }
    throw new Error(`"${text}" could not be typed into ${label}`)
  }

  async press(...keys: string[]): Promise<void> {
    for (const key of keys) {
      await this.shell('input', 'keyevent', `KEYCODE_${key}`)
      await Bun.sleep(400)
    }
  }

  /** Says yes to the system, which asks before anyone films the screen. The words differ from one Android to the next. With [app] it may film only that one. */
  async agreeToFilm(app?: string): Promise<void> {
    if (BEFOREHAND) return
    const before = this.view?.scene
    for (let i = 0; i < 12; i++) {
      const nodes = await this.nodes()
      const find = (words: RegExp) => nodes.find(node => words.test(node.text))
      const wanted = app ? find(new RegExp(`^${app}$`)) : undefined
      // Newer ones begin with a single app, and want to be told that it is the whole screen.
      const one = app ? undefined : find(/^(A single app|Share one app|Single app)$/i)
      const whole = app ? undefined : find(/^(Entire screen|Share entire screen)$/i)
      const go = find(/^(Start now|Start|Next|Share screen|Share app|Start recording|Allow)$/i)
      // First the list with both is opened, then the whole screen is picked from it, then the button is pressed.
      const next = wanted ?? (one ? (whole ?? one) : (go ?? whole))
      if (!next) {
        if (before === 'choosing' && this.view?.scene !== before) return
        await Bun.sleep(700)
        continue
      }
      await this.shell('input', 'tap', String(Math.round(next.x)), String(Math.round(next.y)))
      // Asking what is on the screen is work for whoever has just been tapped, and it has enough of that already.
      await Bun.sleep(2500)
      if (next === (app ? wanted : go)) return
    }
    throw new Error(`the system did not ask about the screen. There is: ${(await this.nodes()).map(node => node.text || node.label).join(' | ')}`)
  }

  async picture(name: string): Promise<PNG> {
    const bytes = Buffer.from(await $`adb ${this.device} exec-out screencap -p`.quiet().arrayBuffer())
    writeFileSync(join(this.folder, `${String(++this.#pictures).padStart(2, '0')}-${name}.png`), bytes)
    return PNG.sync.read(bytes)
  }

  /** By how many milliseconds the clock of this device is ahead of ours. */
  async clock(): Promise<number> {
    const tries = []
    for (let i = 0; i < 5; i++) {
      const before = Date.now()
      const there = Number((await this.shell('date', '+%s%3N').text()).trim())
      const after = Date.now()
      tries.push({ off: there - (before + after) / 2, took: after - before })
    }
    return tries.sort((a, b) => a.took - b.took)[0]!.off
  }

  close(): void {
    this.#log.kill()
  }
}

const decode = (text: string) => text.replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code))).replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
