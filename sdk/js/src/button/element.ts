import type { CastEnd, Contrail as Client, Device, Media, Session, Status } from '../api.ts'
import { ContrailError } from '../error.ts'
import { Contrail } from '../contrail.ts'
import { Caster, type OwnCast, type Scene, type View } from './caster.ts'
import { h, icon, setText, show } from './dom.ts'
import { ICONS } from './icons.ts'
import { CSS } from './made.ts'
import { PARTS, type Around, type Part } from './panel.ts'
import { Player } from './player.ts'
import { covered, heading, loadTroubles, onButton } from './words.ts'

/** `waiting` is for a person: to say yes on the display, to type a number, or to replace what someone else shows. */
export type ContrailButtonState = 'idle' | 'connecting' | 'waiting' | 'casting' | 'failed'

export interface ContrailButtonEventMap {
  /** The panel opened or closed. */
  open: Event
  close: Event
  statechange: CustomEvent<{ readonly state: ContrailButtonState }>
  /** Something of this page is on a display now. */
  cast: CustomEvent<{ readonly device: Device; readonly media: Media }>
  /** What is on the display, at every change and whoever made it. */
  status: CustomEvent<Status>
  /** It is not there any more, and `reason` says why. */
  end: CustomEvent<CastEnd>
  /** Something did not work. The panel has said so. */
  failure: CustomEvent<ContrailError>
}

const STATES: Readonly<Record<Scene, ContrailButtonState>> = {
  pick: 'idle', connecting: 'connecting', queue: 'connecting', approve: 'waiting', number: 'waiting', replace: 'waiting', remote: 'casting', trouble: 'failed',
}
const GAP = 8
/** Where the keyboard goes is the page's business as well. */
const FOR_THE_PAGE = ['Escape', 'Tab']
/** What presses a button. */
const PRESSES = ['Enter', ' ']
const OWN = 'contrail.cast'

/** Buttons with the same relay share one sender. */
const clients = new Map<string, Client>()
function clientFor(relay: string | null): Client {
  const key = relay ?? ''
  const client = clients.get(key) ?? new Contrail(relay ? { relay } : {})
  clients.set(key, client)
  return client
}

/** A server that renders pages can import this file. It has no elements. */
const Base: typeof HTMLElement = globalThis.HTMLElement ?? class {}
let sheet: CSSStyleSheet | undefined

/**
 * A button that sends something to a Contrail display, and becomes its remote control.
 *
 * ```html
 * <contrail-button src="https://example.org/film.mp4" title="Film"></contrail-button>
 * <contrail-button for="player"></contrail-button>
 * ```
 */
export class ContrailButton extends Base {
  static readonly observedAttributes = ['relay']
  readonly #button: HTMLButtonElement
  readonly #panel: HTMLElement
  readonly #saying = h('span', { hidden: true })
  readonly #heading = h('span')
  readonly #title = h('h2', { id: 'title', part: 'heading', tabindex: -1 }, this.#heading)
  readonly #body = h('p', { part: 'body', class: 'body' })
  readonly #scene = h('div')
  readonly #note = h('p', { part: 'note', class: 'note' })
  readonly #spoken = h('p', { class: 'unseen', role: 'status' })
  readonly #caster: Caster
  #client: Client | null = null
  /** The `relay` that the client was made for. `undefined` when the page has set one of its own. */
  #clientOf: string | null | undefined
  /** What is wrong with the `relay` attribute, if anything is. */
  #misnamed: ContrailError | null = null
  #codeLength: Promise<number | null> | null = null
  #player: Player | null = null
  #part: Part | null = null
  #partOf: unknown = null
  #state: ContrailButtonState = 'idle'
  #open = false
  #stopWatching = () => {}

