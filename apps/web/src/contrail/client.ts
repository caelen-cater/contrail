/** The real {@link Contrail}: the Rust core for the protocol, the browser for sockets and media. */
import type {
  Approval, Caps, CastEnd, Contrail, ContrailEvents, ContrailOptions, Device, Media, Mine, MirrorOptions, Mode, Session,
  SessionEvents, ShowOptions, Status,
} from './api.ts'
import { core, loadCore, type Body, type IceServers, type LinkEvent, type Target } from './core.ts'
import { LinkDriver, refusal, seconds } from './driver.ts'
import { Emitter } from './emitter.ts'
import { ContrailError, type FailureDetails, type FailureReason } from './error.ts'
import { positionAt } from './position.ts'
import { FileLink, MirrorLink } from './rtc.ts'
import { identity, KnownDisplays, ownName, setOwnName, toBytes, toText } from './storage.ts'

/** The shortest public half and the secret half of a typed code. */
const SECRET_HALF = 4
/** How long to wait for the status that says who replaced a cast. */
const NAME_WAIT = 800
const URL_LIMIT = 8192

type Ended = Extract<LinkEvent, { event: 'ended' }>

const ENDINGS: Readonly<Record<Ended['reason'], FailureReason>> = {
  'bad-code': 'bad_code', 'rate-limited': 'too_many_codes', unpaired: 'forgotten', denied: 'declined', offline: 'offline',
  relay: 'no_connection', timeout: 'timeout', busy: 'crowded', unsupported: 'out_of_date', identity: 'wrong_device', closed: 'switched_off',
}
const DENIALS: Readonly<Record<string, FailureReason>> = {
  declined: 'declined', timeout: 'no_answer', policy: 'not_allowed', wrong_number: 'too_many_numbers', expired: 'code_replaced',
}
const GOODBYES: Readonly<Record<string, FailureReason>> = { expired: 'visit_over', shutdown: 'switched_off', forgotten: 'forgotten', done: 'switched_off' }

function endingOf({ reason, why = '', retryAfter }: Ended, scanned: boolean): ContrailError {
  const details: FailureDetails = { message: why ? `${reason}: ${why}` : reason, ...(retryAfter && { retryAfter }) }
  if (reason === 'bad-code' && scanned) return new ContrailError('link_changed', details)
  if (reason === 'denied') return new ContrailError(DENIALS[why] ?? 'declined', details)
  if (reason === 'closed') return new ContrailError(GOODBYES[why] ?? 'switched_off', details)
  return new ContrailError(ENDINGS[reason], details)
}

/** The relay that served this page. Browsers only use a plain one by name on this machine. */
function relayAddress(host: string): string {
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)
  return location.protocol === 'http:' && host === location.host && !local ? location.origin : host
}

/** A link that is on its way, or waiting to ask the display to let this browser in. */
interface Opening {
  driver: LinkDriver
  scanned: boolean
}

class ContrailClient extends Emitter<ContrailEvents> implements Contrail {
  readonly id: string
  readonly relay: string
  readonly #identity: Uint8Array
  readonly #known = new KnownDisplays()
  readonly #openings = new Map<string, Opening>()
  /** Links and codes for displays that are known already, in case they have forgotten us. */
  readonly #spare = new Map<string, { target: Target; scanned: boolean }>()
  #name = ownName()

