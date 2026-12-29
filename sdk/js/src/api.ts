/**
 * The Contrail sender interface: find a display, connect to it, show something on it.
 *
 * ```ts
 * const device = await contrail.pair(link)          // or contrail.pairCode('K7 4M9X')
 * const session = await contrail.connect(device)
 * session.on('status', status => remote.update(status))
 * await session.mirror(stream)                      // or cast({ url }), or castFile(file)
 * ```
 *
 * Nothing in here touches a page. Every call that fails rejects with a
 * {@link ContrailError}, whose `reason` is one of a closed set. What goes wrong with a cast
 * later on comes as an `end` of its session.
 */

import type { ContrailError } from './error.ts'

export { ContrailError, type FailureDetails, type FailureReason } from './error.ts'

/** What can be put on a display. */
export type Mode = 'url' | 'mirror' | 'file'

/** A display this sender can connect to. Two of them are the same display when their `id` is. */
export interface Device {
  readonly id: string
  /**
   * What the display calls itself. `null` until it has said so, which on first
   * contact is when {@link Contrail.connect} resolves.
   */
  readonly name: string | null
  /** Whether the two know each other already, so that the display lets this sender in without asking anyone. */
  readonly known: boolean
}

export interface ContrailEvents {
  /** {@link Contrail.discover} has found a display. Comes once for each. */
  device: Device
  /** The list of known displays changed. */
  devices: readonly Device[]
  /**
   * A display that was reached cannot be used any more, although nobody has called
   * {@link Contrail.connect} yet. Most often its code has changed.
   */
  lost: { readonly device: string; readonly error: ContrailError }
}

export interface ConnectOptions {
  /** Aborting it rejects with `cancelled` and takes the question off the display. */
  signal?: AbortSignal
  /**
   * `false` for a look at what is on: nothing appears on the display. One that would have to ask somebody first
   * rejects with `forgotten`. After that, {@link Contrail.pair} and {@link Contrail.pairCode} reach it as a new one.
   */
  ask?: boolean
}

/** Stops the subscription it came from. */
export type Unsubscribe = () => void

export interface Contrail {
  /** This sender's own device ID. It is `owner.id` in the status of its own casts. `null` until the engine has loaded. */
  readonly id: string | null
  /** The host that typed codes are looked up on when none is named. */
  readonly relay: string
  /**
   * What displays call this sender, such as "Chrome on Mac". At most 64 bytes. Setting it is remembered,
   * and a display that is connected hears it at once.
   */
  name: string
  /** Displays this sender can come back to without a code, the last one used first. */
  readonly devices: readonly Device[]

  /**
   * Loads the engine, a WebAssembly file of about 145 KB, now rather than when it is first needed.
   * Rejects with `page_broken` when it does not come, and the next call tries again.
   */
  load(): Promise<void>

  /**
   * Says which displays there are: a `device` event for each, now and later.
   *
   * A browser cannot look around on the local network, so there these are only the displays
   * that this browser has been let in to before, whether or not they are switched on. New ones
   * come with {@link pair} and {@link pairCode}.
   */
  discover(): Promise<readonly Device[]>

  /**
   * Reaches the display behind a scanned link and proves that the link is right.
   *
   * Nothing appears on the display yet. It asks to let this sender in only once
   * {@link connect} is called, so an app can call `pair` as soon as a link opens
   * and `connect` when the person decides to share.
   */
  pair(link: string): Promise<Device>

  /**
   * The same for a typed code. Spaces, dashes, case and look-alike letters do not matter.
   *
   * Every call uses up one of the display's few guesses when the code is wrong,
   * so call it once for each time a person types a code, and never retry by yourself.
   */
  pairCode(code: string, relay?: string): Promise<Device>

  /**
   * How many characters the longest code has that `relay` gives out now, so that a form
   * can tell when a code is complete. `null` when the relay does not say.
   */
  codeLength(relay?: string): Promise<number | null>

  /**
   * Opens a session. Resolves once the display has answered and said its name, which
   * is before anyone has let this sender in: watch {@link Session.approval}.
   */
  connect(device: Device, options?: ConnectOptions): Promise<Session>

  /** Lets go of a display that `pair` or `pairCode` has reached, when nobody is going to `connect`. */
  release(device: Device): void

