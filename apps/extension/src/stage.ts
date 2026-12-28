/**
 * Holds the cast: the connection to the display, what is captured, and where things stand. It runs where nothing
 * closes it by the way, and popups come and go in front of it.
 */
import { Contrail, ContrailError, type Contrail as Client, type ContrailStorage, type Device, type Media as Address, type Session, type ShowOptions, type Status } from '@contrail/sdk'
import { Caster, type OwnCast, type View } from '@contrail/sdk/src/button/caster.ts'
import { captureScreen, release, type Capture } from '@contrail/sdk/src/capture.ts'
import { Emitter } from '@contrail/sdk/src/emitter.ts'
import { positionAt } from '@contrail/sdk/src/position.ts'
import { deferred } from '@contrail/sdk/src/wait.ts'
import { readSite, writeSite } from './settings.ts'
import type { News, Order, Shown, Trouble, What } from './shown.ts'

type Media = What & { kind: 'media' }

/** What the stage needs from the browser around it. */
export interface Host {
  readonly storage: ContrailStorage
  readonly visits: ContrailStorage
  /** The picture and the sound of a tab. */
  tab(tabId: number): Promise<MediaStream>
  /** The browser opens its picker only for a click here. */
  readonly needsClick: boolean
  /** Something is on a display, or nothing is any more. */
  mark(name: string | null): void
  /** Where the player on the page is now. */
  place(what: Media): Promise<number | null>
  /** Stops the player on the page, or puts it back to a position. */
  player(what: Media, position: number | null): void
}

interface Live {
  readonly stream: MediaStream
  readonly surface: 'tab' | 'window' | 'monitor' | 'unknown'
  /** Plays the sound of the tab here, which capturing it has taken away. */
  readonly speaker: Speaker | null
}

const CAST = 'contrail.cast'
/** The player whose film that is. Tabs lose their numbers when the browser closes, so it is not kept for longer. */
const LENT = 'contrail.lent'
/** Tabs go without it. */
const PICKER = { first: 'monitor' } as const
/** How long to look for a cast from before the browser was closed. */
const RESUME_LIMIT = 6000
const PICTURE_EVERY = 1000
const PICTURE_WIDTH = 480
const SURFACES: Readonly<Record<Capture['surface'], Live['surface']>> = { browser: 'tab', window: 'window', monitor: 'monitor', camera: 'unknown', unknown: 'unknown' }

export class Stage extends Emitter<{ news: News }> {
  readonly #host: Host
  readonly #make: (relay: string) => Client
  #client: Client
  #caster!: Caster
  #what: What | null = null
  #live: Live | null = null
  #choosing: 'choosing' | 'choose' | null = null
  #clicked = deferred<Capture>()
  /** When the last status came. */
  #at = Date.now()
  #codeLength: number | null = null
  #own: { sid: string | null; device: Device | null } = { sid: null, device: null }
  #resuming = false
  #watchers = 0
  #camera: ReturnType<typeof setInterval> | undefined

  private constructor(host: Host, make: (relay: string) => Client, relay: string) {
    super()
    this.#host = host
    this.#make = make
    this.#client = make(relay)
  }

  static async open(host: Host, app: string): Promise<Stage> {
    const stage = new Stage(host, relay => new Contrail({ relay, storage: host.storage, visitStorage: host.visits, app }), await readSite())
    return stage.#begin()
  }

  /** With another sender than the real one, for tests and pictures. */
  static with(host: Host, client: Client): Promise<Stage> {
    return new Stage(host, () => client, client.relay).#begin()
  }