  constructor() {
    super()
    this.#button = h('button', { type: 'button', part: 'button', class: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => this.toggle() },
      h('span', { part: 'icon' }, icon(ICONS.send)),
      h('span', { part: 'label', class: 'label' }, h('slot', {}, 'Send to Contrail'), this.#saying))
    this.#panel = h('div', { part: 'panel', class: 'panel', role: 'dialog', lang: 'en', 'aria-labelledby': 'title', tabindex: -1, popover: 'manual' },
      h('div', { class: 'head' }, this.#title, h('button', { type: 'button', part: 'close', class: 'close', 'aria-label': 'Close', onclick: () => this.close() }, icon(ICONS.close))),
      this.#body, this.#note, this.#scene)
    const root = this.attachShadow({ mode: 'open', delegatesFocus: true })
    if (!sheet) (sheet = new CSSStyleSheet()).replaceSync(CSS)
    root.adoptedStyleSheets = [sheet]
    root.append(this.#button, this.#panel, this.#spoken)
    // The page sees every key in here as one on this element, which no shortcut of a player takes for a box to type in.
    for (const type of ['keydown', 'keypress', 'keyup'] as const) {
      this.#panel.addEventListener(type, event => FOR_THE_PAGE.includes(event.key) || event.stopPropagation())
      this.#button.addEventListener(type, event => PRESSES.includes(event.key) && event.stopPropagation())
    }

    this.#caster = new Caster(() => this.contrail, () => this.#media(), ownCast(() => this.#address()))
    this.#caster.on('view', view => this.#draw(view))
    this.#caster.on('cast', detail => this.#tell('cast', detail))
    this.#caster.on('status', detail => {
      this.#player?.follow(detail)
      this.#tell('status', detail)
    })
    this.#caster.on('end', detail => this.#tell('end', detail))
    this.#caster.on('failure', detail => this.#tell('failure', detail))
  }

  connectedCallback(): void {
    // A page that has set these before this file was there has set them on a plain element.
    for (const name of ['contrail', 'src', 'poster', 'type', 'relay'] as const) {
      if (!Object.hasOwn(this, name)) continue
      const value = this[name]
      delete (this as Partial<Record<typeof name, unknown>>)[name]
      Object.assign(this, { [name]: value })
    }
    // Moved in the page while its panel was open: the browser has closed that, and taken the keyboard out of it.
    if (!this.#open) return
    this.#rise()
    this.#place()
    if (!document.activeElement || document.activeElement === document.body) this.#focus()
  }

  attributeChangedCallback(): void {
    if (this.#open) this.#draw(this.#caster.view)
  }

  disconnectedCallback(): void {
    // Moving it to another place in the page takes it out for a moment.
    queueMicrotask(() => {
      if (this.isConnected) return
      this.close()
      this.#caster.cancel()
    })
  }

  // ---------------------------------------------------------------- what a page can set

  /** `src`, `title`, `poster` and `type`, and what they leave out from the player that `for` names. */
  #media(): Media {
    if (this.#misnamed) throw this.#misnamed
    const video = this.#video()
    const title = this.getAttribute('title') || video?.title || document.title
    const poster = this.poster || video?.poster
    const url = this.#address()
    const type = this.type || (video && [...video.querySelectorAll('source')].find(source => source.src === url)?.type.split(';')[0])
    const at = video && !video.ended && Number.isFinite(video.duration) ? Math.round(video.currentTime * 1000) : 0
    if (video?.mediaKeys) throw new ContrailError('protected')
    if (!url) throw new ContrailError('bad_address', { message: 'the button has no src, and the player it names has no address that a display could open' })
    return { url, ...(title && { title }), ...(poster && { poster: new URL(poster, document.baseURI).href }), ...(type && { mime: type }), ...(at && { startAt: at }) }
  }

  /** The address that a display can open. Players that load a stream piece by piece only know one that works here. */
  #address(): string | null {
    const own = this.src
    if (own) return URL.canParse?.(own, document.baseURI) === false ? null : new URL(own, document.baseURI).href
    const playing = this.#video()?.currentSrc ?? ''
    return /^https?:/.test(playing) ? playing : null
  }

  #video(): HTMLVideoElement | null {
    const id = this.getAttribute('for')
    const found = id && (this.getRootNode() as Document | ShadowRoot).getElementById?.(id)
    return found instanceof HTMLMediaElement ? (found as HTMLVideoElement) : null
  }

  /** Frameworks take a value away with `null` or `undefined`. */
  #put(name: string, value: string | null | undefined): void {
    if (value == null) this.removeAttribute(name)
    else this.setAttribute(name, value)
  }