  /** Removes a display from {@link devices}, and asks it to forget this sender too. */
  forget(device: Device): Promise<void>

  on<E extends keyof ContrailEvents>(event: E, handler: (value: ContrailEvents[E]) => void): Unsubscribe
}

/** Where the display is with letting this sender in. */
export type Approval =
  /** It is asking about someone else first, or has not said yet. */
  | { readonly state: 'waiting' }
  /**
   * It is asking now. With `screen`, someone at the display presses a button. With
   * `number`, it shows two digits for {@link Session.answer}. `until` is on the clock
   * of `performance.now()`.
   */
  | { readonly state: 'asking'; readonly method: 'screen' | 'number'; readonly until: number }
  /** `remembered` says whether the display will know this sender next time. */
  | { readonly state: 'accepted'; readonly remembered: boolean }
  | { readonly state: 'denied'; readonly error: ContrailError }

/** What a display can do: the `caps` message, PROTOCOL.md section 10.4. */
export interface Caps {
  readonly modes: readonly string[]
  readonly video?: readonly { codec: string; width: number; height: number; fps: number }[]
  readonly audio?: readonly string[]
  readonly mime?: readonly string[]
  readonly screen?: { width: number; height: number }
  readonly volume?: boolean
  readonly features?: readonly string[]
}

export type PlayState = 'idle' | 'connecting' | 'loading' | 'playing' | 'paused' | 'buffering' | 'ended' | 'error'

/** What is on the display: the `status` message, PROTOCOL.md section 10.5. Times are in milliseconds. */
export interface Status {
  readonly rev: number
  readonly state: PlayState
  /** Absent when idle. */
  readonly session?: {
    readonly sid: string
    readonly mode: string
    readonly owner: { readonly id: string; readonly name: string }
  }
  readonly media?: {
    readonly title?: string
    /** Only the owner of the cast gets this. */
    readonly poster?: string
    readonly mime?: string
    readonly duration?: number
    /** Where it was when the message was sent. {@link Session.position} counts on from there. */
    readonly position: number
    readonly live: boolean
    readonly seekable: boolean
  }
  readonly volume: { readonly level: number; readonly muted: boolean }
  /** Present while nobody can see the cast. A value other than these two counts as hidden as well. */
  readonly hidden?: 'page' | 'display_off' | (string & {})
  /** Present when `state` is `error`. */
  readonly error?: { readonly code: string; readonly message: string }
}

/** Something to play from an address. The display fetches it by itself. */
export interface Media {
  /** `http` or `https`. */
  url: string
  title?: string
  poster?: string
  mime?: string
  /** Where to start, in milliseconds, such as `video.currentTime * 1000`. */
  startAt?: number
  /** Load without playing. */
  paused?: boolean
}

export interface ShowOptions {
  /** Shown on the display and to its other senders. */
  title?: string
  /**
   * The `sid` of someone else's cast that the person agreed to replace. Without it,
   * showing something while someone else is rejects with `busy`, which carries the
   * `owner` to name and the `sid` to pass here.
   */
  takeover?: string
}

export interface MirrorOptions extends ShowOptions {
  /** `sharp` keeps text readable and drops frames first. `smooth` does it the other way round. */
  prefer?: 'sharp' | 'smooth'
}

/** This sender's own cast. */
export interface Mine {
  readonly sid: string
  readonly mode: Mode
  /** A mirror that is paused: the display keeps the last picture. Always `false` for the other modes. */
  readonly held: boolean
}

/** How this sender's own cast ended. */
export interface CastEnd {
  readonly mode: Mode
  /**
   * `done`: this sender ended it, or the stream it was mirroring stopped.
   * `ended`: the media was over. `replaced`: something else took its place, which is
   * this sender's own when there is no `by`.
   * `stopped`: another sender pressed stop. `receiver`: someone ended it at the display.
   * `timeout`: it was paused or unchanged for an hour. `error`: it failed, see `error`.
   * That one comes as soon as `status` says so, although the display keeps the
   * session for another ten seconds.
   */
  readonly reason: 'done' | 'ended' | 'replaced' | 'stopped' | 'receiver' | 'timeout' | 'error'
  readonly by?: string
  readonly error?: ContrailError
}

