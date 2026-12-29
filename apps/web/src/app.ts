import { ContrailError, type Approval, type CastEnd, type Contrail, type Device, type Session } from './contrail/api.ts'
import { release, type Capture, type CaptureSupport } from './contrail/capture.ts'
import { codeInAddress, deviceInPath, findLink, mediaAddress, titleFromAddress, withoutEnding } from './link.ts'
import { Store } from './store.ts'
import { sceneOf, theirs, type Content, type Source, type State } from './state.ts'
import { plainName } from './words.ts'

/** What the app needs from the browser, so that a test or the mock can stand in for it. */
export interface Tools {
  readonly can: CaptureSupport
  captureScreen(): Promise<Capture>
  captureCamera(): Promise<Capture>
  /** Changes the address bar. `replace` leaves no way back to the old address. */
  visit(path: string, how: 'push' | 'replace'): void
  /**
   * How this tab came to displays that do not know the browser yet, by their IDs: the scanned link, or `null` for a
   * typed code. It is kept for the tab and no longer, so that the link can leave the address at once and a reload
   * still finds the display.
   */
  readonly ways?: { get(id: string): string | null | undefined; set(id: string, way: string | null | undefined): void }
}

/** A display that has not answered for this long gets a word about it. */
const SLOW = 5000
/** How long a display may say that it is busy with someone else before that is worth a card. It says so each time, just before it asks. */
const QUEUE_SEEN = 500
/** A connection that comes back within this time was never gone, as far as anybody on the page is concerned. */
const BLINK = 1000
/** After this long the display is not coming back in a moment. */
const GIVEN_UP = 60_000

type Timer = ReturnType<typeof setTimeout> | undefined
type Find = (client: Contrail) => Promise<Device>

/** What a display screen starts from. */
const NOTHING_YET = {
  code: null, link: null, found: false, slow: false, approval: null, queued: false, caps: null, status: null, connection: 'up', gone: null, mine: null,
  wish: null, showing: null, replace: null, checkingNumber: false, numberWrong: false,
  addressing: false, addressWrong: false, trouble: null, note: null, givenCode: null,
} as const satisfies Partial<State>

/**
 * Everything the page can do, without a page. Views call the methods and draw `store`.
 *
 * Whatever comes back late belongs to a visit (the display on screen) or a wish (the last
 * thing the person asked to show). When either has changed since, the answer is dropped.
 */
export class App {
  readonly store: Store<State>
  readonly #tools: Tools
  readonly #load: () => Promise<Contrail>
  #loading: Promise<Contrail> | null = null
  #finding: Promise<Device> | null = null
  #joining: Promise<Session> | null = null
  #session: Session | null = null
  /** Takes back the question to the display while it has not answered yet. */
  #abort: AbortController | null = null
  #visit = 0
  #wishes = 0
  /** Finds the current display again. `null` for a typed code, which must not be tried twice. */
  #again: (() => void) | null = null
  /** Reaches it as somebody new, with the link or the code that led here, once it turns out to have forgotten this browser. */
  #anew: Find | null = null
  #lastSource: Source = 'screen'
  /** The cast of someone else that the person knew about when they opened the form for an address. */
  #agreed: string | undefined
  /** What was on the display when the note was written, or `null` for nothing. The note is about that. */
  #noted: string | null = null
  #patience: Timer
  #queue: Timer
  #question: Timer
  #missing: Timer[] = []

  /** `known` is what can be listed before the client is there. */
  constructor(load: () => Promise<Contrail>, tools: Tools, relay: string, known: readonly Device[] = []) {
    this.#load = load
    this.#tools = tools
    this.store = new Store<State>({
      ...NOTHING_YET, place: 'start', relay, me: 'this browser', myId: null, can: tools.can,
      known, codeLength: null, checkingCode: false, codeTrouble: null, device: null,
    })
  }

