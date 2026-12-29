/** The real {@link Contrail}: the Rust core for the protocol, the browser for sockets and media. */
import type {
  Approval, Caps, CastEnd, ConnectOptions, Contrail, ContrailEvents, ContrailOptions, Device, Media, Mine, MirrorOptions, Mode, Session,
  SessionEvents, ShowOptions, Status,
} from './api.ts'
import { core, loadCore, type Body, type IceServers, type LinkEvent, type Target } from './core.ts'
import { LinkDriver, refusal } from './driver.ts'
import { Emitter } from './emitter.ts'
import { ContrailError, type FailureDetails, type FailureReason } from './error.ts'
import { noConnection, originOf, relayAddress, seconds, tooBusy, turnedAway } from './network.ts'
import { positionAt } from './position.ts'
import { readRelay } from './relay.ts'
import { FileLink, MirrorLink } from './rtc.ts'
import { Kept, toBytes, toText } from './storage.ts'
import { deferred } from './wait.ts'
import { version } from '../package.json' with { type: 'json' }

/** The relay of a program that names none. */
export const HOME = 'contrail.sh'
/** The shortest public half and the secret half of a typed code. */
const SECRET_HALF = 4
/** How long to wait for the status that says who replaced a cast. */
const NAME_WAIT = 800
const URL_LIMIT = 8192
/** How long to look for a display before saying what is in the way. */
const FIND_LIMIT = 20_000
/** The same once the relay has said that the display is not there. It may be restarting. */
const OFFLINE_LIMIT = 8_000
const LOOK_UP_LIMIT = 10_000

type Ended = Extract<LinkEvent, { event: 'ended' }>

const ENDINGS: Readonly<Record<Ended['reason'], FailureReason>> = {
  'bad-code': 'bad_code', 'rate-limited': 'too_many_codes', unpaired: 'forgotten', denied: 'declined', offline: 'offline',
  relay: 'no_connection', timeout: 'timeout', busy: 'crowded', unsupported: 'out_of_date', identity: 'wrong_device', closed: 'switched_off',
}
const DENIALS: Readonly<Record<string, FailureReason>> = {
  declined: 'declined', timeout: 'no_answer', policy: 'not_allowed', wrong_number: 'too_many_numbers', expired: 'code_replaced',
}
/** What a relay means by closing a socket (PROTOCOL.md, section 5.2). */
const RELAY_CODES: Readonly<Record<number, FailureReason>> = { 4000: 'relay_refused', 4003: 'relay_refused', 4008: 'relay_busy' }
const GOODBYES: Readonly<Record<string, FailureReason>> = { expired: 'visit_over', shutdown: 'switched_off', forgotten: 'forgotten', done: 'switched_off' }

function endingOf({ reason, why = '', retryAfter }: Ended, scanned: boolean): ContrailError {
  const details: FailureDetails = { message: why ? `${reason}: ${why}` : reason, ...(retryAfter && { retryAfter }) }
  if (reason === 'bad-code' && scanned) return new ContrailError('link_changed', details)
  if (reason === 'denied') return new ContrailError(DENIALS[why] ?? 'declined', details)
  if (reason === 'closed') return new ContrailError(GOODBYES[why] ?? 'switched_off', details)
  return new ContrailError(ENDINGS[reason], details)
}

/** A link that is on its way, or waiting to ask the display to let this browser in. */
interface Opening {
  driver: LinkDriver
  scanned: boolean
}

/** A way to a display that does not need it to know us. A link can be used again, a typed code only once. */
interface Way {
  target: Target
  scanned: boolean
}

class ContrailClient extends Emitter<ContrailEvents> implements Contrail {
  readonly id: string
  readonly relay: string
  readonly #identity: Uint8Array
  readonly #app: string
  readonly #policy: RTCIceTransportPolicy
  readonly #known: Kept
  readonly #openings = new Map<string, Opening>()
  readonly #ways = new Map<string, Way>()
  readonly #sessions = new Set<ClientSession>()
  /** The displays that `discover` has told about, once it has been asked. */
  #told: Set<string> | null = null