export interface SessionEvents {
  approval: Approval
  caps: Caps
  status: Status
  /** The display has another name now. */
  device: Device
  /** This sender's own cast started, was held or continued, or is gone (`null`). */
  mine: Mine | null
  /** This sender's own cast ended. Comes after the `mine` that is `null`. */
  end: CastEnd
  /** `down` while the connection is being made again, before the display has let this sender in as well. It comes back by itself, or the session closes. */
  connection: 'up' | 'down'
  /** The session is over. `null` when {@link Session.end} was called. */
  closed: ContrailError | null
}

/**
 * A connection to one display.
 *
 * `cast`, `mirror` and `castFile` may be called at once. They wait until the
 * display has let this sender in, and reject if it does not.
 */
export interface Session {
  /** The display, with its name. */
  readonly device: Device
  readonly approval: Approval
  /** `null` until the display has let this sender in. So is {@link status}. */
  readonly caps: Caps | null
  readonly status: Status | null
  readonly mine: Mine | null
  readonly connection: 'up' | 'down'
  /**
   * `true` while the connection is `down` because the display has said that it is being switched off.
   * It may only be restarting, so it is still looked for.
   */
  readonly off: boolean
  /** The position of what is on the display at this moment, in milliseconds. */
  readonly position: number

  /** Gives the two digits that the display shows. Rejects with `wrong_number` when there is another try. */
  answer(number: string): Promise<void>

  /** Gives up what `cast`, `mirror` or `castFile` has not finished starting. That rejects with `cancelled`. */
  cancel(): void

  /**
   * Plays something from an address. It goes on when this sender leaves.
   *
   * Resolves when the display has taken the address, which is before it has opened it. What it
   * then cannot open or play comes as an `end` whose `reason` is `error`.
   */
  cast(media: Media, options?: ShowOptions): Promise<void>
  /** Shows a live stream until its video track ends. Resolves when it is on the display. */
  mirror(stream: MediaStream, options?: MirrorOptions): Promise<void>
  /** Plays a file from this device. It stops when this sender leaves. */
  castFile(file: File | Blob, options?: ShowOptions): Promise<void>

  /**
   * These act on whatever is on the display, whoever put it there, like a remote
   * control. On this sender's own mirror, `pause` and `play` are done here: the
   * display keeps the last picture, and nothing more is sent until `play`.
   */
  play(): Promise<void>
  pause(): Promise<void>
  /** To a position in milliseconds. */
  seek(position: number): Promise<void>
  /** `level` is from 0 to 100. */
  volume(change: { level?: number; muted?: boolean }): Promise<void>
  /** Takes whatever is on the display off it, whoever put it there. */
  stop(): Promise<void>

  /**
   * Leaves. Ends this sender's own mirror or file, withdraws a question that is still
   * up, and lets a cast from an address play on. Whatever is still under way rejects
   * with `cancelled`, and so does whatever is asked for later. A page that goes away
   * does all this by itself.
   */
  end(): void

  on<E extends keyof SessionEvents>(event: E, handler: (value: SessionEvents[E]) => void): Unsubscribe
}

/**
 * Somewhere to keep text, such as `localStorage` or the storage of a browser extension.
 * Whoever can read it can cast to the displays in it, and `contrail.identity` is a private key.
 */
export interface ContrailStorage {
  get(key: string): string | null | undefined | Promise<string | null | undefined>
  set(key: string, value: string): void | Promise<void>
  /** Calls `changed` with the key when something else has written to this storage. */
  watch?(changed: (key: string) => void): void
}

export interface ContrailOptions {
  /**
   * The host that typed codes are looked up on, or its whole address. `contrail.sh` when none is named.
   * `new Contrail` throws when it is neither.
   */
  relay?: string
  /** For this sender's keys, its name and the displays that know it. `localStorage` when there is none. */
  storage?: ContrailStorage
  /** For displays that let this sender in only once. `sessionStorage`, or memory when `storage` is given. */
  visitStorage?: ContrailStorage
  /** Where the WebAssembly file is, for bundlers that do not follow `new URL(…, import.meta.url)`. The first one counts. */
  wasm?: string | URL | Response | BufferSource | WebAssembly.Module
  /** The name and version of the program, such as `slides/2.1`, for whoever looks at the logs of a display. */
  app?: string
  /** `relay` sends video through the TURN server only. For tests, and for people who must not show their address. */
  iceTransportPolicy?: RTCIceTransportPolicy
}
