import { ContrailError, type CastEnd, type Contrail, type Device, type Session } from './contrail/api.ts'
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

/** What a display screen starts from. */
const NOTHING_YET = {
  code: null, link: null, found: false, approval: null, caps: null, status: null, connection: 'up', mine: null,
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
  #lastSource: Source = 'screen'
  /** The cast of someone else that the person knew about when they opened the form for an address. */
  #agreed: string | undefined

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
    this.#goTo({ id, name: null, known: false }, given ?? kept ?? null, client => {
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
      throw new ContrailError('bad_link')
    })
  }

  openLink(link: string): void {
    const url = new URL(link)
    const id = /c\/([a-z2-7]{20})/.exec(link)?.[1] ?? ''
    this.#tools.ways?.set(id, url.href)
    this.#tools.visit(`/c/${id}`, 'push')
    this.#goTo({ id, name: null, known: false }, link, client => client.pair(link))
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
      const device = await client.pairCode(code, relay)
      if (visit !== this.#visit) return
      this.#tools.ways?.set(device.id, null)
      this.#tools.visit(`/c/${device.id}`, 'push')
      this.#goTo(device, null, () => Promise.resolve(device))
      this.store.set({ code })
      this.#again = null
    } catch (thrown) {
      if (visit === this.#visit) this.store.set({ codeTrouble: ContrailError.from(thrown) })
    } finally {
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

  #goTo(device: Device, link: string | null, find: (client: Contrail) => Promise<Device>): void {
    this.#leave()
    const visit = this.#visit
    this.store.set({ ...NOTHING_YET, place: 'display', device, link, codeTrouble: null })
    this.#again = () => this.#goTo(device, link, find)
    const finding = this.#client().then(find)
    this.#finding = finding
    finding.then(
      found => {
        if (visit !== this.#visit) return
        this.store.set({ device: cleaned(found), found: true })
        // A display that knows this browser asks nobody, so what is on it can be shown right away.
        if (found.known) void this.#join().catch(() => {})
      },
      thrown => {
        if (visit === this.#visit) this.#fail(thrown)
      },
    )
  }

  /** Asks the display to let this browser in, once. */
  #join(): Promise<Session> {
    const visit = this.#visit
    if (this.#joining) return this.#joining
    const abort = (this.#abort = new AbortController())
    this.#joining = (async () => {
      const [client, device] = await Promise.all([this.#client(), this.#finding!])
      const session = await client.connect(device, { signal: abort.signal })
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
      this.#fail(thrown)
    })
    return joining
  }

  #follow(session: Session): void {
    this.#session = session
    const current = () => this.#session === session
    this.store.set({
      device: cleaned(session.device), approval: session.approval, caps: session.caps,
      status: session.status, connection: session.connection, mine: session.mine,
    })
    session.on('approval', approval => {
      if (!current()) return
      this.store.set({ approval, numberWrong: false, checkingNumber: false })
      if (approval.state === 'denied') this.#fail(approval.error)
      // The display knows this browser from now on, and how it came there has done its work.
      if (approval.state === 'accepted' && approval.remembered) this.#tools.ways?.set(session.device.id, undefined)
    })
    session.on('caps', caps => current() && this.store.set({ caps }))
    session.on('status', status => current() && this.store.set({ status }))
    session.on('mine', mine => current() && this.store.set({ mine }))
    session.on('connection', connection => current() && this.store.set({ connection }))
    session.on('end', end => current() && this.#ended(end))
    session.on('closed', error => {
      if (!current()) return
      this.#forgetSession()
      if (error) this.#fail(error)
    })
  }

  #ended(end: CastEnd): void {
    this.#letGo()
    const tv = this.#state.device?.name ?? 'the display'
    if (end.reason === 'error') return this.#fail(end.error ?? new ContrailError('unexpected'))
    const notes: Record<Exclude<CastEnd['reason'], 'error'>, string | null> = {
      done: null,
      ended: null,
      replaced: 'That replaced what you were showing.',
      stopped: 'Someone else stopped it.',
      receiver: `Someone stopped it on ${tv}.`,
      timeout: `${tv} stopped it after an hour without a change.`,
    }
    this.store.set({ note: notes[end.reason] })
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
    return this.#show('file', Promise.resolve({ source: 'file', file }))
  }

  openAddressForm(): void {
    this.#agreed = this.#sawTheirs()
    this.store.set({ addressing: true, addressWrong: false, trouble: null, note: null })
  }

  closeAddressForm(): void {
    this.store.set({ addressing: false, addressWrong: false })
  }

  async playAddress(text: string): Promise<void> {
    const url = mediaAddress(text)
    if (!url) return this.store.set({ addressWrong: true })
    await this.#show('link', Promise.resolve({ source: 'link', media: { url, title: titleFromAddress(url) } }))
  }

  async #show(source: Source, choosing: Promise<Content>): Promise<void> {
    const visit = this.#visit
    const wish = ++this.#wishes
    const stale = () => visit !== this.#visit || wish !== this.#wishes
    const current = theirs(this.#state)?.sid
    const takeover = current !== undefined && current === (this.#state.addressing ? this.#agreed : this.#sawTheirs()) ? current : undefined
    this.#lastSource = source
    this.#dropWish()
    this.store.set({ wish: { source, content: null }, addressing: false, addressWrong: false, trouble: null, note: null, replace: null })
    const joining = this.#join()
    joining.catch(() => {})

    let content: Content
    try {
      content = await choosing
    } catch (thrown) {
      if (stale()) return
      this.store.set({ wish: null })
      const error = ContrailError.from(thrown)
      if (error.reason !== 'cancelled') this.#fail(error)
      return
    }
    if (stale() || this.#state.trouble) return letGo(content)
    this.store.set({ wish: { source, content } })
    // The browser has a button of its own that stops sharing. Until the picture is up, it means the same as ours.
    if ('capture' in content) {
      const [track] = content.capture.stream.getVideoTracks()
      track?.addEventListener('ended', () => {
        if (!stale() && this.#state.wish) this.cancel()
      })
    }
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
      this.#fail(error)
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
    this.#abort?.abort()
    this.#session?.end()
    this.#forgetSession()
    // A typed code worked once. Coming back takes typing it again.
    if (code) this.goHome()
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
    if (!this.#session) return
    act(this.#session).catch(thrown => {
      const { reason } = ContrailError.from(thrown)
      // The status that follows shows that it is over.
      if (reason === 'nothing_on' || reason === 'cancelled') return
      const tv = this.#state.device?.name ?? 'The display'
      this.store.set({ note: reason === 'not_supported' ? `${tv} cannot do that with what is on now.` : `${tv} did not react. Try again.` })
    })
  }

  // ---------------------------------------------------------------- after trouble

  retry(): void {
    const { code, device, found, known } = this.#state
    if (code && !this.#session && !known.some(({ id }) => id === device?.id)) {
      this.goHome() // A typed code cannot be used twice.
    } else if (found && !this.#joining) {
      this.store.set({ trouble: null, note: null })
      void this.#join().catch(() => {})
    } else if (this.#again) {
      this.#again()
    } else {
      this.goHome()
    }
  }

  /** The last thing again. A file has to be picked again, so that one goes back to the choice. */
  shareAgain(): void {
    if (this.#lastSource === 'screen') void this.shareScreen()
    else if (this.#lastSource === 'camera') void this.shareCamera()
    else if (this.#lastSource === 'link') this.openAddressForm()
    else this.shareOther()
  }

  shareOther(): void {
    this.store.set({ trouble: null, note: null, wish: null })
    if (this.#state.found) void this.#rejoinKnown()
  }

  #rejoinKnown(): Promise<unknown> {
    return this.#state.device?.known ? this.#join().catch(() => {}) : Promise.resolve()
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
    const { device } = this.#state
    if (device && !this.#session) void this.#loading?.then(client => client.release(device), () => {})
    this.#session = null
    this.#joining = null
    this.#finding = null
    this.#again = null
  }

  #forgetSession(): void {
    this.#session = null
    this.#joining = null
    this.#letGo()
    this.store.set({ approval: null, status: null, mine: null, caps: null, connection: 'up' })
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
