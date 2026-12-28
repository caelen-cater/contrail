/**
 * The page's own player while its film is on a display. It plays along without sound, so that
 * whatever the page has built on it goes on working: its controls act on the display, and what
 * somebody else does on the display shows here.
 */
import type { Session, Status } from '../api.ts'

/** How far apart the two may be before the page's player jumps. Seconds. */
const APART = 1.5
const LOOK_EVERY = 1000
/** An event that follows from what was done here comes within this time. */
const ECHO = 700

type Remote = Pick<Session, 'position' | 'status' | 'play' | 'pause' | 'seek' | 'volume'>

export class Player {
  readonly #video: HTMLVideoElement
  readonly #session: Remote
  readonly #act: (doing: Promise<void>) => void
  readonly #wasMuted: boolean
  readonly #stops: (() => void)[] = []
  /** Whether the page's player should be running, as far as the display is concerned. */
  #runs = false
  /** Where it was last put from here, and when. Its `seeking` event is then no wish of the person's. */
  #put = { at: -1, when: -Infinity }
  /** The person has moved something. Until the display has followed, it is not to be moved back. */
  #askedAt = -Infinity

  constructor(video: HTMLVideoElement, session: Remote, act: (doing: Promise<void>) => void) {
    this.#video = video
    this.#session = session
    this.#act = act
    this.#wasMuted = video.muted
    video.muted = true
    this.#on('play', () => this.#pressed(true))
    this.#on('pause', () => {
      // A film that is over pauses by itself, and so does one in a tab that nobody looks at.
      if (!video.ended && document.visibilityState === 'visible') this.#pressed(false)
    })
    this.#on('seeking', () => this.#moved())
    this.#on('volumechange', () => this.#louder())
    const timer = setInterval(() => this.follow(), LOOK_EVERY)
    this.#stops.push(() => clearInterval(timer))
    this.follow()
  }

  #on(event: string, act: () => void): void {
    this.#video.addEventListener(event, act)
    this.#stops.push(() => this.#video.removeEventListener(event, act))
  }

  /** Makes the page's player do what the display does. */
  follow(status: Status | null = this.#session.status): void {
    const video = this.#video
    if (!status || performance.now() - this.#askedAt < ECHO) return
    this.#runs = status.state === 'playing'
    if (this.#runs && video.paused && !video.ended) void video.play().catch(() => {}) // Some pages may not start one without a click.
    if (!this.#runs && !video.paused) video.pause()
    // One that is still loading would only be thrown back by another jump.
    if (video.seeking || (!video.paused && video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA)) return
    const at = this.#session.position / 1000
    if (!['playing', 'paused'].includes(status.state) || status.media?.live || Math.abs(video.currentTime - at) < APART) return
    this.#put = { at, when: performance.now() }
    video.currentTime = at
  }

  #pressed(play: boolean): void {
    if (play === this.#runs) return
    this.#runs = play
    this.#askedAt = performance.now()
    this.#act(play ? this.#session.play() : this.#session.pause())
  }

  #moved(): void {
    const { currentTime } = this.#video
    if (Math.abs(currentTime - this.#put.at) < 0.5 && performance.now() - this.#put.when < ECHO) return
    this.#askedAt = performance.now()
    this.#act(this.#session.seek(currentTime * 1000))
  }

  /** Whoever turns the sound on here means the display. The page itself stays quiet. */
  #louder(): void {
    const { muted, volume } = this.#video
    if (muted) return
    this.#video.muted = true
    this.#act(this.#session.volume({ level: Math.round(volume * 100), muted: false }))
  }

  /** Gives the player back with its sound, at the place where the film was. */
  leave(): void {
    for (const stop of this.#stops.splice(0)) stop()
    this.#video.pause()
    this.#video.muted = this.#wasMuted
  }
}
