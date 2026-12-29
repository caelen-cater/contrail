/** Starts what a cast needs, each part as its own process, the way people run it. */
import { type Subprocess, spawn } from 'bun'
import { appendFileSync, closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Screen } from './screen.ts'

export const ROOT = fileURLToPath(new URL('../../', import.meta.url))
export const WINDOWS = process.platform === 'win32'
export const TARGET = process.env['CARGO_TARGET_DIR'] ?? join(ROOT, 'target')
/** A program that Cargo has built. */
export const built = (name: string) => join(TARGET, 'debug', WINDOWS ? `${name}.exe` : name)
export const RECEIVER = process.env['CONTRAIL_RECEIVER'] ?? built('contrail-receiver')

export interface ReceiverStatus {
  id: string
  name: string
  showing: 'home' | 'cast' | 'show'
  relay: { host: string | null; online: boolean }
  pairing: { code: string | null; url: string | null }
  cast: {
    state: string
    session?: { sid: string; mode: string; owner: { id: string; name: string } }
    media?: { title?: string; mime?: string; position: number; duration?: number; seekable: boolean; live: boolean }
    volume: { level: number; muted: boolean }
    hidden?: string
    error?: { code: string; message: string }
  }
  approval: { id: string; name: string; method: string; number?: string } | null
  home: { url: string | null; problem: string | null }
}

/** Processes and folders that go away with the test. */
export function environment(all: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== undefined))
}

export class World {
  readonly folder = mkdtempSync(join(tmpdir(), 'contrail-e2e-'))
  readonly #processes: { name: string; process: Subprocess }[] = []

  /** On top of our own environment. What is undefined in `env` is taken out of it. */
  run(name: string, command: string[], env: Record<string, string | undefined> = {}): Subprocess {
    const log = openSync(join(this.folder, `${name}.log`), 'a')
    const process_ = spawn(command, { cwd: ROOT, env: environment({ ...process.env, ...env }), stdout: log, stderr: log, stdin: 'ignore' })
    closeSync(log)
    this.#processes.push({ name, process: process_ })
    return process_
  }

  /** Takes in a process that was started elsewhere, with a log of that name here. */
  keep(name: string, process: Subprocess): void {
    this.#processes.push({ name, process })
  }

  /** A line of our own in one of the logs. */
  note(name: string, text: string): void {
    appendFileSync(join(this.folder, `${name}.log`), `[test] ${text}\n`)
  }

