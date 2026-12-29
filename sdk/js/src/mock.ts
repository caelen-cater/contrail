/**
 * A Contrail that talks to nobody: a make-believe display with the timing of a
 * real one. `?mock=<scenario>` picks what happens, `&pace=0.2` makes it five times
 * as fast. Any {@link FailureReason} is a scenario too, and goes wrong where it would
 * in real life. It is not part of production builds.
 */
import type {
  Approval, Caps, CastEnd, ConnectOptions, Contrail, ContrailEvents, Device, Media, Mine, MirrorOptions, Mode, PlayState, Session,
  SessionEvents, ShowOptions, Status,
} from './api.ts'
import type { Capture, CaptureSupport } from './capture.ts'
import { Emitter } from './emitter.ts'
import { ContrailError, type FailureReason } from './error.ts'
import { positionAt } from './position.ts'
import { deferred } from './wait.ts'

export interface Scenario {
  /** The display knows this browser. */
  known?: boolean
  /** The display has forgotten this browser meanwhile. */
  forgot?: boolean
  /** Names of displays in the list on the start page. */
  devices?: string[]
  codeLength?: number | null
  /** How the display decides about someone new. The number is always 47. */
  ask?: 'nobody' | 'screen' | 'number' | 'queue'
  /** What is on the display already, and whose it is. */
  on?: 'their film' | 'their screen' | 'my film' | 'my stream' | 'my picture'
  /** What happens a few seconds after something of ours is up. */
  then?: 'covered' | 'dark' | 'drop' | 'gone' | 'off' | 'replaced' | 'stopped' | 'receiver' | 'idle too long'
  /** What this browser can capture. */
  can?: Partial<CaptureSupport>
  /** What the person picks in the browser's window. */
  picks?: Capture['surface'] | 'nothing'
  sound?: boolean
  caps?: Partial<Caps>
  fail?: FailureReason
}

export const SCENARIOS: Readonly<Record<string, Scenario>> = {
  first: { ask: 'screen' },
  open: { ask: 'nobody' },
  number: { ask: 'number' },
  queue: { ask: 'queue' },
  known: { known: true },
  'known-once': { known: true, forgot: true, ask: 'screen' },
  'known-off': { known: true, fail: 'offline' },
  start: { devices: ['Kitchen TV', 'Meeting room 2', 'Door display'] },
  empty: {},
  'long-names': { devices: ['The projector in the big hall on the second floor by the stairs', 'Donaudampfschifffahrtsgesellschaftskapitänskajüte', 'شاشة المطبخ'], on: 'their film' },
  unsure: { codeLength: null },
  monitor: { ask: 'nobody', picks: 'monitor' },
  tab: { ask: 'nobody', picks: 'browser', sound: true },
  busy: { known: true, on: 'their film' },
  'busy-screen': { known: true, on: 'their screen' },
  'busy-late': { ask: 'nobody', on: 'their film' },
  playing: { known: true, on: 'my film' },
  live: { known: true, on: 'my stream' },
  picture: { known: true, on: 'my picture' },
  covered: { ask: 'nobody', then: 'covered' },
  dark: { ask: 'nobody', then: 'dark' },
  drop: { ask: 'nobody', then: 'drop' },
  gone: { ask: 'nobody', then: 'gone' },
  off: { ask: 'nobody', then: 'off' },
  replaced: { ask: 'nobody', then: 'replaced' },
  stopped: { ask: 'nobody', then: 'stopped' },
  receiver: { ask: 'nobody', then: 'receiver' },
  unchanged: { ask: 'nobody', then: 'idle too long' },
  phone: { ask: 'nobody', can: { screen: false } },
  'no-tabs': { ask: 'nobody', can: { tab: false } },
  http: { ask: 'nobody', can: { secure: false, screen: false, camera: false } },
  'links-only': { known: true, caps: { modes: ['url'] } },
  cancel: { ask: 'nobody', picks: 'nothing' },
}

type Stage = 'load' | 'find' | 'code' | 'capture' | 'join' | 'ask' | 'show' | 'later'

