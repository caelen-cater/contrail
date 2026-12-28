/** A computer that sends: the sender of the desktop app without its window, `examples/send.rs`. */
import { spawn, type Subprocess } from 'bun'
import { closeSync, openSync } from 'node:fs'
import { join } from 'node:path'
import type { View } from '../../apps/desktop/ui/src/bridge.ts'
import { built, type Relay, ROOT, until, type World } from './world.ts'

const PROGRAM = process.env['CONTRAIL_SEND'] ?? built('examples/send')

export class Desk {
  view: View | undefined
  /** Every scene there was, in order. */
  readonly scenes: string[] = []
  readonly #process: Subprocess<'pipe', 'pipe', number>

  private constructor(process_: Subprocess<'pipe', 'pipe', number>) {
    this.#process = process_
    void this.#listen()
  }

  /** `through` are words in front of the program, such as those that put it on another network. */
  static async start(world: World, name: string, relay: Relay, env: Record<string, string> = {}, through: string[] = []): Promise<Desk> {
    const log = openSync(join(world.folder, `${name}.log`), 'a')
    const process_ = spawn([...through, PROGRAM, join(world.folder, name), relay.host], {
      cwd: ROOT, stdin: 'pipe', stdout: 'pipe', stderr: log,
      env: { ...process.env, RUST_LOG: 'info,contrail_sender=debug,contrail_media=debug', CONTRAIL_SHARE_PATTERN: '1', ...env } as Record<string, string>,
    })
    closeSync(log)
    world.keep(name, process_)
    const desk = new Desk(process_)
    await until('the sender to start', () => desk.view)
    return desk
  }

  async #listen(): Promise<void> {
    let rest = ''
    for await (const chunk of this.#process.stdout.pipeThrough(new TextDecoderStream())) {
      const lines = (rest + chunk).split('\n')
      rest = lines.pop()!
      for (const line of lines) {
        this.view = JSON.parse(line) as View
        if (this.scenes.at(-1) !== this.view.scene) this.scenes.push(this.view.scene)
      }
    }
  }

  say(command: string): void {
    this.#process.stdin.write(`${command}\n`)
    void this.#process.stdin.flush()
  }

  async waitFor(what: string, test: (view: View) => boolean, timeout?: number): Promise<View> {
    try {
      return await until(what, () => this.view && test(this.view) && this.view, timeout)
    } catch (error) {
      throw new Error(`${(error as Error).message}. The window says: ${JSON.stringify(this.view)}`)
    }
  }

  scene(...scenes: View['scene'][]): Promise<View> {
    return this.waitFor(`the window to say ${scenes.join(' or ')}`, view => scenes.includes(view.scene))
  }
}

