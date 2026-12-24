/** Starts what a cast needs, each part as its own process, the way people run it. */
import { type Subprocess, spawn } from 'bun'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const ROOT = new URL('../../', import.meta.url).pathname
const TARGET = process.env['CARGO_TARGET_DIR'] ?? join(ROOT, 'target')
const RECEIVER = process.env['CONTRAIL_RECEIVER'] ?? join(TARGET, 'debug/contrail-receiver')

export interface ReceiverStatus {
  id: string
  name: string
  showing: 'home' | 'cast' | 'show'
  relay: { host: string | null; online: boolean }
  pairing: { code: string | null; url: string | null }
  cast: {
    state: string
    session?: { sid: string; mode: string; owner: { id: string; name: string } }
    media?: { title?: string; position: number; duration?: number; seekable: boolean; live: boolean }
    volume: { level: number; muted: boolean }
    error?: { code: string; message: string }
  }
  approval: { id: string; name: string; method: string; number?: string } | null
}

/** Processes and folders that go away with the test. */
export class World {
  readonly folder = mkdtempSync(join(tmpdir(), 'contrail-e2e-'))
  readonly #processes: { name: string; process: Subprocess }[] = []

  run(name: string, command: string[], env: Record<string, string> = {}): Subprocess {
    const log = Bun.file(join(this.folder, `${name}.log`))
    const process_ = spawn(command, { cwd: ROOT, env: { ...process.env, ...env } as Record<string, string>, stdout: log, stderr: log, stdin: 'ignore' })
    this.#processes.push({ name, process: process_ })
    return process_
  }

  async close(keep: boolean): Promise<void> {
    for (const { process } of this.#processes.toReversed()) process.kill()
    await Promise.all(this.#processes.map(({ process }) => process.exited))
    if (keep) console.log(`Logs are in ${this.folder}`)
    else rmSync(this.folder, { recursive: true, force: true })
  }

  /** The last lines of every log, for a test that failed. */
  logs(lines = 25): string {
    return this.#processes
      .map(({ name }) => `--- ${name}\n${readFileSync(join(this.folder, `${name}.log`), 'utf8').trimEnd().split('\n').slice(-lines).join('\n')}`)
      .join('\n')
  }

  async relay(extra: Record<string, string> = {}): Promise<Relay> {
    const port = await freePort()
    const env = {
      HTTP_PORT: String(port), HTTPS_PORT: 'off', PUBLIC_HOST: `http://localhost:${port}`, DATA_DIR: join(this.folder, 'relay'),
      WEB_DIR: process.env['WEB_DIR'] ?? join(ROOT, 'apps/web/dist'), NODE_ENV: 'production', ...extra,
    }
    this.run('relay', ['bun', 'relay/bun/src/main.ts'], env)
    const origin = `http://localhost:${port}`
    await until('the relay to start', async () => (await fetch(`${origin}/.well-known/contrail`)).ok)
    return { origin, host: `localhost:${port}` }
  }

  async receiver(name: string, relay: Relay, settings = ''): Promise<Receiver> {
    const folder = join(this.folder, name)
    const port = await freePort()
    const config = join(this.folder, `${name}.toml`)
    writeFileSync(config, `name = ${JSON.stringify(name)}\nrelay = ${JSON.stringify(relay.host)}\nport = ${port}\n${settings}`)
    const frames = join(this.folder, `${name}.frames`)
    this.run(name, [RECEIVER, '--display', 'headless', '--config', config, '--state', folder], { CONTRAIL_FRAMES_TO: frames, RUST_LOG: 'info,contrail_receiver=debug' })
    const key = await until('the receiver to write its key', () => readFileSync(join(folder, 'api-key'), 'utf8').trim() || null)
    const receiver = new Receiver(`http://127.0.0.1:${port}`, key, frames)
    await until('the receiver to have a code', async () => (await receiver.status()).pairing.code)
    return receiver
  }
}

export interface Relay {
  origin: string
  host: string
}

/** A receiver, seen through its local API. */
export class Receiver {
  readonly address: string
  readonly frames: string
  readonly #key: string

  constructor(address: string, key: string, frames: string) {
    this.address = address
    this.#key = key
    this.frames = frames
  }

  async call(method: string, path: string, body?: unknown): Promise<ReceiverStatus> {
    const answer = await fetch(`${this.address}/v1/${path}`, {
      method,
      headers: { authorization: `Bearer ${this.#key}` },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
    if (!answer.ok) throw new Error(`${method} ${path}: ${answer.status} ${await answer.text()}`)
    return (await answer.json()) as ReceiverStatus
  }

  status(): Promise<ReceiverStatus> {
    return this.call('GET', 'status')
  }

  /** Says yes to whoever is asking. */
  async approve(): Promise<void> {
    const approval = await until('someone to ask', async () => (await this.status()).approval)
    await this.call('POST', 'approval', { id: approval.id, allow: true })
  }

  async waitFor(what: string, test: (status: ReceiverStatus) => boolean, timeout?: number): Promise<ReceiverStatus> {
    let last: ReceiverStatus | undefined
    try {
      return await until(what, async () => test((last = await this.status())) && last, timeout)
    } catch (error) {
      throw new Error(`${(error as Error).message}. The receiver says: ${JSON.stringify(last)}`)
    }
  }
}

export async function until<T>(what: string, test: () => T | Promise<T>, timeout = 15_000): Promise<NonNullable<Exclude<T, false | 0 | ''>>> {
  const end = performance.now() + timeout
  let last: unknown
  while (performance.now() < end) {
    try {
      const result = await test()
      if (result) return result as NonNullable<Exclude<T, false | 0 | ''>>
    } catch (error) {
      last = error
    }
    await Bun.sleep(50)
  }
  throw new Error(`Waited ${timeout / 1000} seconds for ${what}${last ? ` (${last})` : ''}`)
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no port'))))
    })
  })
}