  constructor({ relay = HOME, app = `contrail-js/${version}`, iceTransportPolicy = 'all' }: ContrailOptions, kept: Kept, identity: Uint8Array) {
    super()
    this.relay = relay
    this.#app = app
    this.#policy = iceTransportPolicy
    this.#known = kept
    this.#identity = identity
    this.id = core.deviceId(this.#identity)
    this.#known.watch(() => this.#changed())
    // Without a word, the display would keep the last picture for half a minute and wait for more.
    globalThis.addEventListener?.('pagehide', ({ persisted }) => this.#sessions.forEach(session => session.away(persisted)))
  }

  get name(): string {
    return this.#known.name
  }

  set name(name: string) {
    this.#known.name = name
    // One that was reached and has not asked yet is to ask about the new name. It is what the person compares.
    for (const { driver } of this.#openings.values()) driver.rename(this.name)
    for (const session of this.#sessions) session.rename(this.name)
  }

  get devices(): readonly Device[] {
    return this.#known.all().map(({ id, name }) => ({ id, name, known: true }))
  }

  async load(): Promise<void> {}

  async discover(): Promise<readonly Device[]> {
    this.#told ??= new Set()
    this.#tell()
    return this.devices
  }

  async pair(link: string): Promise<Device> {
    let read: { receiver: string; relay: string | null }
    try {
      read = core.readLink(link) as typeof read
    } catch (cause) {
      throw new ContrailError('bad_link', { cause })
    }
    if (read.relay === null) throw new ContrailError('needs_app')
    const way = { target: { link }, scanned: true }
    this.#ways.set(read.receiver, way)
    const known = this.#known.get(read.receiver)
    if (known) return { id: known.id, name: known.name, known: true }
    await this.#reach(read.receiver, way)
    return { id: read.receiver, name: null, known: false }
  }

  async pairCode(code: string, at = this.relay): Promise<Device> {
    const relay = readRelay(at)
    const receiver = await this.#lookUp(code, relay)
    const way = { target: { code, receiver, relay: relayAddress(relay) }, scanned: false }
    const known = this.#known.get(receiver)
    if (known) {
      // Kept in case the display has forgotten us.
      this.#ways.set(receiver, way)
      return { id: known.id, name: known.name, known: true }
    }
    await this.#reach(receiver, way)
    return { id: receiver, name: null, known: false }
  }

  async codeLength(relay = this.relay): Promise<number | null> {
    try {
      const answer = await fetch(new URL('/.well-known/contrail', originOf(readRelay(relay))), { credentials: 'omit', signal: AbortSignal.timeout(LOOK_UP_LIMIT) })
      const { codeLength } = (await answer.json()) as { codeLength?: unknown }
      return typeof codeLength === 'number' && codeLength > SECRET_HALF ? codeLength : null
    } catch {
      return null
    }
  }

  async connect(device: Device, { signal, ask = true }: ConnectOptions = {}): Promise<Session> {
    const opening = ask && this.#openings.get(device.id)
    if (opening) {
      this.#openings.delete(device.id)
      return this.#open(device, opening, signal)
    }
    const way = this.#ways.get(device.id)
    const known = this.#known.get(device.id)
    if (known) {
      this.#known.used(device.id)
      try {
        return await this.#open(device, { driver: this.#drive({ pairing: toBytes(known.pairing) }), scanned: false }, signal)
      } catch (thrown) {
        if (!(thrown instanceof ContrailError) || thrown.reason !== 'forgotten' || !way) throw thrown
        // The display does not know us any more, but its code has just been read.
        this.#known.remove(device.id)
        this.#changed()
      }
    }
    if (!ask) throw new ContrailError('forgotten')
    if (!way) throw new ContrailError(device.known ? 'forgotten' : 'link_changed')
    if (!way.scanned) this.#ways.delete(device.id)
    await this.#reach(device.id, way, signal)
    return this.connect({ ...device, known: false }, signal && { signal })
  }

  release({ id }: Device): void {
    const opening = this.#openings.get(id)
    this.#openings.delete(id)
    opening?.driver.close()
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
      driver = new LinkDriver(this.#identity, this.name, this.#app, target)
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

  /** Why the relay that a link goes over does not let it through. It need not be the one that this sender looks codes up on. */
  #noRelay({ relay, goodbye }: LinkDriver): ContrailError | Promise<ContrailError> {
    const at = relay ?? this.relay
    const reason = RELAY_CODES[goodbye ?? 0]
    return reason ? new ContrailError(reason, { relay: at }) : noConnection(at)
  }

  /** Gives up early when the relay itself says that it is out of order. One that is only slow gets all the time there is. */
  #hearRelay(driver: LinkDriver, give: (error: ContrailError) => void): void {
    const stop = driver.on('refused', async ({ relay }) => {
      stop()
      const error = await turnedAway(relay)
      if (error) give(error)
    })
  }

  /** Connects and proves that the code is right, without the display asking anyone yet. */
  #reach(id: string, { target, scanned }: Way, signal?: AbortSignal): Promise<void> {
    this.#openings.get(id)?.driver.close()
    const driver = this.#drive(target)
    const opening = { driver, scanned }
    this.#openings.set(id, opening)
    const unused = () => this.#openings.get(id) === opening && this.#openings.delete(id)
    return new Promise((resolve, reject) => {
      let reached = false
      driver.on('phase', ({ phase }) => {
        if (phase !== 'reached') return
        reached = true
        resolve()
      })
      this.#hearRelay(driver, error => {
        if (reached || !unused()) return
        driver.close()
        reject(error)
      })
      driver.on('ended', async ended => {
        const error = ended.reason === 'relay' ? await this.#noRelay(driver) : endingOf(ended, scanned)
        // A link that still works is simply used again. One that has changed never will.
        const useless = !scanned || ['link_changed', 'code_replaced'].includes(error.reason)
        if (useless) this.#ways.delete(id)
        if (!reached) {
          unused()
          reject(error)
        } else if (unused() && useless) {
          this.emit('lost', { device: id, error })
        }
      })
      signal?.addEventListener('abort', () => {
        if (unused()) driver.close()
        reject(new ContrailError('cancelled'))
      })
    })
  }

  #open(device: Device, { driver, scanned }: Opening, signal?: AbortSignal): Promise<Session> {
    return new Promise((resolve, reject) => {
      let session: ClientSession | undefined
      let away: ReturnType<typeof setTimeout> | undefined
      const give = (error: ContrailError) => {
        clearTimeout(away)
        clearTimeout(late)
        if (session) return
        driver.close()
        reject(error)
      }
      // The engine looks for a display that it knows for as long as it takes.
      let online: boolean | undefined
      const late = setTimeout(async () => give(online === undefined ? await this.#noRelay(driver) : new ContrailError(online ? 'timeout' : 'offline')), FIND_LIMIT)
      this.#hearRelay(driver, error => online === undefined && give(error))
      driver.on('presence', presence => {
        online = presence.online
        clearTimeout(away)
        if (!online && !session) away = setTimeout(() => give(new ContrailError('offline')), OFFLINE_LIMIT)
      })
      driver.on('hello', ({ body }) => {
        const named = { ...device, name: String(body['name'] ?? '') || 'The display' }
        if (session) return session.isNamed(named)
        try {
          session = new ClientSession(named, driver, this.id, this.#policy)
        } catch (cause) {
          return give(new ContrailError('browser_too_old', { cause }))
        }
        clearTimeout(away)
        clearTimeout(late)
        const made = session
        this.#sessions.add(made)
        made.on('closed', () => this.#sessions.delete(made))
        resolve(made)
      })
      driver.on('ended', async ended => {
        const error = ended.reason === 'relay' ? await this.#noRelay(driver) : endingOf(ended, scanned)
        if (session) session.over(error)
        else give(error)
      })
      signal?.addEventListener('abort', () => give(new ContrailError('cancelled')))
      if (signal?.aborted) return give(new ContrailError('cancelled'))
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
    let body: Uint8Array
    try {
      answer = await fetch(url, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(LOOK_UP_LIMIT) })
      body = new Uint8Array(await answer.arrayBuffer())
    } catch (cause) {
      throw await noConnection(relay, cause)
    }
    const result = core.codeLookupResult(answer.status, seconds(answer.headers.get('retry-after')), body) as
      { receiver?: string; error?: string; retryAfter?: number }
    if (result.receiver) return result.receiver
    if (result.error === 'no-such-code') throw new ContrailError('code_unknown', { relay })
    if (result.error === 'rate-limited') throw tooBusy(relay, answer.headers)
    throw new ContrailError(answer.status >= 500 ? 'relay_down' : 'no_connection', { relay })
  }

  #changed(): void {
    this.emit('devices', this.devices)
    this.#tell()
  }

  #tell(): void {
    for (const device of this.devices) {
      if (!this.#told || this.#told.has(device.id)) continue
      this.#told.add(device.id)
      this.emit('device', device)
    }
  }
}

/** Our own cast. `open` is when the display has agreed to it, and `up` when it can be seen. */
type Showing = { sid: string; mode: Mode; link?: MirrorLink | FileLink; open: boolean; up: boolean }

class ClientSession extends Emitter<SessionEvents> implements Session {
  device: Device
  approval: Approval = { state: 'waiting' }
  caps: Caps | null = null
  status: Status | null = null
  mine: Mine | null = null
  connection: 'up' | 'down' = 'up'
  off = false
  readonly #driver: LinkDriver
  readonly #me: string
  readonly #policy: RTCIceTransportPolicy
  readonly #let = deferred<Caps>()
  readonly #gone = deferred<never>()
  #receivedAt = 0
  #showing: Showing | null = null
  #ice: Promise<IceServers> | undefined
  #nextFile = 1
  #cancels = 0
  /** The cast that was closed here last. The display goes on naming it until it has heard of that. */
  #left: string | undefined
  /** Why it is over, once it is. */
  #closed: ContrailError | null = null

  constructor(device: Device, driver: LinkDriver, me: string, policy: RTCIceTransportPolicy) {
    super()
    this.device = device
    this.#driver = driver
    this.#me = me
    this.#policy = policy
    this.#let.promise.catch(() => {})
    this.#gone.promise.catch(() => {})
    driver.on('approval', ({ body }) => this.#approval(body))
    driver.on('caps', ({ body }) => this.#hasCaps(body as unknown as Caps))
    driver.on('status', ({ body }) => this.#hasStatus(body as unknown as Status))
    driver.on('session-closed', ({ body }) => this.#closedByDisplay(body as { sid: string; reason: string }))
    driver.on('switched-off', () => (this.off = true))
    // The engine goes on waiting for an answer, and only the relay says that nobody is there to give one.
    driver.on('presence', ({ online }) => this.approval.state !== 'accepted' && this.#connect(online ? 'up' : 'down'))
    driver.on('phase', ({ phase }) => {
      if (phase === 'reconnecting') this.#connect('down')
      if (phase === 'ready') this.#connect('up')
    })
  }

  rename(name: string): void {
    this.#driver.rename(name)
  }

  isNamed(device: Device): void {
    if (device.name === this.device.name) return
    this.device = device
    this.emit('device', device)
  }

  get position(): number {
    return positionAt(this.status, this.#receivedAt, performance.now())
  }

  async #ask(type: string, body: Body = {}): Promise<void> {
    try {
      await this.#driver.request(type, body)
    } catch (thrown) {
      throw this.#closed ?? ContrailError.from(thrown)
    }
  }

  async answer(number: string): Promise<void> {
    await this.#ask('pair.answer', { number })
  }

  async cast(media: Media, options: ShowOptions = {}): Promise<void> {
    const url = webAddress(media.url)
    const { title, poster, mime, paused } = media
    const startAt = media.startAt === undefined ? undefined : wholeTime(media.startAt)
    const showing = await this.#begin('url', { ...options, ...(title && { title }) })
    await this.#while(showing, this.#ask('media.load', { sid: showing.sid, url, title, poster, mime: mime ?? undefined, startAt, paused }))
    this.#started(showing)
  }

  async castFile(file: File | Blob, options: ShowOptions = {}): Promise<void> {
    const name = (file as File).name || 'file'
    const showing = await this.#begin('file', { title: name.slice(0, 200), ...options })
    const link = new FileLink(this.#driver, showing.sid, this.#hooks(showing), () => this.#broke(showing, new ContrailError('file_gone')))
    showing.link = link
    const id = this.#nextFile++
    link.offer(id, file)
    const load = { sid: showing.sid, file: { id, name, size: file.size }, mime: file.type || undefined, title: options.title ?? name }
    await this.#while(showing, Promise.all([link.start(this.#iceServers()), this.#ask('media.load', load)]))
    this.#started(showing)
  }

  async mirror(stream: MediaStream, options: MirrorOptions = {}): Promise<void> {
    const track = stream.getVideoTracks()[0]
    if (!track) throw new ContrailError('unexpected', { message: 'the stream to mirror has no picture in it' })
    const isOver = () => track.readyState === 'ended'
    // The browser has a button of its own that stops sharing, and it can be pressed at any moment.
    if (isOver()) throw new ContrailError('cancelled')
    const showing = await this.#begin('mirror', options)
    if (isOver()) {
      this.#close(showing)
      throw new ContrailError('cancelled')
    }
    const link = new MirrorLink(this.#driver, showing.sid, this.#hooks(showing), stream, this.caps!, options.prefer ?? 'sharp')
    showing.link = link
    track.addEventListener('ended', () => {
      const waiting = this.#failing.get(showing)
      if (waiting) waiting(new ContrailError('cancelled'))
      else if (this.#showing === showing) this.#leave(showing)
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
    await this.#ask('play')
  }

  async pause(): Promise<void> {
    if (await this.#hold(true)) return
    await this.#ask('pause')
  }

  async seek(position: number): Promise<void> {
    await this.#ask('seek', { position: wholeTime(position) })
  }

  async volume({ level, muted }: { level?: number; muted?: boolean }): Promise<void> {
    await this.#ask('volume', { level: level === undefined ? undefined : Math.round(Math.min(100, Math.max(0, level))), muted })
  }

  async stop(): Promise<void> {
    if (this.#showing) return this.#leave(this.#showing)
    await this.#ask('stop')
  }

  cancel(): void {
    this.#cancels++
    const showing = this.#showing
    if (!showing || showing.up) return
    const waiting = this.#failing.get(showing)
    if (waiting) return waiting(new ContrailError('cancelled'))
    // `#begin` closes it once the display has answered.
    this.#drop(showing)
    this.#leaves(showing)
  }

  end(): void {
    if (this.#closed) return
    this.#closed = new ContrailError('cancelled', { message: 'this session has ended' })
    const showing = this.#showing
    if (showing && showing.mode !== 'url') this.#leave(showing)
    this.#abandon(this.#closed)
    this.#driver.close()
    this.emit('closed', null)
  }

  /** The page goes, or is put aside with everything in it standing still. An address plays on, and nothing else has anywhere to come from. */
  away(persisted: boolean): void {
    const showing = this.#showing
    if (!persisted) this.end()
    else if (showing?.up && showing.mode !== 'url') this.#leave(showing)
  }

  /** The link has ended without being asked to. */
  over(error: ContrailError): void {
    if (this.#closed) return
    this.#closed = error
    if (this.approval.state !== 'accepted') this.#decide({ state: 'denied', error })
    const showing = this.#showing
    this.#abandon(error)
    if (showing?.up && showing.mode !== 'url') this.#finish({ mode: showing.mode, reason: 'error', error })
    this.emit('closed', error)
  }

  // ---------------------------------------------------------------- showing something

  async #begin(mode: Mode, { title, takeover }: ShowOptions): Promise<Showing> {
    if (this.#closed) throw this.#closed
    const cancels = this.#cancels
    const caps = await Promise.race([this.#let.promise, this.#gone.promise])
    if (cancels !== this.#cancels) throw new ContrailError('cancelled')
    if (!caps.modes.includes(mode)) throw new ContrailError('not_supported', { mode })
    // An address needs none, so whoever has switched it off can still send one.
    if (mode !== 'url' && typeof RTCPeerConnection !== 'function') throw new ContrailError('browser_too_old', { message: 'this browser has no WebRTC' })
    const before = this.#showing
    if (before) this.#drop(before)
    const showing: Showing = { sid: newSid(), mode, open: false, up: false }
    this.#showing = showing
    // Said now, because whatever becomes of the new one, the old one is over.
    if (before?.up) this.#finish({ mode: before.mode, reason: 'replaced' })
    try {
      await this.#ask('session.open', { sid: showing.sid, mode, title, takeover })
    } catch (thrown) {
      if (this.#showing === showing) this.#showing = null
      // The display has kept what was there before: an address plays on, and anything else has nothing left to show.
      if (before && before.mode !== 'url') this.#close(before)
      else if (before && this.status) this.#adopt(this.status)
      throw this.#busy(ContrailError.from(thrown), mode)
    }
    // Cancelled, or something newer was started, while the display was thinking.
    if (this.#showing !== showing) {
      this.#close(showing)
      throw new ContrailError('cancelled')
    }
    showing.open = true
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
      if (this.#showing === showing) this.#close(showing)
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

  #hooks(showing: Showing) {
    return { failed: (error: ContrailError) => this.#broke(showing, error), policy: this.#policy }
  }

  /** The media connection failed, before or after the picture was up. */
  #broke(showing: Showing, error: ContrailError): void {
    const waiting = this.#failing.get(showing)
    if (waiting) return waiting(error)
    if (this.#showing !== showing) return
    this.#close(showing)
    this.#finish({ mode: showing.mode, reason: 'error', error })
  }

  /** Ends our own cast because the person, or the end of the stream, says so. */
  #leave(showing: Showing): void {
    this.#close(showing)
    this.#finish({ mode: showing.mode, reason: 'done' })
  }

  /** Takes a cast of ours off the display. */
  #close(showing: Showing): void {
    this.#drop(showing)
    this.#leaves(showing)
    this.#driver.request('session.close', { sid: showing.sid, reason: 'done' }).catch(() => {
      // Then the display has not heard of it, and whatever it says is on is on.
      if (this.#left === showing.sid) this.#left = undefined
    })
  }

  /** From now on nothing of it is on, whatever the display still says. */
  #leaves({ sid }: Showing): void {
    this.#left = sid
    if (this.status?.session?.sid === sid) this.#hasStatus(this.status)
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

  async #iceServers(): Promise<IceServers> {
    const kept = await this.#ice
    this.#ice = undefined
    // They were fetched ahead of time, and that can be hours ago.
    const isFresh = kept && performance.now() - kept.at < (kept.ttl * 1000) / 2
    return isFresh ? kept : this.#driver.iceServers()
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

  #hasStatus(heard: Status): void {
    const { rev, volume, session } = heard
    const status: Status = session && session.sid === this.#left ? { rev, state: 'idle', volume } : heard
    this.status = status
    this.#receivedAt = performance.now()
    if (this.#showing?.open && status.session?.sid !== this.#showing.sid) this.#missed(this.#showing, status)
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

  /** Our cast is over, and we were away or in another tab when it ended (PROTOCOL.md, section 11). */
  #missed(showing: Showing, { session }: Status): void {
    const waiting = this.#failing.get(showing)
    this.#drop(showing)
    if (waiting) return waiting(new ContrailError('nothing_on', { message: 'the session is not in status' }))
    if (!session) return this.#finish({ mode: showing.mode, reason: 'ended' })
    const { id, name } = session.owner
    this.#finish({ mode: showing.mode, reason: 'replaced', ...(id !== this.#me && { by: name }) })
  }

  /** A cast from an address goes on without us, so it may be ours from before this page was loaded. */
  #adopt({ session, state }: Status): void {
    if (this.#showing || !session || session.owner.id !== this.#me || session.mode !== 'url' || state === 'ended' || state === 'error') return
    this.#showing = { sid: session.sid, mode: 'url', open: true, up: true }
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
    if (connection === 'up') this.off = false
    this.connection = connection
    this.emit('connection', connection)
  }
}

/** A display wants whole milliseconds, and players count in seconds with a point in them. */
const wholeTime = (ms: number): number => Math.max(0, Math.round(ms))

function webAddress(text: string): string {
  const not = (what: string, cause?: unknown) => new ContrailError('bad_address', { cause, message: `url has to be a whole address, such as https://example.org/film.mp4. ${what}` })
  let url: URL
  try {
    url = new URL(text)
  } catch (cause) {
    throw not(`This one is ${JSON.stringify(text)}.`, cause)
  }
  if (!/^https?:$/.test(url.protocol)) throw not(`This one starts with ${url.protocol}`)
  if (url.href.length > URL_LIMIT) throw not(`This one has ${url.href.length} characters, and ${URL_LIMIT} are the most.`)
  return url.href
}

function newSid(): string {
  return toText(crypto.getRandomValues(new Uint8Array(12))).replaceAll('+', '-').replaceAll('/', '_')
}

/** Loads the engine and everything that is kept, and resolves when the client can be used. */
export async function createContrail(options: ContrailOptions = {}, kept = new Kept(options)): Promise<Contrail> {
  if (typeof WebAssembly !== 'object') throw new ContrailError('browser_too_old', { message: 'this browser has no WebAssembly' })
  await Promise.all([loadCore(options.wasm), kept.load()])
  return new ContrailClient(options, kept, await kept.identity(core))
}