  get #state(): State {
    return this.store.value
  }

  get session(): Session | null {
    return this.#session
  }

  // ---------------------------------------------------------------- getting to a display

  /** Shows what the address asks for. Called at the start, and when the person goes back or forward. */
  open(address: URL): void {
    const id = deviceInPath(address.pathname)
    if (!id) {
      const code = codeInAddress(address.hash)
      // Before anything else happens. A code left in the address would end up in the history and in screenshots.
      if (code) this.#tools.visit(`${address.pathname}${address.search}`, 'replace')
      this.#start()
      return this.store.set({ givenCode: code })
    }
    const given = new URLSearchParams(address.hash.slice(1)).has('k') ? address.href : null
    const kept = this.#tools.ways?.get(id)
    // Before anything else happens. A link left in the address would end up in the history and in screenshots.
    if (given) {
      this.#tools.ways?.set(id, given)
      this.#tools.visit(`/c/${id}`, 'replace')
    }
    const way = given ?? kept
    const friend = this.#state.known.find(device => device.id === id)
    this.#goTo(friend ?? { id, name: null, known: false }, way ?? null, client => {
      const known = client.devices.find(device => device.id === id)
      if (given) return client.pair(given)
      if (known) return Promise.resolve(known)
      if (kept) return client.pair(kept)
      if (kept === null) {
        // It came by a typed code, which cannot be used twice. The display has a new one by now.
        this.#tools.ways?.set(id, undefined)
        this.#tools.visit('/', 'replace')
        this.#start()
        throw new ContrailError('cancelled')
      }
      // An address without its key, and a browser that has never been there or has been forgotten.
      throw new ContrailError('forgotten')
    }, way ? client => client.pair(way) : null)
  }

  openLink(link: string): void {
    const url = new URL(link)
    const id = /c\/([a-z2-7]{20})/.exec(link)?.[1] ?? ''
    this.#tools.ways?.set(id, url.href)
    this.#tools.visit(`/c/${id}`, 'push')
    this.#goTo({ id, name: null, known: false }, link, client => client.pair(link), client => client.pair(link))
  }

  openDevice(device: Device): void {
    this.#tools.visit(`/c/${device.id}`, 'push')
    this.#goTo(device, null, () => Promise.resolve(device))
  }

  goHome(): void {
    this.#tools.visit('/', 'push')
    this.#start()
  }

  #start(codeTrouble: ContrailError | null = null): void {
    this.#leave()
    this.store.set({ ...NOTHING_YET, place: 'start', device: null, checkingCode: false, codeTrouble })
    void this.#client().then(client => client.codeLength()).then(
      codeLength => this.store.set({ codeLength }),
      () => {}, // The field still works, with the button.
    )
  }

  /** Tries a typed code. One call is one guess at the display. */
  async submitCode(code: string, relay?: string): Promise<void> {
    const link = findLink(code)
    if (link) return this.openLink(link)
    if (this.#state.checkingCode) return
    const visit = this.#visit
    this.store.set({ checkingCode: true, codeTrouble: null })
    try {
      const client = await this.#client()
      if (visit === this.#visit) this.#waitForIt()
      const device = await client.pairCode(code, relay)
      if (visit !== this.#visit) return client.release(device)
      this.#tools.ways?.set(device.id, null)
      this.#tools.visit(`/c/${device.id}`, 'push')
      this.#goTo(device, null, () => Promise.resolve(device), client => client.pairCode(code, relay))
      this.store.set({ code })
      this.#again = null
    } catch (thrown) {
      if (visit === this.#visit) this.store.set({ codeTrouble: ContrailError.from(thrown) })
    } finally {
      if (visit === this.#visit) this.#stopWaiting()
      this.store.set({ checkingCode: false })
    }
  }

  /** The code from the address, once. */
  takeGivenCode(): string | null {
    const { givenCode } = this.#state
    this.store.set({ givenCode: null })
    return givenCode
  }

  clearCodeTrouble(): void {
    this.store.set({ codeTrouble: null })
  }

  #client(): Promise<Contrail> {
    this.#loading ??= this.#load().then(client => {
      const learn = () => this.store.set({ known: client.devices, me: client.name, myId: client.id })
      learn()
      client.on('devices', learn)
      client.on('lost', ({ device, error }) => {
        const { place, device: here } = this.#state
        if (place === 'display' && here?.id === device && !this.#session && !this.#joining) this.#fail(error)
      })
      return client
    })
    this.#loading.catch(() => (this.#loading = null))
    return this.#loading
  }

  #goTo(device: Device, link: string | null, find: Find, anew: Find | null = null): void {
    this.#leave()
    this.store.set({ ...NOTHING_YET, place: 'display', device, link, codeTrouble: null })
    this.#again = () => this.#goTo(device, link, find, anew)
    this.#anew = anew
    this.#find(find)
  }

  #find(find: Find): void {
    const visit = this.#visit
    const finding = this.#client().then(client => {
      if (visit === this.#visit) this.#waitForIt()
      return find(client)
    })
    this.#finding = finding
    finding.then(
      found => {
        if (visit !== this.#visit) return
        this.store.set({ device: cleaned({ ...found, name: found.name ?? this.#state.device?.name ?? null }) })
        // One that knows this browser was not asked yet whether it is there. It lets the browser in without asking
        // anybody, so what is on it can be shown right away, and it has answered once it has said that.
        if (found.known) this.#look()
        else this.#answered()
      },
      thrown => {
        if (visit === this.#visit) this.#fail(thrown)
      },
    )
  }

  /** Counts from now how long the display takes. */
  #waitForIt(): void {
    this.#stopWaiting()
    this.#patience = setTimeout(() => this.store.set({ slow: true }), SLOW)
  }

  #stopWaiting(): void {
    clearTimeout(this.#patience)
    this.store.set({ slow: false })
  }

  #answered(): void {
    this.#stopWaiting()
    this.store.set({ found: true })
  }

  /** Finds out what is on a display that knows this browser. Nothing appears on it for that, even if it has forgotten the browser. */
  #look(): void {
    const visit = this.#visit
    this.#join(false).catch(thrown => {
      if (visit !== this.#visit || ContrailError.from(thrown).reason !== 'forgotten') return
      if (this.#anew) this.#find(this.#anew)
      else this.#fail(thrown)
    })
  }

  /** Asks the display to let this browser in, once. */
  #join(ask = true): Promise<Session> {
    const visit = this.#visit
    if (this.#joining) return this.#joining
    const abort = (this.#abort = new AbortController())
    this.#joining = (async () => {
      const [client, device] = await Promise.all([this.#client(), this.#finding!])
      const session = await client.connect(device, { signal: abort.signal, ask })
      if (visit !== this.#visit || abort.signal.aborted) {
        session.end()
        throw new ContrailError('cancelled')
      }
      this.#follow(session)
      return session
    })()
    const joining = this.#joining
    joining.catch(thrown => {
      if (this.#joining !== joining) return
      this.#joining = null
      if (ask || ContrailError.from(thrown).reason !== 'forgotten') this.#fail(thrown)
    })
    return joining
  }

  #follow(session: Session): void {
    this.#session = session
    const current = () => this.#session === session
    let ours = session.mine?.sid
    this.store.set({ device: cleaned(session.device), caps: session.caps, status: session.status, connection: session.connection, mine: session.mine })
    this.#decided(session.approval)
    if (session.status) this.#answered()
    session.on('approval', approval => {
      if (!current()) return
      this.store.set({ numberWrong: false, checkingNumber: false })
      this.#decided(approval)
      if (approval.state === 'denied') this.#fail(approval.error)
      // The display knows this browser from now on, and how it came there has done its work.
      if (approval.state === 'accepted' && approval.remembered) this.#tools.ways?.set(session.device.id, undefined)
    })
    session.on('device', device => current() && this.store.set({ device: cleaned(device) }))
    session.on('caps', caps => current() && this.store.set({ caps }))
    session.on('status', status => {
      if (!current()) return
      this.#answered()
      const on = status.session?.sid ?? null
      // Something else is on now, or nothing any more, and what was said was about the last thing.
      if (on !== this.#noted && on !== ours) this.#note(null)
      this.store.set({ status })
    })
    session.on('mine', mine => {
      if (!current()) return
      ours = mine?.sid ?? ours
      this.store.set({ mine })
    })
    session.on('connection', connection => current() && this.#connection(connection))
    session.on('end', end => current() && this.#ended(end, ours))
    session.on('closed', error => {
      if (!current()) return
      this.#forgetSession()
      if (error) this.#fail(error)
    })
  }

  #decided(approval: Approval): void {
    clearTimeout(this.#queue)
    clearTimeout(this.#question)
    this.store.set({ approval, queued: false })
    if (approval.state === 'waiting') this.#queue = setTimeout(() => this.store.set({ queued: true }), QUEUE_SEEN)
    if (approval.state === 'asking') this.#question = setTimeout(() => this.#unanswered(), Math.max(0, approval.until - performance.now()))
  }

  /** The time to answer is over. The display says so itself, unless it is not there any more. */
  #unanswered(): void {
    if (this.#state.connection === 'up') return
    this.#withdraw()
    this.#fail(new ContrailError('offline'))
  }

  #connection(connection: 'up' | 'down'): void {
    this.#missed()
    if (connection === 'up') {
      if (this.#state.connection === 'down') this.#note(null)
      return this.store.set({ connection, gone: null })
    }
    if (this.#session?.off) {
      this.#note(null)
      this.store.set({ connection, gone: new ContrailError('switched_off') })
      // What comes from this page went with it, and is not going on when it is back.
      if (this.#state.mine && this.#state.mine.mode !== 'url') this.stop()
      return
    }
    this.#missing = [
      setTimeout(() => {
        this.#note(null)
        this.store.set({ connection })
      }, BLINK),
      setTimeout(() => this.store.set({ gone: new ContrailError('offline') }), GIVEN_UP),
    ]
  }

  #missed(): void {
    for (const timer of this.#missing) clearTimeout(timer)
    this.#missing = []
  }

  /** One line about what is on the display now. It goes when something else is on. */
  #note(note: string | null, on = this.#state.status?.session?.sid ?? null): void {
    this.#noted = on
    this.store.set({ note })
  }

  #ended(end: CastEnd, ours: string | undefined): void {
    this.#letGo()
    // It was switched off, which says it all.
    if (this.#session?.off) return
    const tv = this.#state.device?.name ?? 'the display'
    if (end.reason === 'error') return this.#fail(end.error ?? new ContrailError('unexpected'))
    const notes: Record<Exclude<CastEnd['reason'], 'error'>, string | null> = {
      done: null,
      ended: null,
      // Without a name it was replaced from this page, and what comes next is already on its way.
      replaced: end.by === undefined && this.#state.wish ? null : 'That replaced what you were showing.',
      stopped: 'Someone else stopped it.',
      receiver: `Someone stopped it on ${tv}.`,
      timeout: `${tv} stopped it after an hour without a change.`,
    }
    const on = this.#state.status?.session?.sid ?? null
    // The display says this before it says that nothing is on.
    this.#note(notes[end.reason], on === ours ? null : on)
  }

  // ---------------------------------------------------------------- showing something

  /** Has to run inside the click: the browser opens its picker for nothing else. */
  shareScreen(): Promise<void> {
    return this.#show('screen', this.#tools.captureScreen().then(capture => ({ source: 'screen', capture })))
  }

  shareCamera(): Promise<void> {
    return this.#show('camera', this.#tools.captureCamera().then(capture => ({ source: 'camera', capture })))
  }

  shareFile(file: File): Promise<void> {
    return this.#show('file', { source: 'file', file })
  }

  openAddressForm(): void {
    this.#agreed = this.#sawTheirs()
    this.#note(null)
    this.store.set({ addressing: true, addressWrong: false, trouble: null })
  }

  closeAddressForm(): void {
    this.store.set({ addressing: false, addressWrong: false })
  }

  async playAddress(text: string): Promise<void> {
    const url = mediaAddress(text)
    if (!url) return this.store.set({ addressWrong: true })
    await this.#show('link', { source: 'link', media: { url, title: titleFromAddress(url) } })
  }

  /** `choosing` is a promise while the browser asks what to share, and the thing itself where there is nothing to choose. */
  async #show(source: Source, choosing: Content | Promise<Content>): Promise<void> {
    const visit = this.#visit
    const wish = ++this.#wishes
    const stale = () => visit !== this.#visit || wish !== this.#wishes
    const current = theirs(this.#state)?.sid
    const takeover = current !== undefined && current === (this.#state.addressing ? this.#agreed : this.#sawTheirs()) ? current : undefined
    this.#lastSource = source
    this.#dropWish()
    this.#note(null)
    this.store.set({ wish: { source, content: choosing instanceof Promise ? null : choosing }, addressing: false, addressWrong: false, trouble: null, replace: null })

    let content: Content
    try {
      content = await choosing
    } catch (thrown) {
      if (stale()) return
      this.store.set({ wish: null })
      const error = ContrailError.from(thrown)
      if (error.reason !== 'cancelled') return this.#fail(error)
      // Nothing was chosen, so there is nothing to ask the display about.
      const { approval } = this.#state
      if (approval && approval.state !== 'accepted') this.#withdraw()
      return
    }
    if (stale() || this.#state.trouble) return letGo(content)
    if (content !== choosing) this.store.set({ wish: { source, content } })
    // The browser has a button of its own that stops sharing. Until the picture is up, it means the same as ours.
    if ('capture' in content) {
      const [track] = content.capture.stream.getVideoTracks()
      track?.addEventListener('ended', () => {
        if (!stale() && this.#state.wish) this.cancel()
      })
    }
    // Only now, and not while the browser was still asking: a display that asks to let somebody in who then shares
    // nothing has disturbed a room for nothing.
    await this.#send(content, takeover, stale)
  }

  /** Whoever saw the other person's name next to the button has agreed to replace that cast. */
  #sawTheirs(): string | undefined {
    return sceneOf(this.#state) === 'remote' ? theirs(this.#state)?.sid : undefined
  }

  async #send(content: Content, takeover: string | undefined, stale: () => boolean): Promise<void> {
    const options = takeover === undefined ? {} : { takeover }
    try {
      const session = await this.#join()
      if (stale()) return
      if (content.source === 'link') await session.cast(content.media, options)
      else if (content.source === 'file') await session.castFile(content.file, { ...options, title: withoutEnding(content.file.name) })
      else await session.mirror(content.capture.stream, { ...options, prefer: content.source === 'screen' ? 'sharp' : 'smooth' })
      if (stale()) return letGo(content)
      const before = this.#state.showing
      this.store.set({ wish: null, replace: null, showing: content })
      if (before) letGo(before)
    } catch (thrown) {
      if (stale()) return letGo(content)
      const error = ContrailError.from(thrown)
      if (error.reason === 'busy' && error.details.sid) {
        this.store.set({ replace: { owner: plainName(error.details.owner ?? '') || 'Someone', sid: error.details.sid } })
        return
      }
      letGo(content)
      this.store.set({ wish: null })
      // It is known to be away, so it is not slow with its answer.
      this.#fail(error.reason === 'timeout' && this.#session?.connection === 'down' ? new ContrailError('offline', { cause: error }) : error)
    }
  }

  /** Yes to "Replace it?". */
  takeOver(): Promise<void> {
    const { replace, wish } = this.#state
    if (!replace || !wish?.content) return Promise.resolve()
    const visit = this.#visit
    const current = this.#wishes
    this.store.set({ replace: null })
    return this.#send(wish.content, replace.sid, () => visit !== this.#visit || current !== this.#wishes)
  }

  /** Drops what was about to be shown, and takes the question off the display. */
  cancel(): void {
    const { approval, code } = this.#state
    this.#wishes++
    this.#dropWish()
    this.store.set({ wish: null, replace: null })
    if (approval?.state === 'accepted') return this.#session?.cancel()
    const asked = this.#joining !== null
    this.#withdraw()
    // A typed code works once. Coming back after the display was asked takes typing it again. And one that asked
    // before anything was chosen, because it has forgotten this browser, has nothing to go back to here either.
    if ((code && asked) || !this.#state.found) this.goHome()
  }

  /** Takes the question off the display. */
  #withdraw(): void {
    this.#abort?.abort()
    this.#session?.end()
    this.#forgetSession()
  }

  async answer(number: string): Promise<void> {
    this.store.set({ checkingNumber: true, numberWrong: false })
    try {
      await this.#session?.answer(number)
    } catch (thrown) {
      const error = ContrailError.from(thrown)
      if (error.reason === 'wrong_number') this.store.set({ numberWrong: true })
      else this.#fail(error)
    } finally {
      this.store.set({ checkingNumber: false })
    }
  }

  // ---------------------------------------------------------------- the remote control

  stop(): void {
    this.#letGo()
    this.#control(session => session.stop())
  }

  play(): void { this.#control(session => session.play()) }
  pause(): void { this.#control(session => session.pause()) }
  seek(position: number): void { this.#control(session => session.seek(Math.max(0, Math.round(position)))) }
  volume(change: { level?: number; muted?: boolean }): void { this.#control(session => session.volume(change)) }

  #control(act: (session: Session) => Promise<void>): void {
    const session = this.#session
    if (!session) return
    act(session).then(
      () => {
        if (session === this.#session) this.#note(null)
      },
      thrown => {
        const { reason } = ContrailError.from(thrown)
        // The status that follows shows that it is over. And while the connection is down, the page says that.
        if (session !== this.#session || reason === 'nothing_on' || reason === 'cancelled' || session.connection === 'down') return
        const tv = this.#state.device?.name ?? 'The display'
        this.#note(reason === 'not_supported' ? `${tv} cannot do that with what is on now.` : `${tv} did not react. Try again.`)
      },
    )
  }

  // ---------------------------------------------------------------- after trouble

  retry(): void {
    const { device, known, link } = this.#state
    const friend = known.find(({ id }) => id === device?.id)
    // From the start, whatever became of the last connection.
    if (friend) this.#goTo(friend, link, () => Promise.resolve(friend), this.#anew)
    else if (this.#again) this.#again()
    else this.goHome() // A typed code cannot be used twice.
  }

  /** The last thing again. A file has to be picked again, so that one goes back to the choice. */
  shareAgain(): void {
    if (this.#lastSource === 'screen') void this.shareScreen()
    else if (this.#lastSource === 'camera') void this.shareCamera()
    else if (this.#lastSource === 'link') this.openAddressForm()
    else this.shareOther()
  }

  shareOther(): void {
    this.#note(null)
    this.store.set({ trouble: null, wish: null })
    if (this.#state.found && this.#state.device?.known) this.#look()
  }

  async forgetDevice(): Promise<void> {
    const { device } = this.#state
    this.goHome()
    if (!device) return
    this.#tools.ways?.set(device.id, undefined)
    const client = await this.#client()
    await client.forget(device).catch(() => {}) // It is forgotten here, whatever the display says.
  }

  async rename(name: string): Promise<void> {
    const client = await this.#client()
    const plain = plainName(name)
    if (plain) client.name = plain
    this.store.set({ me: client.name })
  }

  #fail(thrown: unknown): void {
    const trouble = ContrailError.from(thrown)
    if (trouble.reason === 'cancelled') return
    // The page can only say that something went wrong. Whoever looks into it needs more.
    if (trouble.reason === 'unexpected') console.error('Contrail:', trouble.message, trouble.details.cause ?? '')
    this.#dropWish()
    this.#stopWaiting()
    this.store.set({ trouble, wish: null, replace: null, addressing: false })
  }

  /** Ends the visit to the current display. */
  #leave(): void {
    this.#visit++
    this.#wishes++
    this.#dropWish()
    this.#letGo()
    this.#abort?.abort()
    this.#session?.end()
    this.#stopWaiting()
    clearTimeout(this.#queue)
    clearTimeout(this.#question)
    this.#missed()
    const { device } = this.#state
    if (device && !this.#session) void this.#loading?.then(client => client.release(device), () => {})
    this.#session = null
    this.#joining = null
    this.#finding = null
    this.#again = null
    this.#anew = null
  }

  #forgetSession(): void {
    this.#session = null
    this.#joining = null
    clearTimeout(this.#queue)
    clearTimeout(this.#question)
    this.#missed()
    this.#letGo()
    this.store.set({ approval: null, queued: false, status: null, mine: null, caps: null, connection: 'up', gone: null })
  }

  #letGo(): void {
    const { showing } = this.#state
    if (showing) letGo(showing)
    this.store.set({ showing: null })
  }

  #dropWish(): void {
    const content = this.#state.wish?.content
    if (content) letGo(content)
  }
}

const cleaned = (device: Device): Device => ({ ...device, name: device.name && (plainName(device.name) || null) })

function letGo(content: Content): void {
  if ('capture' in content) release(content.capture.stream)
}