  get src(): string { return this.getAttribute('src') ?? '' }
  set src(value: string | null | undefined) { this.#put('src', value) }
  get poster(): string { return this.getAttribute('poster') ?? '' }
  set poster(value: string | null | undefined) { this.#put('poster', value) }
  /** The type of what `src` leads to, such as `video/mp4`. The display finds out by itself without it. */
  get type(): string { return this.getAttribute('type') ?? '' }
  set type(value: string | null | undefined) { this.#put('type', value) }
  /** The host that codes are looked up on. `contrail.sh` without it. */
  get relay(): string { return this.getAttribute('relay') ?? '' }
  set relay(value: string | null | undefined) { this.#put('relay', value) }

  /** The sender behind the button. Set one of your own to share it with the rest of the page. */
  get contrail(): Client {
    const relay = this.getAttribute('relay')
    if (!this.#client || (this.#clientOf !== undefined && this.#clientOf !== relay && !this.#caster.isBusy)) {
      try {
        this.contrail = clientFor(relay)
      } catch (thrown) {
        // The panel says so, and needs a sender to be drawn with.
        this.contrail = clientFor(null)
        this.#misnamed = ContrailError.from(thrown)
      }
      this.#clientOf = relay
    }
    return this.#client!
  }

  set contrail(client: Client) {
    this.#client = client
    this.#misnamed = null
    this.#clientOf = undefined
    this.#codeLength = null
    this.#partOf = null
  }

  get state(): ContrailButtonState { return this.#state }
  /** The connection to the display, while there is one. */
  get session(): Session | null { return this.#caster.session }
  /** Whether the panel is open. */
  get isOpen(): boolean { return this.#open }

  /** Takes what this button has sent off the display. */
  stop(): void {
    if (this.#state === 'casting') this.#caster.stop()
  }

  // ---------------------------------------------------------------- the panel

  toggle(): void {
    if (this.#open) this.close()
    else this.open()
  }

  open(): void {
    if (this.#open || !this.isConnected) return
    this.#open = true
    // The rest of the code comes while the person reads. If it does not, whatever they do next says so.
    void loadTroubles().then(() => {
      if (!this.#open) return
      this.#caster.check()
      this.#draw(this.#caster.view)
    })
    this.#panel.toggleAttribute('data-open', true)
    this.#rise()
    this.#button.setAttribute('aria-expanded', 'true')
    // The list of displays may have changed.
    this.#codeLength = null
    this.#partOf = null
    this.#draw(this.#caster.view)
    this.#focus()
    const place = () => this.#place()
    const outside = (event: Event) => {
      if (!event.composedPath().includes(this)) this.close()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      this.close()
      this.#button.focus()
    }
    addEventListener('resize', place)
    visualViewport?.addEventListener('resize', place)
    addEventListener('scroll', place, { capture: true, passive: true })
    addEventListener('pointerdown', outside, true)
    addEventListener('keydown', escape)
    this.#stopWatching = () => {
      removeEventListener('resize', place)
      visualViewport?.removeEventListener('resize', place)
      removeEventListener('scroll', place, { capture: true })
      removeEventListener('pointerdown', outside, true)
      removeEventListener('keydown', escape)
    }
    this.dispatchEvent(new Event('open'))
  }

  /** Closes the panel. What is under way goes on. */
  close(): void {
    if (!this.#open) return
    this.#open = false
    this.#stopWatching()
    this.#panel.hidePopover?.()
    this.#panel.toggleAttribute('data-open', false)
    this.#button.setAttribute('aria-expanded', 'false')
    this.#part?.remove?.()
    this.#part = null
    this.#partOf = null
    // A message has been read, and whoever comes back wants to try again.
    if (this.#caster.view.scene === 'trouble' || this.#caster.view.note) this.#caster.cancel()
    this.dispatchEvent(new Event('close'))
  }

  /** Over everything else on the page. */
  #rise(): void {
    try {
      this.#panel.showPopover?.()
    } catch {
      // It is there already.
    }
  }

  /** Under the button, or over it when there is more room, and never off the side. */
  #place(): void {
    const { style } = this.#panel
    const at = this.#button.getBoundingClientRect()
    const { offsetWidth: width, offsetHeight: height } = this.#panel
    const room = { width: document.documentElement.clientWidth, height: innerHeight }
    const under = at.bottom + GAP
    const over = at.top - GAP - height
    const top = under + height + GAP <= room.height || over < GAP ? Math.min(under, Math.max(GAP, room.height - height - GAP)) : over
    // On a phone the panel is at the foot of the window, and the keyboard comes up over that.
    const seen = visualViewport
    style.setProperty('--keyboard', `${seen && seen.scale === 1 ? Math.max(0, innerHeight - seen.height - seen.offsetTop) : 0}px`)
    style.left = `${Math.max(GAP, Math.min(at.left, room.width - width - GAP))}px`
    style.top = `${top}px`
  }

  #draw(view: View): void {
    const known = this.contrail.devices.length > 0
    const { title, body } = heading(view, { me: this.contrail.name, site: this.contrail.relay, known, title: this.getAttribute('title') || document.title })
    this.#reflect(view)
    const saying = onButton(view, title)
    setText(this.#saying, saying)
    show(this.#saying, saying !== '')
    show(this.#button.querySelector('slot')!, saying === '')

    if (this.#open) {
      setText(this.#heading, keepTogether(title, view.device?.name))
      setText(this.#body, body)
      show(this.#body, body !== '')
      const note = covered(view)
      setText(this.#note, note)
      show(this.#note, note !== '')
      const make = PARTS[view.scene]
      const changed = make !== this.#partOf
      if (changed) {
        this.#part?.remove?.()
        this.#codeLength ??= this.contrail.codeLength().catch(() => null)
        const around: Around = { caster: this.#caster, client: this.contrail, codeLength: this.#codeLength }
        this.#partOf = make
        this.#part = make(around)
        const held = this.#panel.contains(this.shadowRoot!.activeElement)
        this.#scene.replaceChildren(this.#part.el)
        this.#part.update(view)
        if (held) this.#focus()
      } else {
        this.#part?.update(view)
      }
      this.#place()
    }
    const reading = this.#open && this.shadowRoot!.activeElement === this.#title
    this.#say(reading ? body : `${title}. ${body}`)
  }

  /** The keyboard goes where the person has to act next, and otherwise to the heading. */
  #focus(): void {
    (this.#part?.focus ?? this.#title).focus({ preventScroll: true })
  }

  /** Read out when it is new, also while the panel is closed. */
  #say(text: string): void {
    if (this.#open || this.#state !== 'idle') setText(this.#spoken, text)
  }

  /** Without the attribute it is idle: a page that a server has rendered finds its button as it was sent. */
  #reflect(view: View): void {
    const state = STATES[view.scene]
    const session = this.#caster.session
    if (state === 'casting' && !this.#player && session) {
      const video = this.#video()
      if (video) this.#player = new Player(video, session, doing => void doing.catch(() => {}))
    } else if (state !== 'casting' && this.#player) {
      this.#player.leave()
      this.#player = null
    }
    this.#button.classList.toggle('is-on', state === 'casting')
    if (state === this.#state) return
    this.#state = state
    this.setAttribute('state', state)
    this.#tell('statechange', { state })
  }

  #tell(type: string, detail: unknown): void {
    this.dispatchEvent(new CustomEvent(type, { detail }))
  }

  override addEventListener<E extends keyof ContrailButtonEventMap>(type: E, listener: (event: ContrailButtonEventMap[E]) => void, options?: boolean | AddEventListenerOptions): void
  override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void
  override addEventListener(type: string, listener: unknown, options?: boolean | AddEventListenerOptions): void {
    super.addEventListener(type, listener as EventListener, options)
  }

  override removeEventListener<E extends keyof ContrailButtonEventMap>(type: E, listener: (event: ContrailButtonEventMap[E]) => void, options?: boolean | EventListenerOptions): void
  override removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void
  override removeEventListener(type: string, listener: unknown, options?: boolean | EventListenerOptions): void {
    super.removeEventListener(type, listener as EventListener, options)
  }
}

/** Stops a short name from being split over two lines. */
const keepTogether = (text: string, name: string | null | undefined): string =>
  name && name.length <= 18 ? text.replaceAll(name, name.replaceAll(' ', '\u00a0')) : text

/** What the buttons of this tab have sent: the address, and the cast. */
function sent(): Record<string, string> {
  try {
    return { ...(JSON.parse(sessionStorage.getItem(OWN) ?? '{}') as Record<string, string>) }
  } catch {
    return {}
  }
}

/** The last cast of an address, so that a page that was loaded again finds its film where it is and does not start it over. */
function ownCast(address: () => string | null): OwnCast {
  let last: string | null = null
  return {
    get sid() {
      return sent()[address() ?? ''] ?? null
    },
    set sid(sid) {
      const all = sent()
      // The page may have given the button another address since.
      delete all[last ?? address() ?? '']
      last = sid && address()
      if (sid && last) all[last] = sid
      try {
        sessionStorage.setItem(OWN, JSON.stringify(all))
      } catch {
        // It then starts from the beginning after a reload.
      }
    },
  }
}

declare global {
  interface HTMLElementTagNameMap { 'contrail-button': ContrailButton }
}