const STAGES: Readonly<Record<FailureReason, Stage>> = {
  page_broken: 'load', browser_too_old: 'load',
  bad_link: 'find', link_changed: 'find', needs_app: 'find', offline: 'find', no_connection: 'find', relay_down: 'find', relay_busy: 'find',
  relay_refused: 'find', timeout: 'find', wrong_device: 'find', out_of_date: 'find',
  bad_code: 'code', code_unknown: 'code', too_many_codes: 'code',
  insecure_page: 'capture', no_screen_capture: 'capture', cancelled: 'capture', screen_blocked_by_system: 'capture',
  screen_blocked: 'capture', screen_failed: 'capture', camera_blocked: 'capture', camera_missing: 'capture', camera_in_use: 'capture',
  forgotten: 'join', crowded: 'join', unexpected: 'join',
  declined: 'ask', no_answer: 'ask', not_allowed: 'ask', wrong_number: 'ask', too_many_numbers: 'ask', code_replaced: 'ask',
  busy: 'show', not_supported: 'show', nothing_on: 'show', bad_address: 'show', load_failed: 'show', format: 'show', protected: 'show',
  file_gone: 'show', no_path: 'show', network_blocked: 'show',
  connection_lost: 'later', visit_over: 'later', switched_off: 'later',
}

/** The scenario with this name, or one that fails for this reason. */
export function scenario(name: string): Scenario {
  const found = SCENARIOS[name]
  if (found) return found
  if (name in STAGES) {
    const fail = name as FailureReason
    return { ask: ['wrong_number', 'too_many_numbers'].includes(fail) ? 'number' : STAGES[fail] === 'ask' ? 'screen' : 'nobody', fail }
  }
  throw new Error(`There is no mock scenario "${name}". Try one of: ${[...Object.keys(SCENARIOS), ...Object.keys(STAGES)].join(', ')}`)
}

const DISPLAY = 'mfrggzdfmztwq2lknnwg'
const ME = { id: 'nbswy3dpeb3w64tmmqqq', name: 'Chrome on Mac' }
const SAM = { id: 'orsxg5bamfrggzdfmztw', name: 'Sam' }
/** What the make-believe display shows: `K7 4M9X`. */
const CODE = 'K74M9X'
export const NUMBER = '47'

const FILM = { title: 'Big Buck Bunny', mime: 'video/mp4', duration: 596_000, position: 83_000, live: false, seekable: true }
/** What a display says about a picture that comes live from somebody's computer. */
const SCREEN = { position: 0, live: true, seekable: false }
const CAPS: Caps = {
  modes: ['url', 'mirror', 'file'], volume: true, audio: ['opus'], screen: { width: 1920, height: 1080 },
  video: [{ codec: 'h264', width: 1920, height: 1080, fps: 30 }],
  mime: ['video/mp4', 'application/vnd.apple.mpegurl', 'audio/mpeg', 'image/png', 'image/jpeg'],
}

class Clock {
  readonly #pace: number
  constructor(pace: number) {
    this.#pace = pace
  }
  wait(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms * this.#pace))
  }
}

/** The display: one status that everybody sees, and a player that plays nothing. */
class FakeDisplay extends Emitter<{ status: Status }> {
  status: Status = { rev: 0, state: 'idle', volume: { level: 40, muted: false } }
  at = performance.now()
  #ending: ReturnType<typeof setTimeout> | undefined

  set(change: { [K in keyof Status]?: Status[K] | undefined }): void {
    const next = { ...this.status, position: undefined, ...change, rev: this.status.rev + 1 }
    this.status = Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined)) as unknown as Status
    this.at = performance.now()
    clearTimeout(this.#ending)
    const { media, state } = this.status
    if (state === 'playing' && media?.duration) this.#ending = setTimeout(() => this.#end(), media.duration - media.position)
    this.emit('status', this.status)
  }

  get position(): number {
    return positionAt(this.status, this.at, performance.now())
  }

  go(state: PlayState, position = this.position): void {
    this.set({ state, ...(this.status.media && { media: { ...this.status.media, position } }) })
  }

  clear(): void {
    this.set({ state: 'idle', session: undefined, media: undefined, error: undefined, hidden: undefined })
  }

  #end(): void {
    this.go('ended')
    this.#ending = setTimeout(() => this.clear(), 3000)
  }
}

