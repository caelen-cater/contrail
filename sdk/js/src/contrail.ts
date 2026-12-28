/** The {@link Contrail} that pages make: small, and there at once. The rest, WebAssembly included, loads when something first needs it. */
import type { ConnectOptions, Contrail as Client, ContrailEvents, ContrailOptions, Device } from './api.ts'
import { Emitter } from './emitter.ts'
import { ContrailError } from './error.ts'
import { readRelay } from './relay.ts'
import { Kept } from './storage.ts'
import { within } from './wait.ts'

/** Slow phones on slow networks still make it. A network that swallows everything does not. */
const LOAD_LIMIT = 45_000

class LazyContrail extends Emitter<ContrailEvents> implements Client {
  readonly relay: string
  readonly #options: ContrailOptions
  readonly #kept: Kept
  #client: Client | null = null
  #loading: Promise<Client> | null = null

  constructor(options: ContrailOptions = {}) {
    super()
    this.relay = readRelay(options.relay || 'contrail.sh')
    this.#options = { ...options, relay: this.relay }
    this.#kept = new Kept(options)
    // Once the client is there, it hears of this first and passes it on.
    this.#kept.watch(() => this.#client ?? this.emit('devices', this.devices))
  }

  get id(): string | null {
    return this.#client?.id ?? null
  }

  get name(): string {
    return this.#kept.name
  }

  set name(name: string) {
    this.#kept.name = name
  }

  get devices(): readonly Device[] {
    return this.#kept.all().map(({ id, name }) => ({ id, name, known: true }))
  }

  async load(): Promise<void> {
    await this.#ready()
  }

  #ready(): Promise<Client> {
    this.#loading ??= this.#start()
    this.#loading.catch(() => (this.#loading = null))
    return this.#loading
  }

  async #start(): Promise<Client> {
    try {
      const loading = import('./client.ts').then(({ createContrail }) => createContrail(this.#options, this.#kept))
      const client = await within(loading, LOAD_LIMIT, () => new ContrailError('page_broken', { message: 'it takes too long to load' }))
      for (const event of ['device', 'devices', 'lost'] as const) client.on(event, value => this.emit(event, value as never))
      return (this.#client = client)
    } catch (thrown) {
      throw thrown instanceof ContrailError ? thrown : new ContrailError('page_broken', { message: 'the rest of the library did not load', cause: thrown })
    }
  }

  async discover(): Promise<readonly Device[]> {
    return (await this.#ready()).discover()
  }

  async pair(link: string): Promise<Device> {
    return (await this.#ready()).pair(link)
  }

  async pairCode(code: string, relay?: string): Promise<Device> {
    return (await this.#ready()).pairCode(code, relay)
  }

  async codeLength(relay?: string): Promise<number | null> {
    return (await this.#ready()).codeLength(relay)
  }

  async connect(device: Device, options?: ConnectOptions) {
    return (await this.#ready()).connect(device, options)
  }

  release(device: Device): void {
    this.#client?.release(device)
  }

  async forget(device: Device): Promise<void> {
    return (await this.#ready()).forget(device)
  }
}

/** A sender. One is enough for a page. */
export interface Contrail extends Client {}
export const Contrail: new (options?: ContrailOptions) => Contrail = LazyContrail