  async close(keep: boolean): Promise<void> {
    for (const { process } of this.#processes.toReversed()) process.kill()
    await Promise.all(this.#processes.map(({ process }) => process.exited))
    if (keep) return console.log(`Logs are in ${this.folder}`)
    try {
      rmSync(this.folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    } catch (error) {
      // Windows holds on to the files of a program that is gone, and a browser takes a while to go.
      if (!WINDOWS) throw error
    }
  }

  log(name: string): string {
    return readFileSync(join(this.folder, `${name}.log`), 'utf8')
  }

  keepLogs(folder: string): void {
    mkdirSync(folder, { recursive: true })
    for (const file of readdirSync(this.folder).filter(file => file.endsWith('.log'))) copyFileSync(join(this.folder, file), join(folder, file))
  }

  /** The last lines of every log, for a test that failed. */
  logs(lines = 25): string {
    return [...new Set(this.#processes.map(({ name }) => name))].filter(name => existsSync(join(this.folder, `${name}.log`)))
      .map(name => `--- ${name}\n${readFileSync(join(this.folder, `${name}.log`), 'utf8').trimEnd().split('\n').slice(-lines).join('\n')}`)
      .join('\n')
  }

  /** The Bun relay, or the one that CONTRAIL_RELAY names, such as `https://relay.example.org`. */
  async relay(extra?: Record<string, string>): Promise<Relay> {
    const other = process.env['CONTRAIL_RELAY']
    if (other) {
      const mine = () => Promise.reject(new NotRun('this relay was not started here'))
      if (extra) return mine()
      return { origin: new URL(other).origin, host: new URL(other).origin, start: mine, stop: mine }
    }
    // Somebody else on this computer can have taken it for a connection by the time that the relay wants it.
    for (let tries = 1; ; tries++) {
      const port = await freePort()
      try {
        return await this.#startRelay({ HTTP_PORT: String(port), HTTPS_PORT: 'off', PUBLIC_HOST: `http://localhost:${port}`, ...extra }, `http://localhost:${port}`)
      } catch (error) {
        if (tries === 3) throw error
      }
    }
  }

  /** A relay as another computer sees it: an address on the network, and a certificate the relay made itself. */
  async relayOnTheNetwork(extra?: Record<string, string>): Promise<Relay> {
    if (process.env['CONTRAIL_RELAY']) throw new NotRun('this relay was not started here')
    const [plain, secure] = [await freePort(), await freePort()]
    const host = `${privateAddress()}:${secure}`
    const env = { HTTP_PORT: String(plain), HTTPS_PORT: String(secure), ...extra }
    return { ...(await this.#startRelay(env, `http://localhost:${plain}`)), origin: `https://${host}`, host }
  }

  async #startRelay(settings: Record<string, string>, origin: string): Promise<Relay> {
    const env = { DATA_DIR: join(this.folder, 'relay'), WEB_DIR: process.env['WEB_DIR'] ?? join(ROOT, 'apps/web/dist'), NODE_ENV: 'production', ...settings }
    let running: Subprocess
    const start = async () => {
      // A relay that is started again wants the port it had. That port is one the system also hands out by itself,
      // so while the relay is down another socket can hold it for a moment: the relay then says so and ends. Once
      // on GitHub that cost a whole run. Try again a few times, and write down who had the port.
      for (let tries = 1; ; tries++) {
        const relay = (running = this.run('relay', ['bun', 'relay/bun/src/main.ts'], env))
        let ended = false
        void relay.exited.then(() => { ended = true })
        const up = await until('the relay to start', async () => ended || (await fetch(`${origin}/.well-known/contrail`, { signal: AbortSignal.timeout(2000) })).ok)
        if (up === true && !ended) return
        if (tries === 6) throw new Error('the relay ends as soon as it is started')
        this.note('relay', `ended at once, try ${tries}. Its port is held by:\n${holders(new URL(origin).port)}`)
        await Bun.sleep(400 * tries)
      }
    }
    await start()
    const stop = async () => {
      running.kill()
      await running.exited
    }
    return { origin, host: new URL(origin).host, start, stop }
  }

  /** Starts coturn on this machine. Returns the relay's settings for it. */
  async turn(): Promise<Record<string, string>> {
    if (WINDOWS) throw new NotHere('coturn does not run on Windows')
    if (!Bun.which('turnserver')) throw new NotRun('coturn is not installed')
    const address = addresses().find(({ internal, address }) => !internal && !address.startsWith('127.'))?.address
    if (!address) throw new NotRun('this machine is on no network')
    const [port, secret] = [await freePort(), 'only-for-this-test-only-for-this-test']
    const config = join(this.folder, 'turn.conf')
    writeFileSync(config, [
      `listening-ip=${address}`, `relay-ip=${address}`, `listening-port=${port}`, 'min-port=49160', 'max-port=49659', 'realm=contrail', 'use-auth-secret',
      `static-auth-secret=${secret}`, 'no-tls', 'no-dtls', 'no-cli', 'fingerprint', 'log-file=stdout', 'simple-log', `pidfile=${this.folder}/turn.pid`, `userdb=${this.folder}/turndb`,
    ].join('\n'))
    this.run('turn', ['turnserver', '-c', config])
    return { TURN_URLS: `turn:${address}:${port}?transport=udp`, TURN_SECRET: secret }
  }

  /** Waits until a program has ended by itself. Gives its exit code. */
  async ended(name: string, timeout = 5000): Promise<number> {
    const { process } = this.#processes.findLast(running => running.name === name)!
    const late = Bun.sleep(timeout).then(() => { throw new Error(`${name} did not end in ${timeout / 1000} seconds`) })
    return Promise.race([process.exited, late])
  }

  /** How much memory of its own a program has, in megabytes. */
  memory(name: string): number {
    if (process.platform !== 'linux') throw new NotHere('only Linux says how much memory a program has')
    const { pid } = this.#processes.findLast(running => running.name === name)!.process
    return Number(/RssAnon:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))![1]) / 1024
  }

  /** Pulls the plug of a display. */
  unplug(name: string): Promise<void> {
    return this.#end(name, 'SIGKILL')
  }

  /** Switches a display off the proper way, so that it can say goodbye. */
  switchOff(name: string): Promise<void> {
    if (WINDOWS) throw new NotHere('Windows ends a program without a chance to say goodbye')
    return this.#end(name, 'SIGTERM')
  }

  async #end(name: string, how: 'SIGKILL' | 'SIGTERM'): Promise<void> {
    const [found] = this.#processes.filter(running => running.name === name).toReversed()
    found?.process.kill(how)
    await found?.process.exited
  }

  /** Without a `screen` the display has no window. What it would show then goes into a file. */
  async receiver(name: string, relay: Relay, settings = '', env: Record<string, string> = {}, screen?: Screen): Promise<Receiver> {
    const folder = join(this.folder, name)
    const port = await freePort()
    const config = join(this.folder, `${name}.toml`)
    writeFileSync(config, `name = ${JSON.stringify(name)}\nrelay = ${JSON.stringify(relay.host)}\nport = ${port}\n${settings}`)
    const frames = join(this.folder, `${name}.frames`)
    const command = [RECEIVER, '--display', screen ? 'window' : 'headless', '--config', config, '--state', folder]
    const more = { ...(!screen && { CONTRAIL_FRAMES_TO: frames }), RUST_LOG: 'info,contrail_receiver=debug,contrail_display=debug,contrail_media=debug', ...env }
    if (screen) screen.run(name, command, more)
    else this.run(name, command, more)
    const key = await until('the receiver to write its key', () => readFileSync(join(folder, 'api-key'), 'utf8').trim() || null)
    const receiver = new Receiver(name, `http://127.0.0.1:${port}`, key, frames)
    await until('the receiver to have a code', async () => (await receiver.status()).pairing.code)
    return receiver
  }
}

export interface Relay {
  origin: string
  host: string
  stop(): Promise<void>
  start(): Promise<void>
}

/** Why a test did not run here. It counts as a failure in CI. */
export class NotRun extends Error {}

/** Why it cannot run on this system at all. */
export class NotHere extends NotRun {}

const addresses = () => Object.values(networkInterfaces()).flatMap(entries => entries ?? []).filter(({ family }) => family === 'IPv4')

/** An address of this machine on a home or office network, Docker's included. */
export function privateAddress(): string {
  const own = addresses().find(({ address }) => /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(address))
  if (!own) throw new NotRun('this machine has no private address')
  return own.address
}

/** A receiver, seen through its local API. */
export class Receiver {
  readonly name: string
  readonly address: string
  readonly frames: string
  readonly #key: string

  constructor(name: string, address: string, key: string, frames: string) {
    this.name = name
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

  /** Covers the display with a web page for a while. 0 seconds takes it down. */
  show(url: string, durationSec: number): Promise<ReceiverStatus> {
    return this.call('POST', 'show', { url, durationSec })
  }

  /** Everybody who was let in for good. */
  async #devices(): Promise<{ id: string; name: string }[]> {
    const answer = await fetch(`${this.address}/v1/devices`, { headers: { authorization: `Bearer ${this.#key}` } })
    return ((await answer.json()) as { devices: { id: string; name: string }[] }).devices
  }

  async names(): Promise<string[]> {
    return (await this.#devices()).map(({ name }) => name)
  }

  async forgetAll(): Promise<void> {
    const devices = await this.#devices()
    if (!devices.length) throw new Error('the display knows nobody')
    for (const { id } of devices) await fetch(`${this.address}/v1/devices/${id}`, { method: 'DELETE', headers: { authorization: `Bearer ${this.#key}` } })
  }

  end(): Promise<ReceiverStatus> {
    return this.call('POST', 'session/end')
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

/** The sockets on a port, as `ss` lists them, for a log. */
function holders(port: string): string {
  if (!Bun.which('ss')) return '(no ss on this machine to ask)'
  const { stdout } = Bun.spawnSync(['ss', '-Htanp', `( sport = :${port} )`])
  return stdout.toString().trim() || '(nobody any more)'
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no port'))))
    })
  })
}

/** What a program says, line by line. */
export async function* lines(stream: Subprocess<'pipe', 'pipe', 'inherit'>['stdout']): AsyncGenerator<string> {
  let rest = ''
  for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
    const all = (rest + chunk).split('\n')
    rest = all.pop()!
    yield* all.map(line => line.trimEnd())
  }
}
