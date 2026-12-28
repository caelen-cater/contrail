/** What is in the panel of the button: one part for each scene, built when it comes up and told about every change. */
import type { Contrail } from '../api.ts'
import type { Caster, Scene, View } from './caster.ts'
import { findLink, isWhole, readCode, type Typed } from './code.ts'
import { h, icon, setText, show } from './dom.ts'
import { ICONS } from './icons.ts'
import { clock, explain, NOT_WHOLE, spokenTime, straying } from './words.ts'

export interface Around {
  readonly caster: Caster
  readonly client: Contrail
  /** How long the codes of this relay are, once it has said. */
  readonly codeLength: Promise<number | null>
}

export interface Part {
  readonly el: HTMLElement
  update(view: View): void
  /** Where the keyboard should be when this part comes up, if not at the heading. */
  readonly focus?: HTMLElement
  remove?(): void
}

const button = (part: string, className: string, onclick: () => void, ...children: (Node | string)[]) =>
  h('button', { type: 'button', part, class: className, onclick }, ...children)

/** Scenes with the same part keep it, focus and all. */
export const PARTS: Readonly<Record<Scene, (around: Around) => Part>> = {
  pick, connecting: wait, queue: wait, approve: wait, number, replace, remote, trouble,
}

function pick({ caster, client, codeLength }: Around): Part {
  let typed: Typed = readCode('', 0)
  let longest: number | null = null
  let hint = ''
  const devices = h('ul', { part: 'displays', class: 'displays' }, ...client.devices.map(device => h('li', {},
    button('display', '', () => void caster.pick(device), h('span', {}, device.name || 'A display without a name'), icon(ICONS.next)))))
  const input = h('input', {
    part: 'code', id: 'code', type: 'text', autocomplete: 'off', autocapitalize: 'characters', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'go', 'aria-describedby': 'problem',
    oninput: (event: InputEvent) => {
      const link = findLink(input.value)
      if (link) return void caster.open(link)
      const { length } = typed.chars
      typed = readCode(input.value, input.selectionStart ?? input.value.length)
      input.value = typed.shown
      input.setSelectionRange(typed.caret, typed.caret)
      hint = typed.stray ? straying(typed.stray) : ''
      edited = true
      draw()
      if (isWhole(typed, longest, event.inputType === 'insertFromPaste' || typed.chars.length > length + 1) === 'yes') send()
    },
  })
  // The same text on top of the box with its letters unseen, so that the trail falls where the gap is, in whatever font is there.
  const [first, second] = [h('span'), h('span')]
  const dash = h('span', { class: 'dash', hidden: true }, ' ')
  const problem = h('p', { id: 'problem', part: 'problem', class: 'problem', 'aria-live': 'polite' })
  const connect = h('button', { type: 'submit', part: 'main connect', class: 'main' })
  const form = h('form', { class: 'scene', novalidate: true, onsubmit: (event: SubmitEvent) => {
    event.preventDefault()
    if (isWhole(typed, null, false) !== 'no') return send()
    hint = NOT_WHOLE
    draw()
    input.focus()
  } },
  h('div', { class: 'code' },
    h('label', { part: 'label', class: client.devices.length ? 'kicker' : 'unseen', for: 'code' }, client.devices.length ? 'Code on another display' : 'Code on the display'),
    h('div', { class: 'box' }, input, h('span', { class: 'over', 'aria-hidden': 'true' }, first, dash, second))),
  problem, connect)
  let view = caster.view
  let edited = false

  // It may come after the last character.
  void codeLength.then(length => {
    longest = length
    if (edited && isWhole(typed, longest, false) === 'yes') send()
  })

  function send(): void {
    edited = false
    void caster.type(typed.chars).then(() => {
      // Selected, so that typing starts afresh and a single wrong letter can still be mended.
      if (view.codeError) input.select()
    })
  }

  function draw(): void {
    const { checking, codeError } = view
    const said = codeError && !edited ? explain(codeError, null, client.relay) : null
    setText(problem, hint || (said ? `${said.title}. ${said.body}` : ''))
    input.setAttribute('aria-invalid', String(Boolean(problem.textContent)))
    input.readOnly = checking
    const [front = '', back] = input.value.split(' ')
    setText(first, front)
    setText(second, back ?? '')
    show(dash, back !== undefined)
    setText(connect, checking ? 'Connecting' : 'Connect')
    connect.classList.toggle('is-early', isWhole(typed, null, false) === 'no')
  }

  return {
    el: h('div', {}, client.devices.length > 0 && devices, form),
    update(next) {
      view = next
      draw()
    },
    // On a phone the keyboard would cover the list of displays, which is the quicker way.
    ...((!client.devices.length || matchMedia('(pointer: fine)').matches) && { focus: input }),
  }
}