export class MockContrail extends Emitter<ContrailEvents> implements Contrail {
  readonly id = ME.id
  readonly relay = 'contrail.sh'
  name = ME.name
  devices: readonly Device[]
  readonly #scenario: Scenario
  readonly #clock: Clock
  readonly #display = new FakeDisplay()
  /** What goes wrong on the way to a display goes wrong at once with a link, and later with a code. */
  #typed = false

  constructor(scenario: Scenario = SCENARIOS['first']!, pace = 1) {
    super()
    this.#scenario = scenario
    this.#clock = new Clock(pace)
    const names = scenario.devices ?? (scenario.known ? ['Kitchen TV'] : [])
    this.devices = names.map((name, at) => ({ id: at === 0 ? DISPLAY : `${'abcdefgh'[at]}${DISPLAY.slice(1)}`, name, known: true }))
    if (scenario.on) this.#alreadyOn(scenario.on)
  }

  async load(): Promise<void> {}

  async discover(): Promise<readonly Device[]> {
    for (const device of this.devices) this.emit('device', device)
    return this.devices
  }

  async pair(link: string): Promise<Device> {
    await this.#clock.wait(550)
    this.#failAt('find')
    const id = /\/c\/([a-z2-7]{20})/.exec(link)?.[1]
    if (!id || !/[#&]k=[\w-]{22}/.test(link)) throw new ContrailError('bad_link')
    return this.#device(id)
  }

  async pairCode(typed: string): Promise<Device> {
    // As the real client reads a code: with or without the gap or the hyphen that the display shows, in either case.
    const code = typed.normalize('NFKC').toUpperCase().replace(/[\s\p{Pd}._]/gu, '')
    await this.#clock.wait(700)
    this.#failAt('code')
    if (!code.startsWith(CODE.slice(0, -4))) throw new ContrailError('code_unknown', { relay: this.relay })
    if (code !== CODE) throw new ContrailError('bad_code')
    this.#typed = true
    return this.#device(DISPLAY)
  }

  async codeLength(): Promise<number | null> {
    await this.#clock.wait(150)
    return this.#scenario.codeLength === undefined ? CODE.length : this.#scenario.codeLength
  }

  async connect(device: Device, { signal, ask = true }: ConnectOptions = {}): Promise<Session> {
    await this.#clock.wait(350)
    // The real client gives a display that it knows some time to come back.
    if (device.known && failing(this.#scenario, 'find')) await this.#clock.wait(8000)
    if (signal?.aborted) throw new ContrailError('cancelled')
    if (this.#typed || device.known) this.#failAt('find')
    this.#failAt('join')
    if (this.#scenario.forgot && !ask) {
      await this.forget(device)
      throw new ContrailError('forgotten')
    }
    const session = new MockSession({ ...device, name: device.name ?? 'Kitchen TV' }, this, this.#scenario, this.#clock, this.#display)
    void session.askIn()
    return session
  }

  release(): void {}

  /** Someone else shares something, whatever is on. */
  sam(what: 'screen' | 'film'): void {
    this.#display.set({ state: 'playing', session: { sid: `sams-${what}`, mode: what === 'screen' ? 'mirror' : 'url', owner: SAM }, media: what === 'film' ? FILM : SCREEN })
  }

  async forget(device: Device): Promise<void> {
    this.devices = this.devices.filter(({ id }) => id !== device.id)
    this.emit('devices', this.devices)
  }

  remember(device: Device): void {
    this.devices = [{ ...device, known: true }, ...this.devices.filter(({ id }) => id !== device.id)]
    this.emit('devices', this.devices)
  }

  #device(id: string): Device {
    return this.devices.find(device => device.id === id) ?? { id, name: null, known: false }
  }

  #failAt(stage: Stage): void {
    if (failing(this.#scenario, stage)) throw failure(this.#scenario.fail!)
  }

  #alreadyOn(what: NonNullable<Scenario['on']>): void {
    const theirs = what.startsWith('their')
    const owner = theirs ? SAM : ME
    const mode = what === 'their screen' ? 'mirror' : 'url'
    const media = {
      'their film': FILM,
      'my film': FILM,
      'their screen': SCREEN,
      'my stream': { title: 'Harbour camera', mime: 'application/vnd.apple.mpegurl', position: 0, live: true, seekable: false },
      'my picture': { title: 'Floor plan', mime: 'image/png', position: 0, live: false, seekable: false },
    }[what]
    this.#display.set({ state: 'playing', session: { sid: 'already-on-1', mode, owner }, media })
    // Sam uses the remote as well, so that following the status can be seen to work.
    if (what === 'their film') {
      void this.#clock.wait(9000).then(() => this.#display.status.state === 'playing' && this.#display.go('paused'))
      void this.#clock.wait(15_000).then(() => this.#display.status.state === 'paused' && this.#display.go('playing'))
    }
  }
}

class MockSession extends Emitter<SessionEvents> implements Session {
  readonly device: Device
  approval: Approval = { state: 'waiting' }
  caps: Caps | null = null
  status: Status | null = null
  mine: Mine | null = null
  connection: 'up' | 'down' = 'up'
  off = false
  readonly #owner: MockContrail
  readonly #scenario: Scenario
  readonly #clock: Clock
  readonly #display: FakeDisplay
  readonly #let = deferred<void>()
  readonly #gone = deferred<never>()
  #cancelled = deferred<never>()
  #over = false
  #wrongNumbers = 0
  #forgetStatus = () => {}

  constructor(device: Device, owner: MockContrail, scenario: Scenario, clock: Clock, display: FakeDisplay) {
    super()
    this.device = device
    this.#owner = owner
    this.#scenario = scenario
    this.#clock = clock
    this.#display = display
    this.#let.promise.catch(() => {})
    this.#gone.promise.catch(() => {})
    this.#cancelled.promise.catch(() => {})
  }

  get position(): number {
    return positionAt(this.status, this.#display.at, performance.now())
  }

  async askIn(): Promise<void> {
    const ask = this.device.known ? 'nobody' : this.#scenario.ask ?? 'screen'
    await this.#clock.wait(120)
    if (ask === 'queue') {
      this.#decide({ state: 'waiting' })
      await this.#clock.wait(3500)
    }
    if (this.#over) return
    if (ask === 'nobody') return this.#accept(this.device.known)
    this.#decide({ state: 'asking', method: ask === 'number' ? 'number' : 'screen', until: performance.now() + 60_000 })
    if (ask === 'number') return
    await this.#clock.wait(4000)
    if (this.#over) return
    if (failing(this.#scenario, 'ask')) return this.#deny(this.#scenario.fail!)
    this.#accept(true)
  }

  async answer(number: string): Promise<void> {
    await this.#clock.wait(300)
    if (this.#over || this.approval.state !== 'asking') return
    if (number === NUMBER && !failing(this.#scenario, 'ask')) return this.#accept(true)
    if (this.#scenario.fail === 'too_many_numbers' || ++this.#wrongNumbers === 3) return this.#deny('too_many_numbers')
    throw new ContrailError('wrong_number')
  }

  cast(media: Media, options: ShowOptions = {}): Promise<void> {
    return this.#show('url', options, () => this.#load({ mime: guessType(media.url), ...media }))
  }

  castFile(file: File | Blob, options: ShowOptions = {}): Promise<void> {
    return this.#show('file', options, async () => {
      // As a display does with notes: it agrees to show a file, and then finds that it cannot.
      if (file.type.startsWith('text/')) throw new ContrailError('format')
      await this.#load({ url: '', mime: file.type, title: options.title ?? ((file as File).name || 'file') })
    })
  }

  mirror(stream: MediaStream, options: MirrorOptions = {}): Promise<void> {
    stream.getVideoTracks()[0]?.addEventListener('ended', () => this.mine?.mode === 'mirror' && this.#finish({ mode: 'mirror', reason: 'done' }))
    return this.#show('mirror', options, async () => {
      await this.#clock.wait(500)
      if (this.#display.status.session) this.#display.go('playing')
    })
  }

  async play(): Promise<void> {
    if (this.mine?.mode === 'mirror') return this.#own({ ...this.mine, held: false })
    await this.#remote(() => this.#display.go('playing'), true)
  }

  async pause(): Promise<void> {
    if (this.mine?.mode === 'mirror') return this.#own({ ...this.mine, held: true })
    await this.#remote(() => this.#display.go('paused'), true)
  }

  seek(position: number): Promise<void> {
    return this.#remote(() => this.#display.go(this.#display.status.state, position), true)
  }

  volume(change: { level?: number; muted?: boolean }): Promise<void> {
    return this.#remote(() => this.#display.set({ volume: { ...this.#display.status.volume, ...change }, ...this.#still() }))
  }

  async stop(): Promise<void> {
    await this.#clock.wait(60)
    if (this.mine) this.#finish({ mode: this.mine.mode, reason: 'done' })
    this.#display.clear()
  }

  cancel(): void {
    this.#cancelled.reject(new ContrailError('cancelled'))
    this.#cancelled = deferred()
    this.#cancelled.promise.catch(() => {})
  }

  end(): void {
    if (this.#over) return
    this.#over = true
    this.#forgetStatus()
    if (this.mine && this.mine.mode !== 'url') this.#display.clear()
    this.#leave(new ContrailError('cancelled'))
    this.emit('closed', null)
  }

  async #show(mode: Mode, options: ShowOptions, start: () => Promise<void>): Promise<void> {
    await Promise.race([this.#let.promise, this.#gone.promise])
    await this.#clock.wait(150)
    if (failing(this.#scenario, 'show') && this.#scenario.fail !== 'load_failed') {
      if (this.#scenario.fail === 'no_path') await this.#clock.wait(3000)
      throw failure(this.#scenario.fail!, mode)
    }
    const caps = this.caps!
    if (!caps.modes.includes(mode)) throw new ContrailError('not_supported', { mode })
    const { session, state } = this.#display.status
    const running = session && session.owner.id !== ME.id && !['ended', 'error'].includes(state)
    if (running && options.takeover !== session.sid) throw new ContrailError('busy', { owner: session.owner.name, sid: session.sid })
    if (this.mine) {
      this.#finish({ mode: this.mine.mode, reason: 'replaced' })
      await this.#clock.wait(60)
    }
    const sid = `mock-${Math.random().toString(36).slice(2, 12)}`
    this.#display.set({ state: 'connecting', session: { sid, mode, owner: ME }, media: undefined, error: undefined, hidden: undefined })
    try {
      await Promise.race([start(), this.#gone.promise, this.#cancelled.promise])
    } catch (thrown) {
      if (this.#display.status.session?.sid === sid) this.#display.clear()
      throw thrown
    }
    this.#own({ sid, mode, held: false })
    void this.#whatNext(sid)
  }

  async #load(media: Media): Promise<void> {
    const picture = media.mime?.startsWith('image/')
    const live = media.mime === 'application/vnd.apple.mpegurl'
    this.#display.set({
      state: 'loading',
      media: {
        ...(media.title && { title: media.title }), ...(media.mime && { mime: media.mime }),
        ...(!picture && !live && { duration: FILM.duration }),
        position: picture || live ? 0 : media.startAt ?? 0, live, seekable: !picture && !live,
      },
    })
    void this.#clock.wait(1200).then(() => {
      if (this.#display.status.state !== 'loading') return
      if (this.#scenario.fail === 'load_failed') return this.#break('load_failed')
      this.#display.go('playing')
    })
  }

  async #whatNext(sid: string): Promise<void> {
    await this.#clock.wait(3500)
    if (this.mine?.sid !== sid) return
    const mode = this.mine.mode
    if (this.#scenario.fail === 'connection_lost') return this.#break('connection_lost')
    if (failing(this.#scenario, 'later')) return this.#close(failure(this.#scenario.fail!))
    switch (this.#scenario.then) {
      case 'covered':
        this.#display.set({ hidden: 'page', ...this.#still() })
        await this.#clock.wait(6000)
        return this.#display.set({ hidden: undefined, ...this.#still() })
      case 'dark':
        return this.#display.set({ hidden: 'display_off', ...this.#still() })
      case 'drop':
        this.#connect('down')
        await this.#clock.wait(5000)
        return this.#connect('up')
      case 'gone':
        return this.#connect('down')
      case 'off':
        this.off = true
        return this.#connect('down')
      case 'replaced':
        this.#display.set({ state: 'playing', session: { sid: 'sams-turn-1', mode: 'url', owner: SAM }, media: FILM })
        return this.#finish({ mode, reason: 'replaced', by: SAM.name })
      // A real display says so to whose cast it was first, and then to everybody that nothing is on.
      case 'stopped':
      case 'receiver':
        this.#finish({ mode, reason: this.#scenario.then })
        await this.#clock.wait(20)
        return this.#display.clear()
      case 'idle too long':
        this.#finish({ mode, reason: 'timeout' })
        await this.#clock.wait(20)
        return this.#display.clear()
    }
  }

  /** The media as it is at this moment, for a status that is about something else. */
  #still(): Partial<Status> {
    const { media } = this.#display.status
    return media ? { media: { ...media, position: this.#display.position } } : {}
  }

  async #remote(act: () => void, player = false): Promise<void> {
    await this.#clock.wait(110)
    if (!this.#display.status.session) throw new ContrailError('nothing_on')
    if (player && this.#display.status.session.mode === 'mirror') throw new ContrailError('not_supported')
    act()
  }

  #break(reason: 'load_failed' | 'connection_lost'): void {
    const mode = this.mine?.mode ?? 'url'
    this.#display.set({ state: 'error', error: { code: reason === 'load_failed' ? reason : 'rtc_failed', message: reason } })
    this.#finish({ mode, reason: 'error', error: failure(reason) })
    void this.#clock.wait(10_000).then(() => this.#display.status.state === 'error' && this.#display.clear())
  }

  #accept(remembered: boolean): void {
    this.#decide({ state: 'accepted', remembered })
    if (remembered) this.#owner.remember(this.device)
    this.caps = { ...CAPS, ...this.#scenario.caps }
    this.emit('caps', this.caps)
    const follow = (status: Status) => {
      this.status = status
      const { session } = status
      // Something from an address goes on without us, so it may be ours from before.
      if (!this.mine && session?.sid === 'already-on-1' && session.owner.id === ME.id) this.#own({ sid: session.sid, mode: 'url', held: false })
      this.emit('status', status)
    }
    follow(this.#display.status)
    this.#forgetStatus = this.#display.on('status', follow)
    this.#let.resolve()
  }

  #deny(reason: FailureReason): void {
    const error = failure(reason)
    this.#over = true
    this.#leave(error)
    this.#decide({ state: 'denied', error })
    this.emit('closed', error)
  }

  #close(error: ContrailError): void {
    this.#over = true
    this.#forgetStatus()
    this.#leave(error)
    this.emit('closed', error)
  }

  #leave(error: ContrailError): void {
    this.#let.reject(error)
    this.#gone.reject(error)
  }

  #finish(end: CastEnd): void {
    this.#own(null)
    this.emit('end', end)
    if (end.mode === 'mirror' && end.reason === 'done' && this.#display.status.session?.owner.id === ME.id) this.#display.clear()
  }

  #decide(approval: Approval): void {
    this.approval = approval
    this.emit('approval', approval)
  }

  #own(mine: Mine | null): void {
    this.mine = mine
    this.emit('mine', mine)
  }

  #connect(connection: 'up' | 'down'): void {
    if (connection === 'up') this.off = false
    this.connection = connection
    this.emit('connection', connection)
  }
}

const failing = (scenario: Scenario, stage: Stage): boolean => scenario.fail !== undefined && STAGES[scenario.fail] === stage

function failure(reason: FailureReason, mode: Mode = 'mirror'): ContrailError {
  return new ContrailError(reason, {
    ...(reason === 'too_many_codes' && { retryAfter: 840 }),
    ...(reason === 'relay_busy' && { retryAfter: 30 }),
    ...(reason === 'busy' && { owner: SAM.name, sid: 'already-on-1' }),
    ...(reason === 'not_supported' && { mode }),
  })
}

function guessType(url: string): string {
  if (/\.m3u8\b/i.test(url)) return 'application/vnd.apple.mpegurl'
  if (/\.(png|jpe?g|webp)\b/i.test(url)) return 'image/png'
  return 'video/mp4'
}

/** Loads like the real client does, WebAssembly and all. */
export async function createMock(name: string, pace = 1): Promise<Contrail> {
  const chosen = scenario(name)
  await new Clock(pace).wait(250)
  if (failing(chosen, 'load')) throw failure(chosen.fail!)
  return new MockContrail(chosen, pace)
}

/** The browser's side of the mock: a picker nobody sees, and a window with something in it. */
export function mockCapture(name: string, pace = 1): { can: CaptureSupport; captureScreen(): Promise<Capture>; captureCamera(): Promise<Capture> } {
  const { can, picks = 'window', sound = false, fail } = scenario(name)
  const clock = new Clock(pace)
  const failsHere = fail !== undefined && STAGES[fail] === 'capture'
  const secure = fail !== 'insecure_page'
  const screen = secure && fail !== 'no_screen_capture' && !fail?.startsWith('camera')
  const support = { secure, screen, tab: screen, camera: secure, ...can }
  const pick = async (surface: Capture['surface']): Promise<Capture> => {
    await clock.wait(fail === 'screen_blocked' ? 50 : 1400)
    if (failsHere) throw failure(fail)
    if (picks === 'nothing') throw new ContrailError('cancelled')
    return { stream: paintedStream(surface === 'camera' ? 'camera' : 'slides', sound), surface }
  }
  return { can: support, captureScreen: () => pick(picks === 'nothing' ? 'window' : picks), captureCamera: () => pick('camera') }
}

/** A picture that moves: a slide with a clock, or a desk seen from above. */
function paintedStream(what: 'slides' | 'camera', sound: boolean): MediaStream {
  const canvas = Object.assign(document.createElement('canvas'), { width: 1280, height: 720 })
  const ctx = canvas.getContext('2d')!
  const paint = () => (what === 'slides' ? paintSlide : paintDesk)(ctx, new Date())
  paint()
  const stream = canvas.captureStream(4)
  if (sound) stream.addTrack(new AudioContext().createMediaStreamDestination().stream.getAudioTracks()[0]!)
  const timer = setInterval(() => {
    if (stream.getVideoTracks()[0]?.readyState === 'ended') return clearInterval(timer)
    paint()
  }, 250)
  return stream
}

function paintSlide(ctx: CanvasRenderingContext2D, now: Date): void {
  ctx.fillStyle = '#f6f3ec'
  ctx.fillRect(0, 0, 1280, 720)
  ctx.fillStyle = '#1f2a37'
  ctx.font = '700 64px "Mona Sans", sans-serif'
  ctx.fillText('Spring programme', 88, 150)
  const bars = [0.42, 0.61, 0.55, 0.78, 0.7, 0.92]
  bars.forEach((height, at) => {
    ctx.fillStyle = at === 5 ? '#2f6f62' : '#a9bdb5'
    ctx.fillRect(88 + at * 118, 600 - height * 360, 84, height * 360)
  })
  ctx.fillStyle = '#1f2a37'
  ctx.font = '430 30px "Mona Sans", sans-serif'
  const lines = ['Six evenings, one a month', 'Room for forty people', 'Tickets from February']
  lines.forEach((line, at) => ctx.fillText(line, 860, 290 + at * 62))
  ctx.fillStyle = '#7b8794'
  ctx.fillText(now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }), 860, 600)
}

function paintDesk(ctx: CanvasRenderingContext2D, now: Date): void {
  ctx.fillStyle = '#6d4c36'
  ctx.fillRect(0, 0, 1280, 720)
  ctx.fillStyle = '#7d5a42'
  for (let y = 0; y < 720; y += 90) ctx.fillRect(0, y, 1280, 44)
  ctx.save()
  ctx.translate(560, 360)
  ctx.rotate(-0.12 + Math.sin(now.getTime() / 900) * 0.01)
  ctx.fillStyle = '#f4efe4'
  ctx.fillRect(-300, -210, 600, 420)
  ctx.strokeStyle = '#3c5a78'
  ctx.lineWidth = 6
  ctx.strokeRect(-240, -150, 270, 200)
  ctx.strokeRect(60, -150, 180, 90)
  ctx.beginPath()
  ctx.arc(150, 80, 70, 0, Math.PI * 2)
  ctx.stroke()
  ctx.restore()
  ctx.fillStyle = '#e8e2d8'
  ctx.beginPath()
  ctx.arc(1060, 210, 92, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#3a2417'
  ctx.beginPath()
  ctx.arc(1060, 210, 70, 0, Math.PI * 2)
  ctx.fill()
}
