import type { App } from '../app.ts'
import { clock, spokenTime } from '../format.ts'
import { h, setText, show, type Part } from './dom.ts'
import { icon } from './icons.ts'

/** How long to trust what was asked for before going back to what the status says. */
const PATIENCE = 1500
const KEY_STEP = 10

/**
 * Follows the status, which may change because of someone else, except while a finger
 * is on it and for a moment after, until the display has caught up.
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

  /** The value to show, given what the status says. `close` is how near counts as caught up. */
  or(actual: number, close: number): number {
    if (this.#value === null) return actual
    if (!this.held && (performance.now() > this.#until || Math.abs(actual - this.#value) <= close)) this.#value = null
    return this.#value ?? actual
  }
}

const fill = (input: HTMLInputElement, share: number) => input.style.setProperty('--fill', `${(share * 100).toFixed(2)}%`)

export function seekBar(app: App): Part & { update(): void } {
  const wanted = new Wanted()
  const now = h('span', { class: 'time' })
  const total = h('span', { class: 'time' })
  const input = h('input', {
    type: 'range', class: 'slider', min: 0, step: 1, 'aria-label': 'Position',
    oninput: () => {
      wanted.hold(input.valueAsNumber)
      say(input.valueAsNumber, Number(input.max) * 1000)
      update()
    },
    onfocus: () => say(input.valueAsNumber, Number(input.max) * 1000),
    onchange: () => go(input.valueAsNumber),
    onkeydown: (event: KeyboardEvent) => {
      const by = { ArrowLeft: -KEY_STEP, ArrowDown: -KEY_STEP, ArrowRight: KEY_STEP, ArrowUp: KEY_STEP }[event.key]
      if (!by) return
      event.preventDefault()
      go(Math.min(Math.max(0, current() + by), Number(input.max)))
    },
  })
  const el = h('div', { class: 'seek' }, input, h('div', { class: 'times', 'aria-hidden': 'true' }, now, total))

  /** Seconds. The slider itself only knows whole ones. */
  function current(): number {
    return wanted.or((app.session?.position ?? 0) / 1000, 1.5)
  }

  function go(seconds: number): void {
    wanted.letGo(seconds)
    say(seconds, Number(input.max) * 1000)
    app.seek(seconds * 1000)
    update()
  }

  function update(): void {
    const media = app.store.value.status?.media
    const duration = media?.duration
    show(el, Boolean(duration))
    if (!duration) return
    const seconds = Math.min(current(), duration / 1000)
    input.max = String(Math.floor(duration / 1000))
    input.disabled = !media.seekable
    if (!wanted.held) input.value = String(Math.floor(seconds))
    fill(input, seconds * 1000 / duration)
    setText(now, clock(seconds * 1000, duration))
    setText(total, clock(duration))
    // Once a second would be a stream of chatter for whoever is on the slider.
    if (document.activeElement !== input) say(seconds, duration)
  }

  function say(seconds: number, duration: number): void {
    input.setAttribute('aria-valuetext', `${spokenTime(seconds * 1000)} of ${spokenTime(duration)}`)
  }

  const timer = setInterval(update, 250)
  return { el, update, remove: () => clearInterval(timer) }
}

export function volumeBar(app: App): Part & { update(): void } {
  const wanted = new Wanted()
  let sent = 0
  const loud = icon('loud')
  const muted = icon('muted')
  const mute = h('button', { type: 'button', class: 'icon-button', onclick: () => {
    app.volume({ muted: !app.store.value.status?.volume.muted })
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
  const send = () => app.volume({ level: input.valueAsNumber, ...(input.valueAsNumber > 0 && app.store.value.status?.volume.muted && { muted: false }) })

  function update(): void {
    const { status, caps } = app.store.value
    show(el, Boolean(caps?.volume && status))
    if (!status) return
    const { muted: silent } = status.volume
    const level = wanted.or(status.volume.level, 0)
    if (!wanted.held) input.value = String(level)
    fill(input, silent ? 0 : level / 100)
    input.setAttribute('aria-valuetext', silent ? 'Muted' : `${level} percent`)
    mute.setAttribute('aria-label', silent ? 'Switch the sound on' : 'Mute')
    loud.toggleAttribute('hidden', silent)
    muted.toggleAttribute('hidden', !silent)
  }

  return { el, update }
}