  constructor(relay: string) {
    super()
    this.relay = relay
    this.#identity = identity()
    this.id = core.deviceId(this.#identity)
    this.#known.watch(() => this.#changed())
  }

  get name(): string {
    return this.#name
  }

  set name(name: string) {
    this.#name = name.trim() || ownName()
    setOwnName(name.trim())
  }

  get devices(): readonly Device[] {
    return this.#known.all().map(({ id, name }) => ({ id, name, known: true }))
  }

  async pair(link: string): Promise<Device> {
    let read: { receiver: string; relay: string | null }
    try {
      read = core.readLink(link) as typeof read
    } catch (cause) {
      throw new ContrailError('bad_link', { cause })
    }
    if (read.relay === null) throw new ContrailError('needs_app')
    const known = this.#known.get(read.receiver)
    if (known) {
      this.#spare.set(read.receiver, { target: { link }, scanned: true })
      return { id: known.id, name: known.name, known: true }
    }
    await this.#reach(read.receiver, { link }, true)
    return { id: read.receiver, name: null, known: false }
  }

  async pairCode(code: string, relay = this.relay): Promise<Device> {
    const receiver = await this.#lookUp(code, relay)
    const target = { code, receiver, relay: relayAddress(relay) }
    const known = this.#known.get(receiver)
    if (known) {
      this.#spare.set(receiver, { target, scanned: false })
      return { id: known.id, name: known.name, known: true }
    }
    await this.#reach(receiver, target, false)
    return { id: receiver, name: null, known: false }
  }

  async codeLength(relay = this.relay): Promise<number | null> {
    try {
      const answer = await fetch(new URL('/.well-known/contrail', originOf(relay)), { credentials: 'omit' })
      const { codeLength } = (await answer.json()) as { codeLength?: unknown }
      return typeof codeLength === 'number' && codeLength > SECRET_HALF ? codeLength : null
    } catch {
      return null
    }
  }

  async connect(device: Device): Promise<Session> {
    const waiting = this.#openings.get(device.id)
    if (waiting) {
      this.#openings.delete(device.id)
      return this.#open(device, waiting)
    }
    const known = this.#known.get(device.id)
    if (!known) throw new ContrailError('forgotten')
    this.#known.used(device.id)
    try {
      return await this.#open(device, { driver: this.#drive({ pairing: toBytes(known.pairing) }), scanned: false })
    } catch (thrown) {
      const spare = this.#spare.get(device.id)
      if (!(thrown instanceof ContrailError) || thrown.reason !== 'forgotten' || !spare) throw thrown
      // The display does not know us any more, but its code has just been read.
      this.#spare.delete(device.id)
      this.#known.remove(device.id)
      this.#changed()
      await this.#reach(device.id, spare.target, spare.scanned)
      return this.connect({ ...device, known: false })
    }
  }

  async forget(device: Device): Promise<void> {
    const known = this.#known.get(device.id)
    this.#known.remove(device.id)
    this.#changed()
    if (!known) return
    const driver = this.#drive({ pairing: toBytes(known.pairing) }, false)
    driver.on('phase', ({ phase }) => phase === 'ready' && driver.forget())
    // It may be off. Then it keeps an entry that nobody has the keys for.
    setTimeout(() => driver.close(), 10_000)
  }

  #drive(target: Target, keep = true): LinkDriver {
    let driver: LinkDriver
    try {
      driver = new LinkDriver(this.#identity, this.#name, target)
    } catch (cause) {
      throw new ContrailError('unexpected', { cause })
    }
    if (keep) {
      driver.on('save', ({ receiver, name, pairing, guest }) => {
        this.#known.save({ id: receiver, name, pairing: toText(pairing), usedAt: Date.now() }, guest)
        this.#changed()
      })
      driver.on('forget', ({ receiver }) => {
        this.#known.remove(receiver)
        this.#changed()
      })
    }
    return driver
  }

  /** Connects and proves that the code is right, without the display asking anyone yet. */
  #reach(id: string, target: Target, scanned: boolean): Promise<void> {
    this.#openings.get(id)?.driver.close()
    const driver = this.#drive(target)
    const opening = { driver, scanned }
    this.#openings.set(id, opening)
    return new Promise((resolve, reject) => {
      driver.on('phase', ({ phase }) => phase === 'reached' && resolve())
      driver.on('ended', ended => {
        if (this.#openings.get(id) === opening) this.#openings.delete(id)
        reject(endingOf(ended, scanned))
      })
    })
  }

  #open(device: Device, { driver, scanned }: Opening): Promise<Session> {
    return new Promise((resolve, reject) => {
      let session: ClientSession | undefined
      driver.on('hello', ({ body }) => {
        if (session) return
        session = new ClientSession({ ...device, name: String(body['name'] ?? '') || 'The display' }, driver, this.id)
        resolve(session)
      })
      driver.on('ended', ended => {
        const error = endingOf(ended, scanned)
        if (session) session.over(error)
        else reject(error)
      })
      driver.proceed()
    })
  }

  async #lookUp(code: string, relay: string): Promise<string> {
    let url: string
    try {
      url = core.codeLookup(code, relayAddress(relay))
    } catch (cause) {
      throw new ContrailError('bad_code', { cause })
    }
    let answer: Response
    try {
      answer = await fetch(url, { cache: 'no-store', credentials: 'omit' })
    } catch (cause) {
      throw new ContrailError('no_connection', { relay, cause })
    }
    const body = new Uint8Array(await answer.arrayBuffer())
    const result = core.codeLookupResult(answer.status, seconds(answer.headers.get('retry-after')), body) as
      { receiver?: string; error?: string; retryAfter?: number }
    if (result.receiver) return result.receiver
    if (result.error === 'no-such-code') throw new ContrailError('code_unknown', { relay })
    if (result.error === 'rate-limited') throw new ContrailError('relay_busy', { relay, ...(result.retryAfter && { retryAfter: result.retryAfter }) })
    throw new ContrailError('no_connection', { relay })
  }

  #changed(): void {
    this.emit('devices', this.devices)
  }
}