  async #begin(): Promise<this> {
    this.#host.mark(null)
    await this.#use(this.#client)
    await this.findAgain()
    return this
  }

  static async hasLeftOne(storage: ContrailStorage): Promise<boolean> {
    return JSON.parse((await storage.get(CAST)) ?? '[]').length > 0
  }

  /** Takes on a cast that some other document has left on a display. */
  async findAgain(): Promise<void> {
    if (this.isBusy) return
    const [cast, lent] = await Promise.all([this.#host.storage.get(CAST), this.#host.visits.get(LENT)])
    const [sid, id] = JSON.parse(cast ?? '[]') as string[]
    const [of, what] = JSON.parse(lent ?? '[]') as [string?, Media?]
    const device = this.#client.devices.find(device => device.id === id)
    if (sid && device) this.#resume(sid, device, of === sid && what ? what : null)
  }

  async #use(client: Client): Promise<void> {
    this.#client = client
    const own: OwnCast = this.#ownCast()
    const caster = (this.#caster = new Caster(() => this.#client, () => this.#content(), own))
    caster.on('view', view => {
      if (view.scene !== 'connecting') this.#choosing = null
      if (view.scene === 'remote') this.#host.mark(view.device?.name ?? null)
      else if (view.scene === 'pick' || view.scene === 'trouble') this.#host.mark(null)
      this.#tell()
      this.#film()
    })
    caster.on('status', () => (this.#at = Date.now()))
    caster.on('failure', () => {
      // Nobody has asked for that cast. It is simply over.
      if (this.#resuming) this.#settle()
    })
    client.on('devices', () => this.#tell())
    // Reads the list and the keys, which are not there at once.
    await client.load().catch(() => {}) // Whatever is done next says so.
    void client.codeLength().then(length => {
      if (client !== this.#client) return
      this.#codeLength = length
      this.#tell()
    })
  }

  // ---------------------------------------------------------------- a cast that outlives this

  /** Kept, because a film goes on when the browser is closed. */
  #ownCast(): OwnCast {
    const stage = this
    return {
      get sid() {
        return stage.#resuming ? stage.#own.sid : null
      },
      set sid(sid) {
        const device = stage.#caster.session?.device ?? null
        stage.#own = { sid, device }
        // A live picture ends with this document, so there is nothing to come back to.
        const lasts = sid && device && stage.#what?.kind === 'media'
        void stage.#host.storage.set(CAST, JSON.stringify(lasts ? [sid, device.id] : []))
      },
    }
  }

  #resume(sid: string, device: Device, what: Media | null): void {
    this.#resuming = true
    this.#own = { sid, device }
    const late = setTimeout(() => this.#resuming && this.#settle(), RESUME_LIMIT)
    void this.#caster.pick(device).then(() => {
      clearTimeout(late)
      if (this.#caster.view.scene === 'remote') {
        this.#resuming = false
        this.#what = what
        if (what) this.#lend(this.#caster.session!, what)
      }
      this.#tell()
    })
  }

  #settle(): void {
    this.#resuming = false
    void this.#host.storage.set(CAST, '[]')
    this.#caster.cancel()
  }

  // ---------------------------------------------------------------- what is sent

  #content(): Address | ((session: Session, options: ShowOptions) => Promise<void>) {
    if (this.#resuming) throw new ContrailError('nothing_on')
    return (session, options) => this.#send(session, options)
  }

  async #send(session: Session, options: ShowOptions): Promise<void> {
    const what = this.#what
    if (!what) throw new ContrailError('nothing_on')
    if (what.kind === 'media') {
      const at = await this.#host.place(what)
      const { url, title, poster } = what
      await session.cast({ url, title, ...(poster && { poster }), ...(at && { startAt: Math.round(at) }) }, options)
      this.#host.player(what, null)
      this.#release()
      return this.#lend(session, what)
    }
    // The question about replacing somebody's cast has to come before the browser's own: the popup that shows it goes away with that.
    const theirs = someoneElses(session.status, this.#client.id)
    if (theirs && theirs.sid !== options.takeover) throw new ContrailError('busy', { owner: theirs.owner.name, sid: theirs.sid })
    // A tab can only be captured once. Anything else stays on until the next thing is there.
    if (what.kind === 'tab') this.#release()
    const live = await this.#capture(what, session)
    if (this.#caster.session !== session) return this.#stop(live)
    this.#release()
    this.#live = live
    // A pause of a live picture is made here, and no status tells of it.
    // Until this one is up, an end is that of what was there before.
    let isUp = false
    const over = [session.on('end', () => isUp && done()), session.on('closed', () => done()), session.on('mine', () => this.#tell())]
    const done = () => {
      over.splice(0).forEach(stop => stop())
      if (this.#live === live) this.#release()
    }
    try {
      await session.mirror(live.stream, { ...options, ...(what.kind === 'tab' && { title: what.title }), prefer: what.kind === 'tab' && what.moves ? 'smooth' : 'sharp' })
      isUp = true
    } catch (thrown) {
      done()
      throw thrown
    }
  }

  /** The page's own player goes on where the display was, once the film is not there any more. */
  #lend(session: Session, what: Media): void {
    const sid = session.mine?.sid
    if (!what.player || !sid) return
    void this.#host.visits.set(LENT, JSON.stringify([sid, what]))
    let last: { status: Status; at: number } | null = null
    const hear = (status: Status) => {
      if (status.session?.sid !== sid) return last && back() // Something else from here has taken its place.
      if (status.media) last = { status, at: performance.now() }
    }
    const back = (isOver = false) => {
      stops.forEach(stop => stop())
      void this.#host.visits.set(LENT, '[]')
      if (last && !isOver) this.#host.player(what, positionAt(last.status, last.at, performance.now()))
    }
    const stops = [
      session.on('status', hear),
      session.on('end', ({ reason }) => back(reason === 'ended')),
      session.on('closed', error => error && back()),
    ]
    const { status } = session
    if (status?.media) hear({ ...status, media: { ...status.media, position: session.position } })
  }

  async #capture(what: What & { kind: 'tab' | 'screen' }, session: Session): Promise<Live> {
    if (what.kind === 'tab') {
      const stream = await this.#host.tab(what.tabId)
      return { stream, surface: 'tab', speaker: stream.getAudioTracks().length ? new Speaker(stream) : null }
    }
    this.#choosing = this.#host.needsClick ? 'choose' : 'choosing'
    this.#clicked = deferred()
    this.#tell()
    try {
      const left = deferred<never>()
      const stop = this.#caster.on('view', ({ scene }) => scene !== 'connecting' && left.reject(new ContrailError('cancelled')))
      left.promise.catch(() => {})
      try {
        const { stream, surface } = this.#host.needsClick ? await Promise.race([this.#clicked.promise, left.promise]) : await captureScreen(PICKER)
        return { stream, surface: SURFACES[surface], speaker: null }
      } finally {
        stop()
      }
    } catch (thrown) {
      // Closing the picker is a way of saying never mind.
      if (ContrailError.from(thrown).reason === 'cancelled' && !session.mine) this.#caster.cancel()
      throw thrown
    } finally {
      this.#choosing = null
    }
  }

  #release(): void {
    const live = this.#live
    this.#live = null
    if (live) this.#stop(live)
    this.#film()
  }

  #stop({ stream, speaker }: Live): void {
    release(stream)
    speaker?.close()
  }

  // ---------------------------------------------------------------- what people ask for

  /** `choose` has to be called straight from the click. */
  obey(order: Order): void {
    const caster = this.#caster
    if ('what' in order) this.#what = order.what
    switch (order.do) {
      case 'type': return void caster.type(order.code)
      case 'open': return void caster.open(order.link)
      case 'pick': {
        const device = this.#client.devices.find(({ id }) => id === order.id)
        return device && void caster.pick(device)
      }
      case 'change': return void caster.change()
      case 'answer': return void caster.answer(order.number)
      case 'take over': return void caster.takeOver()
      case 'choose': return void captureScreen(PICKER).then(this.#clicked.resolve, this.#clicked.reject)
      case 'cancel':
        this.#resuming = false
        return caster.cancel()
      case 'retry': return caster.retry()
      case 'play': return caster.play()
      case 'pause': return caster.pause()
      case 'seek': return caster.seek(order.position)
      case 'volume': return caster.volume(order)
      case 'stop': return caster.stop()
      case 'here':
        this.#live?.speaker?.play(order.on)
        return this.#tell()
      case 'forget': {
        const device = this.#client.devices.find(({ id }) => id === order.id)
        return device && void this.#client.forget(device)
      }
      case 'rename':
        if (order.name.trim()) this.#client.name = order.name
        return this.#tell()
      case 'site': return void this.#move(order.host)
    }
  }

  async #move(host: string): Promise<void> {
    await writeSite(host)
    this.#caster.cancel()
    await this.#use(this.#make(host))
    this.#tell()
  }

  // ---------------------------------------------------------------- what people see

  /** Whether ending this document would end something, or nobody has finished asking. */
  get isBusy(): boolean {
    return this.#resuming || this.#caster.isBusy
  }

  get shown(): Shown {
    const view = this.#caster.view
    const { session } = this.#caster
    const live = this.#live
    return {
      scene: sceneOf(view, this.#choosing, this.#resuming),
      what: this.#what,
      device: view.device,
      checking: view.checking,
      codeError: view.codeError && plainly(view.codeError),
      until: view.approval?.state === 'asking' ? Date.now() + view.approval.until - performance.now() : null,
      inside: view.approval?.state === 'accepted',
      numberWrong: view.numberWrong,
      replace: view.replace,
      status: view.status,
      position: session?.position ?? 0,
      at: Date.now(),
      hasVolume: view.hasVolume,
      connection: view.connection,
      error: view.error && plainly(view.error),
      note: view.note,
      live: live && {
        surface: surfaceOf(live),
        held: session?.mine?.held ?? false,
        sound: live.stream.getAudioTracks().length > 0,
        here: live.speaker && live.speaker.isOn,
        inWindow: this.#host.needsClick,
      },
      known: this.#client.devices,
      me: this.#client.name,
      site: this.#client.relay,
      codeLength: this.#codeLength,
    }
  }

  #tell(): void {
    this.emit('news', { shown: this.shown })
  }

  /** Somebody looks. Returns how to say that they have stopped. */
  watch(): () => void {
    this.#watchers++
    this.#film()
    return () => {
      this.#watchers--
      // A message has been read, and whoever comes back wants to try again.
      const { scene, note } = this.#caster.view
      if (!this.#watchers && (scene === 'trouble' || (note && scene === 'pick'))) this.#caster.cancel()
      this.#film()
    }
  }

  /** Small pictures of what is being sent, while somebody looks. A whole screen has the popup on it, and a picture of that in it, without end. */
  #film(): void {
    const stream = this.#watchers && this.#caster.view.scene === 'remote' && this.#live && surfaceOf(this.#live) !== 'monitor' ? this.#live.stream : undefined
    if (Boolean(stream) === Boolean(this.#camera)) return
    clearInterval(this.#camera)
    this.#camera = undefined
    if (!stream) return
    const video = Object.assign(document.createElement('video'), { muted: true, srcObject: new MediaStream(stream.getVideoTracks()) })
    const canvas = document.createElement('canvas')
    const take = () => {
      if (!video.videoWidth || this.#caster.session?.mine?.held) return
      canvas.width = PICTURE_WIDTH
      canvas.height = Math.round((PICTURE_WIDTH * video.videoHeight) / video.videoWidth)
      canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height)
      this.emit('news', { picture: canvas.toDataURL('image/jpeg', 0.7) })
    }
    video.addEventListener('loadeddata', () => setTimeout(take, 60), { once: true })
    void video.play().catch(() => {})
    this.#camera = setInterval(take, PICTURE_EVERY)
  }
}

function sceneOf(view: View, choosing: 'choosing' | 'choose' | null, resuming: boolean): Shown['scene'] {
  if (resuming) return view.scene === 'remote' ? 'remote' : 'connecting'
  return choosing && view.scene === 'connecting' ? choosing : view.scene
}

/** Firefox does not say what has been picked. A whole screen is as large as the screen. */
function surfaceOf({ surface, stream }: Live): Live['surface'] {
  const { width, height } = stream.getVideoTracks()[0]?.getSettings() ?? {}
  if (surface !== 'unknown' || !width) return surface
  const isScreen = width === Math.round(screen.width * devicePixelRatio) && height === Math.round(screen.height * devicePixelRatio)
  return isScreen ? 'monitor' : 'window'
}

function someoneElses(status: Status | null, me: string | null): { sid: string; owner: { name: string } } | null {
  const session = status?.session
  return session && session.owner.id !== me && !['idle', 'ended', 'error'].includes(status.state) ? session : null
}

const plainly = ({ reason, details: { cause: _, ...details } }: ContrailError): Trouble => ({ reason, details })

class Speaker {
  readonly #context = new AudioContext()
  readonly #sound: AudioNode
  isOn = true

  /** On copies of the tracks, so that a pause on the display does not silence this computer. */
  constructor(stream: MediaStream) {
    this.#sound = this.#context.createMediaStreamSource(new MediaStream(stream.getAudioTracks().map(track => track.clone())))
    this.#sound.connect(this.#context.destination)
  }

  play(on: boolean): void {
    if (on === this.isOn) return
    this.isOn = on
    if (on) this.#sound.connect(this.#context.destination)
    else this.#sound.disconnect()
  }

  close(): void {
    for (const track of (this.#sound as MediaStreamAudioSourceNode).mediaStream.getTracks()) track.stop()
    void this.#context.close()
  }
}