/** A line with a light on it. `until` is on the clock of `performance.now()`. */
export function trail(): { el: HTMLElement; set(until: number | null): void } {
  const light = h('b')
  const el = h('div', { part: 'progress', class: 'trail', 'aria-hidden': 'true' }, light)
  let shown: number | null | undefined
  let running: Animation | undefined
  return {
    el,
    set(until) {
      if (until === shown) return
      shown = until
      running?.cancel()
      el.classList.toggle('is-under-way', until === null)
      if (until === null) return
      const left = Math.max(0, until - performance.now())
      const from = (1 - Math.min(1, left / 60_000)) * -100
      running = light.animate([{ transform: `translateX(${from}%)` }, { transform: 'translateX(-100%)' }], { duration: left, fill: 'forwards' })
    },
  }
}

const endOf = ({ approval }: View): number | null => (approval?.state === 'asking' ? approval.until : null)

function wait({ caster }: Around): Part {
  const line = trail()
  return {
    el: h('div', { class: 'scene' }, line.el, button('secondary cancel', 'quiet', () => caster.cancel(), 'Cancel')),
    update: view => line.set(view.scene === 'approve' ? endOf(view) : null),
  }
}

function number({ caster }: Around): Part {
  const line = trail()
  const places = [h('i'), h('i')]
  const problem = h('p', { id: 'problem', part: 'problem', class: 'problem', 'aria-live': 'assertive' })
  const draw = () => places.forEach((place, at) => {
    setText(place, input.value[at] ?? '')
    place.classList.toggle('is-next', at === input.value.length)
  })
  const input = h('input', {
    part: 'number', type: 'text', inputmode: 'numeric', maxlength: 2, autocomplete: 'off', 'aria-label': 'Number on the display', 'aria-describedby': 'problem',
    oninput: () => {
      input.value = input.value.replace(/\D/g, '')
      draw()
      if (input.value.length === 2) void caster.answer(input.value)
    },
  })
  draw()
  return {
    // The digits of most typefaces are of many widths. Each has a place of its own, and the box to type in lies over both.
    el: h('div', { class: 'scene' }, h('div', { class: 'digits' }, h('span', { 'aria-hidden': 'true' }, ...places), input), problem, line.el,
      button('secondary cancel', 'quiet', () => caster.cancel(), 'Cancel')),
    update(view) {
      line.set(endOf(view))
      setText(problem, view.numberWrong ? 'That is not the number. Look again.' : '')
      input.setAttribute('aria-invalid', String(view.numberWrong))
      if (view.numberWrong && input.value.length === 2) {
        input.value = ''
        draw()
      }
    },
    focus: input,
  }
}

function replace({ caster }: Around): Part {
  return {
    el: h('div', { class: 'scene' },
      button('main replace', 'main', () => void caster.takeOver(), 'Replace it'),
      button('secondary keep', 'quiet', () => caster.cancel(), 'Leave it on')),
    update() {},
  }
}

function trouble({ caster, client }: Around): Part {
  const again = button('main retry', 'main', () => caster.retry())
  const other = button('secondary other', 'quiet', () => caster.cancel(), 'Use another display')
  return {
    el: h('div', { class: 'scene' }, again, other),
    update({ error, device }) {
      if (!error) return
      const label = explain(error, device?.name ?? null, client.relay).again
      setText(again, label ?? '')
      show(again, Boolean(label))
      show(other, label === 'Try again' && client.devices.length > 1)
    },
  }
}

// ------------------------------------------------------------------ the remote control

/** How long to trust what was asked for before going back to what the display says. */
const PATIENCE = 1500
const STEP = 10

/**
 * A slider that follows the display, which may change because of someone else, except while
 * a finger is on it and for a moment after, until the display has caught up.
 */
