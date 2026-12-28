import { clock, spokenTime } from '../../../../web/src/format.ts'
import { positionOf, type Store } from '../state.ts'
import { h, icon, setText, show, type Part } from './common.ts'

/** How long to trust what was asked for before going back to what the display says. */
const PATIENCE = 1500
const KEY_STEP = 10

/**
 * Follows what the display says, which may change because of someone else, except while
 * a slider is held and for a moment after, until the display has caught up.
 */
class Wanted {
  #value: number | null = null
  #until = 0

  hold(value: number): void {
    this.#value = value
    this.#until = Infinity
  }

  letGo(value: number): void {
    this.#value = value
    this.#until = performance.now() + PATIENCE
  }

  get held(): boolean {
    return this.#until === Infinity
  }

  /** The value to show. `close` is how near counts as caught up. */
  or(actual: number, close: number): number {
    if (this.#value === null) return actual
    if (!this.held && (performance.now() > this.#until || Math.abs(actual - this.#value) <= close)) this.#value = null
    return this.#value ?? actual
  }
}

const fill = (input: HTMLInputElement, share: number) => input.style.setProperty('--fill', `${(share * 100).toFixed(2)}%`)

export interface SeekBar extends Part {
  update(): void
  /** Moves by so many seconds. */
  jump(seconds: number): void
}

export function seekBar(store: Store): SeekBar {
  const wanted = new Wanted()
  const now = h('span', { class: 'time' })
  const total = h('span', { class: 'time' })
  const input = h('input', {
    type: 'range', class: 'slider', min: 0, step: 1, 'aria-label': 'Position',
    oninput: () => {
      wanted.hold(input.valueAsNumber)
      update()
    },
    onchange: () => go(input.valueAsNumber),
    onkeydown: (event: KeyboardEvent) => {
      const by = { ArrowLeft: -KEY_STEP, ArrowDown: -KEY_STEP, ArrowRight: KEY_STEP, ArrowUp: KEY_STEP }[event.key]
      if (!by) return
      event.preventDefault()
      jump(by)
    },
  })
  const el = h('div', { class: 'seek' }, input, h('div', { class: 'times', 'aria-hidden': 'true' }, now, total))

  /** Seconds. The slider itself only knows whole ones. */
  const current = () => wanted.or(positionOf(store.value.view) / 1000, 1.5)
  const jump = (seconds: number) => go(Math.min(Math.max(0, current() + seconds), Number(input.max)))

  function go(seconds: number): void {
    wanted.letGo(seconds)
    store.bridge.ask({ do: 'seek', position: Math.round(seconds * 1000) })
    update()
  }

  function update(): void {
    const { playing } = store.value.view
    const duration = playing?.duration
    show(el, Boolean(duration))
    if (!duration) return
    const seconds = Math.min(current(), duration / 1000)
    input.max = String(Math.floor(duration / 1000))
    input.disabled = !playing.seekable
    if (!wanted.held) input.value = String(Math.floor(seconds))
    fill(input, seconds * 1000 / duration)
    setText(now, clock(seconds * 1000, duration))
    setText(total, clock(duration))
    // Once a second would be a stream of chatter for whoever is on the slider.
    if (document.activeElement !== input || wanted.held) input.setAttribute('aria-valuetext', `${spokenTime(seconds * 1000)} of ${spokenTime(duration)}`)
  }

  const timer = setInterval(update, 250)
  return { el, update, jump, remove: () => clearInterval(timer) }
}

export function volumeBar(store: Store): Part & { update(): void } {
  const wanted = new Wanted()
  let sent = 0
  const [loud, muted] = [icon('loud'), icon('muted')]
  const mute = h('button', { type: 'button', class: 'icon-button', onclick: () => {
    store.bridge.ask({ do: 'volume', muted: !store.value.view.playing?.muted })
  } }, loud, muted)
  const input = h('input', {
    type: 'range', class: 'slider', min: 0, max: 100, step: 1, 'aria-label': 'Volume',
    oninput: () => {
      wanted.hold(input.valueAsNumber)
      update()
      if (performance.now() - sent < 120) return
      sent = performance.now()
      send()
    },
    onchange: () => {
      wanted.letGo(input.valueAsNumber)
      send()
      update()
    },
  })
  const el = h('div', { class: 'volume' }, mute, input)

  // Turning the volume up is also how people expect to unmute.
  const send = () => store.bridge.ask({ do: 'volume', level: input.valueAsNumber, ...(input.valueAsNumber > 0 && store.value.view.playing?.muted && { muted: false }) })

  function update(): void {
    const { playing } = store.value.view
    show(el, playing !== null)
    if (!playing) return
    const level = wanted.or(playing.level, 0)
    if (!wanted.held) input.value = String(level)
    fill(input, playing.muted ? 0 : level / 100)
    input.setAttribute('aria-valuetext', playing.muted ? 'Muted' : `${level} percent`)
    mute.setAttribute('aria-label', playing.muted ? 'Switch the sound on' : 'Mute')
    loud.toggleAttribute('hidden', playing.muted)
    muted.toggleAttribute('hidden', !playing.muted)
  }

  return { el, update }
}
