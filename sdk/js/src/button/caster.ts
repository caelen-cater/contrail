/** Everything the button can do, without a page: from a click to a film on a display, and its remote control. */
import type { Approval, CastEnd, Contrail, Device, Media, Session, ShowOptions, Status } from '../api.ts'
import { Emitter } from '../emitter.ts'
import { ContrailError, type FailureReason } from '../error.ts'

export type Scene =
  | 'pick'        // a display from the list, or the code of another
  | 'connecting'
  | 'queue'       // the display is asking about someone else
  | 'approve'     // someone at the display has to say yes
  | 'number'      // the display shows a number to type here
  | 'replace'     // someone else is showing something
  | 'remote'
  | 'trouble'

export interface View {
  readonly scene: Scene
  readonly device: Device | null
  /** A typed code is being tried. */
  readonly checking: boolean
  readonly codeError: ContrailError | null
  readonly approval: Approval | null
  readonly numberWrong: boolean
  readonly replace: { readonly owner: string; readonly sid: string } | null
  readonly status: Status | null
  readonly hasVolume: boolean
  readonly connection: 'up' | 'down'
  readonly error: ContrailError | null
  /** One line about what has just happened. */
  readonly note: string | null
}

const NOTHING: View = {
  scene: 'pick', device: null, checking: false, codeError: null, approval: null, numberWrong: false, replace: null,
  status: null, hasVolume: false, connection: 'up', error: null, note: null,
}

export interface CasterEvents {
  view: View
  cast: { readonly device: Device; readonly media: Media }
  status: Status
  end: CastEnd
  failure: ContrailError
}

/** Names come from other people's devices: plain text, without characters that change the text around them. */
export const plain = (name: string): string => name.replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '').trim()

/** After these, the same display cannot be tried again without a new code. */
const NEEDS_CODE: readonly FailureReason[] = ['bad_code', 'link_changed', 'code_replaced', 'forgotten', 'declined', 'no_answer', 'too_many_numbers', 'visit_over', 'not_allowed', 'wrong_device']

/** For what is more than an address, such as a live picture: puts it on the display by itself. */
export type Show = (session: Session, options: ShowOptions) => Promise<void>

export class Caster extends Emitter<CasterEvents> {
  view: View = NOTHING
  readonly #client: () => Contrail
  readonly #media: () => Media | Show
  readonly #own: OwnCast
  #session: Session | null = null
  #abort: AbortController | null = null
  /** Whatever comes back late belongs to a try. When there has been another since, it is dropped. */
  #try = 0

  /** `media` is asked at the last moment, because a player on the page goes on until the display takes over. */
  constructor(client: () => Contrail, media: () => Media | Show, own: OwnCast = { sid: null }) {
    super()
    this.#client = client
    this.#media = media
    this.#own = own
  }

  get session(): Session | null {
    return this.#session
  }

  /** Something is on a display, or on its way there. */
  get isBusy(): boolean {
    return this.view.checking || !['pick', 'trouble'].includes(this.view.scene)
  }