function originOf(relay: string): string {
  const address = relayAddress(relay)
  if (address.includes('://')) return address
  return `${/^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(address) ? 'http' : 'https'}://${address}`
}

type Showing = { sid: string; mode: Mode; link?: MirrorLink | FileLink; up: boolean }

class ClientSession extends Emitter<SessionEvents> implements Session {
  readonly device: Device
  approval: Approval = { state: 'waiting' }
  caps: Caps | null = null
  status: Status | null = null
  mine: Mine | null = null
  connection: 'up' | 'down' = 'up'
  readonly #driver: LinkDriver
  readonly #me: string
  readonly #let = Promise.withResolvers<Caps>()
  readonly #gone = Promise.withResolvers<never>()
  #receivedAt = 0
  #showing: Showing | null = null
  #ice: Promise<IceServers> | undefined
  #nextFile = 1
  #over = false

  constructor(device: Device, driver: LinkDriver, me: string) {
    super()
    this.device = device
    this.#driver = driver
    this.#me = me
    this.#let.promise.catch(() => {})
    this.#gone.promise.catch(() => {})
    driver.on('approval', ({ body }) => this.#approval(body))
    driver.on('caps', ({ body }) => this.#hasCaps(body as unknown as Caps))
    driver.on('status', ({ body }) => this.#hasStatus(body as unknown as Status))
    driver.on('session-closed', ({ body }) => this.#closedByDisplay(body as { sid: string; reason: string }))
    driver.on('phase', ({ phase }) => {
      if (phase === 'reconnecting') this.#connect('down')
      if (phase === 'ready') this.#connect('up')
    })
  }

  get position(): number {
    return positionAt(this.status, this.#receivedAt, performance.now())
  }

  async answer(number: string): Promise<void> {
    await this.#driver.request('pair.answer', { number })
  }

  async cast(media: Media, options: ShowOptions = {}): Promise<void> {
    const url = webAddress(media.url)
    const { title, poster, mime, startAt, paused } = media
    const showing = await this.#begin('url', { ...options, ...(title && { title }) })
    await this.#while(showing, this.#driver.request('media.load', { sid: showing.sid, url, title, poster, mime: mime ?? undefined, startAt, paused }))
    this.#started(showing)
  }

  async castFile(file: File, options: ShowOptions = {}): Promise<void> {
    const showing = await this.#begin('file', { title: file.name.slice(0, 200), ...options })
    const link = new FileLink(this.#driver, showing.sid, { failed: error => this.#broke(showing, error) }, () => this.#broke(showing, new ContrailError('file_gone')))
    showing.link = link
    const id = this.#nextFile++
    link.offer(id, file)
    const name = file.name || 'file'
    const load = { sid: showing.sid, file: { id, name, size: file.size }, mime: file.type || undefined, title: options.title ?? name }
    await this.#while(showing, Promise.all([link.start(this.#iceServers()), this.#driver.request('media.load', load)]))
    this.#started(showing)
  }

  async mirror(stream: MediaStream, options: MirrorOptions = {}): Promise<void> {
    const caps = await Promise.race([this.#let.promise, this.#gone.promise])
    const showing = await this.#begin('mirror', options)
    const link = new MirrorLink(this.#driver, showing.sid, { failed: error => this.#broke(showing, error) }, stream, caps, options.prefer ?? 'sharp')
    showing.link = link
    stream.getVideoTracks()[0]?.addEventListener('ended', () => {
      if (this.#showing === showing) this.#leave(showing)
    })
    const visible = new Promise<void>(resolve => {
      const stop = this.on('status', status => {
        if (this.#showing !== showing) stop()
        else if (status.session?.sid === showing.sid && status.state === 'playing') {
          stop()
          resolve()
        }
      })
    })
    await this.#while(showing, Promise.all([link.start(this.#iceServers()), visible]))
    this.#started(showing)
  }

  async play(): Promise<void> {
    if (await this.#hold(false)) return
    await this.#driver.request('play')
  }

  async pause(): Promise<void> {
    if (await this.#hold(true)) return
    await this.#driver.request('pause')
  }

  async seek(position: number): Promise<void> {
    await this.#driver.request('seek', { position: Math.max(0, Math.round(position)) })
  }

  async volume({ level, muted }: { level?: number; muted?: boolean }): Promise<void> {
    await this.#driver.request('volume', { level: level === undefined ? undefined : Math.round(Math.min(100, Math.max(0, level))), muted })
  }

  async stop(): Promise<void> {
    if (this.#showing) return this.#leave(this.#showing)
    await this.#driver.request('stop')
  }

  end(): void {
    if (this.#over) return
    this.#over = true
    const showing = this.#showing
    if (showing && showing.mode !== 'url') this.#leave(showing)
    this.#abandon(new ContrailError('cancelled'))
    this.#driver.close()
    this.emit('closed', null)
  }

  /** The link has ended without being asked to. */
  over(error: ContrailError): void {
    if (this.#over) return
    this.#over = true
    if (this.approval.state !== 'accepted') this.#decide({ state: 'denied', error })
    const showing = this.#showing
    this.#abandon(error)
    if (showing?.up && showing.mode !== 'url') this.#finish({ mode: showing.mode, reason: 'error', error })
    this.emit('closed', error)
  }

  // ---------------------------------------------------------------- showing something

  async #begin(mode: Mode, { title, takeover }: ShowOptions): Promise<Showing> {
    const caps = await Promise.race([this.#let.promise, this.#gone.promise])
    if (!caps.modes.includes(mode)) throw new ContrailError('not_supported', { mode })
    if (this.#showing) this.#drop(this.#showing)
    const showing: Showing = { sid: newSid(), mode, up: false }
    this.#showing = showing
    try {
      await this.#driver.request('session.open', { sid: showing.sid, mode, title, takeover })
    } catch (thrown) {
      if (this.#showing === showing) this.#showing = null
      throw this.#busy(ContrailError.from(thrown), mode)
    }
    // Something newer was started while the display was thinking.
    if (this.#showing !== showing) throw new ContrailError('cancelled')
    return showing
  }

  /** Waits for a start to finish, or for whatever makes it pointless. */
  async #while<T>(showing: Showing, work: Promise<T>): Promise<T> {
    const failed = new Promise<never>((_, reject) => {
      this.#failing.set(showing, reject)
    })
    try {
      return await Promise.race([work, failed, this.#gone.promise])
    } catch (thrown) {
      const error = ContrailError.from(thrown)
      if (this.#showing === showing) {
        this.#drop(showing)
        this.#driver.request('session.close', { sid: showing.sid, reason: 'done' }).catch(() => {})
      }
      throw this.#busy(error, showing.mode)
    } finally {
      this.#failing.delete(showing)
    }
  }

  readonly #failing = new Map<Showing, (error: ContrailError) => void>()

  #started(showing: Showing): void {
    if (this.#showing !== showing) throw new ContrailError('cancelled')
    showing.up = true
    this.#own({ sid: showing.sid, mode: showing.mode, held: false })
  }

  #busy(error: ContrailError, mode: Mode): ContrailError {
    if (error.reason === 'not_supported') return new ContrailError('not_supported', { ...error.details, mode })
    const session = this.status?.session
    if (error.reason !== 'busy' || !session) return error
    return new ContrailError('busy', { ...error.details, owner: error.details.owner ?? session.owner.name, sid: session.sid })
  }

  /** The media connection failed, before or after the picture was up. */
  #broke(showing: Showing, error: ContrailError): void {
    const waiting = this.#failing.get(showing)
    if (waiting) return waiting(error)
    if (this.#showing !== showing) return
    this.#drop(showing)
    this.#driver.request('session.close', { sid: showing.sid, reason: 'done' }).catch(() => {})
    this.#finish({ mode: showing.mode, reason: 'error', error })
  }

  /** Ends our own cast because the person, or the end of the stream, says so. */
  #leave(showing: Showing): void {
    this.#drop(showing)
    this.#driver.request('session.close', { sid: showing.sid, reason: 'done' }).catch(() => {})
    this.#finish({ mode: showing.mode, reason: 'done' })
  }

  #drop(showing: Showing): void {
    showing.link?.stop()
    if (this.#showing === showing) this.#showing = null
  }

  #abandon(error: ContrailError): void {
    this.#showing?.link?.stop()
    this.#showing = null
    this.#let.reject(error)
    this.#gone.reject(error)
  }

  async #hold(held: boolean): Promise<boolean> {
    const link = this.#showing?.link
    if (!(link instanceof MirrorLink) || !this.mine) return false
    await link.hold(held)
    this.#own({ ...this.mine, held })
    return true
  }

  #iceServers(): Promise<IceServers> {
    const servers = this.#ice ?? this.#driver.iceServers()
    this.#ice = undefined
    return servers
  }

  // ---------------------------------------------------------------- what the display says

  #approval(body: Body): void {
    const { state, method, timeout, remember } = body as { state: string; method?: string; timeout?: number; remember?: boolean }
    if (state === 'accepted') this.#decide({ state: 'accepted', remembered: remember === true })
    // A refusal ends the link as well, which says why.
    else if (state === 'denied') return
    else if (method === 'screen' || method === 'number') this.#decide({ state: 'asking', method, until: performance.now() + (timeout ?? 60) * 1000 })
    else this.#decide({ state: 'waiting' })
  }

  #hasCaps(caps: Caps): void {
    this.caps = caps
    this.emit('caps', caps)
    this.#let.resolve(caps)
    // Ready for the moment somebody taps, so that the picture is up sooner.
    if (!this.#ice && caps.modes.some(mode => mode !== 'url')) this.#ice = this.#driver.iceServers()
  }

  #hasStatus(status: Status): void {
    this.status = status
    this.#receivedAt = performance.now()
    this.#adopt(status)
    this.emit('status', status)
    const showing = this.#showing
    if (!showing || status.session?.sid !== showing.sid || status.state !== 'error') return
    const error = refusal((status.error ?? {}) as Body)
    const reason = error.reason === 'no_path' && showing.up ? new ContrailError('connection_lost', error.details) : error
    const waiting = this.#failing.get(showing)
    this.#drop(showing)
    if (waiting) waiting(reason)
    else this.#finish({ mode: showing.mode, reason: 'error', error: reason })
  }

  /** A cast from an address goes on without us, so it may be ours from before this page was loaded. */
  #adopt({ session, state }: Status): void {
    if (this.#showing || !session || session.owner.id !== this.#me || session.mode !== 'url' || state === 'ended' || state === 'error') return
    this.#showing = { sid: session.sid, mode: 'url', up: true }
    this.#own({ sid: session.sid, mode: 'url', held: false })
  }

  #closedByDisplay({ sid, reason }: { sid: string; reason: string }): void {
    const showing = this.#showing
    if (showing?.sid !== sid) return
    const waiting = this.#failing.get(showing)
    this.#drop(showing)
    if (waiting) return waiting(new ContrailError(reason === 'timeout' ? 'no_path' : 'nothing_on', { message: `session closed: ${reason}` }))
    const known = ['ended', 'replaced', 'stopped', 'timeout', 'receiver'] as const
    const why = known.find(name => name === reason) ?? 'error'
    if (why !== 'replaced') return this.#finish({ mode: showing.mode, reason: why, ...(why === 'error' && { error: new ContrailError('unexpected') }) })
    this.#own(null)
    void this.#replacedBy().then(by => this.emit('end', { mode: showing.mode, reason: 'replaced', ...(by && { by }) }))
  }

  /** The next status says who shows something now. */
  #replacedBy(): Promise<string | undefined> {
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer)
        stop()
        const owner = this.status?.session?.owner
        resolve(owner && owner.id !== this.#me ? owner.name : undefined)
      }
      const timer = setTimeout(done, NAME_WAIT)
      const stop = this.on('status', ({ session }) => session && session.owner.id !== this.#me && done())
    })
  }

  #finish(end: CastEnd): void {
    this.#own(null)
    this.emit('end', end)
  }

  #own(mine: Mine | null): void {
    if (mine === null && this.mine === null) return
    this.mine = mine
    this.emit('mine', mine)
  }

  #decide(approval: Approval): void {
    this.approval = approval
    this.emit('approval', approval)
  }

  #connect(connection: 'up' | 'down'): void {
    if (connection === this.connection) return
    this.connection = connection
    this.emit('connection', connection)
  }
}

function webAddress(text: string): string {
  let url: URL
  try {
    url = new URL(text)
  } catch (cause) {
    throw new ContrailError('bad_address', { cause })
  }
  if (!/^https?:$/.test(url.protocol) || url.href.length > URL_LIMIT) throw new ContrailError('bad_address')
  return url.href
}

function newSid(): string {
  return toText(crypto.getRandomValues(new Uint8Array(12))).replaceAll('+', '-').replaceAll('/', '_')
}

export async function createContrail({ relay = location.host }: ContrailOptions = {}): Promise<Contrail> {
  if (typeof WebAssembly !== 'object' || typeof RTCPeerConnection !== 'function') throw new ContrailError('browser_too_old')
  await loadCore()
  return new ContrailClient(relay)
}