export function slider(part: string, label: string, send: (value: number) => void, live: boolean) {
  let wanted: number | null = null
  let until = 0
  let sent = 0
  const el = h('input', {
    type: 'range', part, class: 'slider', min: 0, max: 100, step: 1, 'aria-label': label,
    oninput: () => {
      wanted = el.valueAsNumber
      until = Infinity
      paint()
      if (!live || performance.now() - sent < 120) return
      sent = performance.now()
      send(wanted)
    },
    onchange: () => ask(el.valueAsNumber),
  })
  const paint = () => el.style.setProperty('--fill', `${(el.valueAsNumber / Number(el.max)) * 100}%`)

  function ask(value: number): void {
    wanted = Math.min(Math.max(0, value), Number(el.max))
    until = performance.now() + PATIENCE
    el.value = String(wanted)
    paint()
    send(wanted)
  }

  return {
    el,
    ask,
    /** `near` counts as caught up. Returns what it shows. */
    follow(actual: number, near: number): number {
      if (wanted !== null && until !== Infinity && (performance.now() > until || Math.abs(actual - wanted) <= near)) wanted = null
      if (until !== Infinity || wanted === null) el.value = String(wanted ?? actual)
      paint()
      return wanted ?? actual
    },
  }
}

function remote({ caster }: Around): Part {
  const seek = slider('seek', 'Position', value => caster.seek(value * 1000), false)
  const volume = slider('volume', 'Volume', value => caster.volume({ level: value, ...(value > 0 && caster.view.status?.volume.muted && { muted: false }) }), true)
  const [now, total] = [h('span', { part: 'time' }), h('span', { part: 'time' })]
  const times = h('div', { class: 'times', 'aria-hidden': 'true' }, now, total)
  const [playing, paused, loud, muted] = [icon(ICONS.pause), icon(ICONS.play), icon(ICONS.loud), icon(ICONS.muted)]
  const isRunning = () => ['playing', 'buffering', 'loading', 'connecting'].includes(caster.view.status?.state ?? '')
  const toggle = button('play', 'play', () => (isRunning() ? caster.pause() : caster.play()), playing, paused)
  const jump = (by: number, text: string, label: string) => {
    const el = button('jump', 'jump', () => seek.ask(seconds() + by), text)
    el.setAttribute('aria-label', label)
    return el
  }
  const jumps = [jump(-STEP, `−${STEP}`, `Back ${STEP} seconds`), jump(STEP, `+${STEP}`, `Forward ${STEP} seconds`)] as const
  const transport = h('div', { class: 'transport', role: 'group', 'aria-label': 'Playback' }, jumps[0], toggle, jumps[1])
  const mute = button('mute', 'mute', () => caster.volume({ muted: !caster.view.status?.volume.muted }), loud, muted)
  const sound = h('div', { class: 'volume' }, mute, volume.el)
  const stop = button('stop', 'stop', () => caster.stop(), icon(ICONS.stop), 'Stop')
  const film = h('div', {}, seek.el, times)
  const seconds = () => (caster.session?.position ?? 0) / 1000

  // Whole seconds are too small a step for a key, on a film of two hours.
  seek.el.addEventListener('keydown', event => {
    const by = { ArrowLeft: -STEP, ArrowDown: -STEP, ArrowRight: STEP, ArrowUp: STEP }[event.key]
    if (!by) return
    event.preventDefault()
    seek.ask(seconds() + by)
  })

  function tick(): void {
    const media = caster.view.status?.media
    const duration = media?.duration
    show(film, Boolean(duration))
    if (!duration) return
    seek.el.max = String(Math.max(1, Math.floor(duration / 1000)))
    seek.el.disabled = !media.seekable
    const at = seek.follow(Math.floor(Math.min(seconds(), duration / 1000)), 1.5) * 1000
    setText(now, clock(at, duration))
    setText(total, clock(duration))
    seek.el.setAttribute('aria-valuetext', `${spokenTime(at)} of ${spokenTime(duration)}`)
  }

  const timer = setInterval(tick, 250)
  return {
    el: h('div', { class: 'scene' }, film, transport, h('div', { class: 'foot' }, sound, stop)),
    update({ status, hasVolume }) {
      const media = status?.media
      const picture = media?.mime?.startsWith('image/')
      tick()
      show(transport, Boolean(media && !picture) && status?.state !== 'ended')
      for (const el of jumps) show(el, Boolean(media?.seekable))
      show(playing, isRunning())
      show(paused, !isRunning())
      toggle.setAttribute('aria-label', isRunning() ? 'Pause' : 'Play')
      show(sound, hasVolume && Boolean(status) && !picture)
      if (!status) return
      const { level, muted: silent } = status.volume
      const shown = volume.follow(silent ? 0 : level, 0)
      volume.el.setAttribute('aria-valuetext', silent ? 'Muted' : `${shown} percent`)
      mute.setAttribute('aria-label', silent ? 'Switch the sound on' : 'Mute')
      show(loud, !silent)
      show(muted, silent)
    },
    remove: () => clearInterval(timer),
  }
}