  #set(change: Partial<View>): void {
    this.view = { ...this.view, ...change }
    this.emit('view', this.view)
  }

  // ---------------------------------------------------------------- getting something onto a display

  /** One call is one guess at the display. */
  async type(code: string): Promise<void> {
    if (this.view.checking) return
    const now = ++this.#try
    this.#set({ checking: true, codeError: null, note: null })
    try {
      const device = await this.#client().pairCode(code)
      if (now !== this.#try) return this.#client().release(device)
      this.#set({ checking: false })
      await this.pick(device)
    } catch (thrown) {
      if (now !== this.#try) return
      const error = ContrailError.from(thrown)
      this.#set({ checking: false, codeError: error })
      this.#report(error)
    }
  }

  async open(link: string): Promise<void> {
    const now = ++this.#try
    this.#set({ ...NOTHING, scene: 'connecting' })
    try {
      const device = await this.#client().pair(link)
      if (now === this.#try) await this.pick(device)
    } catch (thrown) {
      if (now === this.#try) this.#fail(thrown)
    }
  }

  async pick(device: Device): Promise<void> {
    this.#leave()
    const now = this.#try
    const abort = (this.#abort = new AbortController())
    this.#set({ ...NOTHING, scene: 'connecting', device })
    try {
      const session = await this.#client().connect(device, { signal: abort.signal })
      if (now !== this.#try) return session.end()
      this.#follow(session)
      await letIn(session)
      if (now !== this.#try) return
      this.#set({ scene: 'connecting', approval: session.approval })
      // It has been playing there since before this page was loaded again.
      if (this.#own.sid && session.mine?.sid === this.#own.sid) return this.#set({ scene: 'remote', status: session.status })
      await this.#cast(session)
    } catch (thrown) {
      if (now === this.#try) this.#fail(thrown)
    }
  }

  async #cast(session: Session, takeover?: string): Promise<void> {
    const now = this.#try
    try {
      const media = this.#media()
      const options = takeover === undefined ? {} : { takeover }
      await (typeof media === 'function' ? media(session, options) : session.cast(media, options))
      if (now !== this.#try) return
      this.#own.sid = session.mine?.sid ?? null
      this.#set({ scene: 'remote', replace: null, status: session.status })
      if (typeof media !== 'function') this.emit('cast', { device: session.device, media })
    } catch (thrown) {
      if (now !== this.#try) return
      const error = ContrailError.from(thrown)
      const { owner, sid } = error.details
      if (error.reason !== 'busy' || !sid) throw error
      this.#set({ scene: 'replace', replace: { owner: plain(owner ?? '') || 'Someone', sid } })
    }
  }

  #follow(session: Session): void {
    this.#session = session
    const mine = <T>(act: (value: T) => void) => (value: T) => {
      if (this.#session === session) act(value)
    }
    const named = (device: Device) => this.#set({ device: { ...device, name: plain(device.name ?? '') || 'The display' } })
    named(session.device)
    session.on('device', mine(named))
    const asks = (approval: Approval) => {
      if (approval.state === 'asking') this.#set({ scene: approval.method === 'number' ? 'number' : 'approve', approval, numberWrong: false })
      else if (approval.state === 'waiting') this.#set({ scene: 'queue', approval })
    }
    session.on('approval', mine(asks))
    if (session.approval.state === 'asking') asks(session.approval)
    session.on('caps', mine(caps => this.#set({ hasVolume: caps.volume === true })))
    session.on('status', mine(status => {
      this.#set({ status })
      this.emit('status', status)
    }))
    session.on('connection', mine(connection => {
      if (session.off) return this.#fail(new ContrailError('switched_off'))
      this.#set({ connection })
    }))
    session.on('end', mine(end => this.#ended(end)))
    session.on('closed', mine(error => {
      if (error && ['remote', 'replace'].includes(this.view.scene)) this.#fail(error)
    }))
  }

  #ended(end: CastEnd): void {
    // Something new from here is on its way there.
    if (this.view.scene !== 'remote') return
    const { device } = this.view
    this.#own.sid = null
    this.emit('end', end)
    if (end.reason === 'error') return this.#fail(end.error ?? new ContrailError('unexpected'))
    const notes: Record<Exclude<CastEnd['reason'], 'error'>, string | null> = {
      done: null,
      ended: null,
      // It has no name when it came from another tab of this browser.
      replaced: end.by ? `${plain(end.by)} is showing something on ${device?.name} now.` : `Something else is on ${device?.name} now.`,
      stopped: 'Someone else stopped it.',
      receiver: `Someone stopped it on ${device?.name}.`,
      timeout: `${device?.name} stopped it after an hour without a change.`,
    }
    this.#leave()
    this.#set({ ...NOTHING, note: notes[end.reason] })
  }

  /** Something else on the same display, after what `media` says has changed. */
  async change(): Promise<void> {
    const session = this.#session
    if (!session) return
    const now = this.#try
    this.#set({ scene: 'connecting', note: null })
    await this.#cast(session).catch(thrown => {
      if (now !== this.#try) return
      // Never mind, then: what was there is still on.
      if (session.mine && ContrailError.from(thrown).reason === 'cancelled') this.#set({ scene: 'remote' })
      else this.#fail(thrown)
    })
  }

  /** Yes to "Replace it?". */
  async takeOver(): Promise<void> {
    const { replace } = this.view
    const session = this.#session
    if (!replace || !session) return
    const now = this.#try
    this.#set({ scene: 'connecting', replace: null })
    await this.#cast(session, replace.sid).catch(thrown => {
      if (now === this.#try) this.#fail(thrown)
    })
  }

  async answer(number: string): Promise<void> {
    this.#set({ numberWrong: false })
    await this.#session?.answer(number).catch(thrown => {
      const error = ContrailError.from(thrown)
      if (error.reason !== 'wrong_number') return // The display ends it, which says more.
      this.#set({ numberWrong: true })
      this.#report(error)
    })
  }

  /** Says so before anybody picks a display when there is nothing to send. */
  check(): void {
    if (this.view.scene !== 'pick') return
    try {
      this.#media()
    } catch (thrown) {
      this.#fail(thrown)
    }
  }

  /** Back to the choice. Takes a question off the display, and lets a cast play on. */
  cancel(): void {
    this.#leave()
    this.#set(NOTHING)
  }

  /** The last display again, if it knows this browser by now. Otherwise the choice. */
  retry(): void {
    const { device, error } = this.view
    const known = device && this.#client().devices.find(({ id }) => id === device.id)
    if (known && !NEEDS_CODE.includes(error?.reason ?? 'unexpected')) void this.pick(known)
    else this.cancel()
  }

  // ---------------------------------------------------------------- the remote control

  play(): void { this.#control(session => session.play()) }
  pause(): void { this.#control(session => session.pause()) }
  seek(position: number): void { this.#control(session => session.seek(position)) }
  volume(change: { level?: number; muted?: boolean }): void { this.#control(session => session.volume(change)) }
  stop(): void { this.#control(session => session.stop()) }

  #control(act: (session: Session) => Promise<void>): void {
    const session = this.#session
    if (!session) return
    act(session).catch(thrown => {
      const error = ContrailError.from(thrown)
      const { reason } = error
      if (session !== this.#session) return // Something has said more about it already.
      // The status that follows shows that it is over.
      if (reason === 'nothing_on' || reason === 'cancelled') return
      const tv = this.view.device?.name
      this.#set({ note: reason === 'not_supported' ? `${tv} cannot do that with what is on now.` : `${tv} did not react. Try again.` })
      this.#report(error)
    })
  }

  #fail(thrown: unknown): void {
    const error = ContrailError.from(thrown)
    if (error.reason === 'cancelled') return
    const { device } = this.view
    this.#leave()
    this.#set({ ...NOTHING, scene: 'trouble', device, error })
    this.#report(error)
  }

  #report(error: ContrailError): void {
    // People only read that something went wrong. Whoever looks after the page needs more.
    if (error.reason === 'unexpected' || error.reason === 'page_broken') console.error('Contrail:', error.message, error.details.cause ?? '')
    this.emit('failure', error)
  }

  #leave(): void {
    this.#try++
    this.#abort?.abort()
    this.#abort = null
    const session = this.#session
    this.#session = null
    session?.end()
  }
}

/** The cast that this page started last. Kept where a reload does not lose it. */
export interface OwnCast {
  sid: string | null
}

/** Waits until the display has said yes, and what is on it. */
function letIn(session: Session): Promise<void> {
  return new Promise((resolve, reject) => {
    const look = () => {
      const { approval, status } = session
      if (approval.state === 'accepted' && status) resolve()
      else if (approval.state === 'denied') reject(approval.error)
    }
    session.on('approval', look)
    session.on('status', look)
    session.on('closed', error => reject(error ?? new ContrailError('cancelled')))
    look()
  })
}
