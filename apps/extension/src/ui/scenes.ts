/** What stands under the heading once a display has been picked: one part for each scene, built when it comes up and told about every change. */
import { h, icon, setText, show } from '@contrail/sdk/src/button/dom.ts'
import { slider, trail } from '@contrail/sdk/src/button/panel.ts'
import { clock, spokenTime } from '@contrail/sdk/src/button/words.ts'
import type { Order, Shown } from '../shown.ts'
import { explain } from '../words.ts'
import { ICONS } from './icons.ts'

export interface Part {
  readonly el: HTMLElement
  update(shown: Shown): void
  /** Where the keyboard should be when this comes up, if not at the heading. */
  readonly focus?: HTMLElement
  remove?(): void
}

type Tell = (order: Order) => void

const button = (className: string, onclick: () => void, ...children: (Node | string)[]) => h('button', { type: 'button', class: className, onclick }, ...children)
const cancel = (tell: Tell) => button('quiet', () => tell({ do: 'cancel' }), 'Cancel')

export function waiting(tell: Tell): Part {
  const line = trail()
  const el = h('div', { class: 'part' }, line.el, cancel(tell))
  return {
    el,
    update({ scene }) {
      // While somebody is asked, the card on the picture has a line of its own.
      show(line.el, scene !== 'approve' && scene !== 'number')
      line.set(null)
    },
  }
}

export function choose(tell: Tell): Part {
  const go = button('main', () => tell({ do: 'choose' }), 'Choose a window or screen')
  return { el: h('div', { class: 'part' }, go, cancel(tell)), update() {}, focus: go }
}

export function replace(tell: Tell): Part {
  return {
    el: h('div', { class: 'part' }, button('main', () => tell({ do: 'take over' }), 'Replace it'), button('quiet', () => tell({ do: 'cancel' }), 'Leave it on')),
    update() {},
  }
}

export function trouble(tell: Tell): Part {
  const again = button('main', () => tell({ do: 'retry' }))
  const other = button('quiet', () => tell({ do: 'cancel' }), 'Back')
  return {
    el: h('div', { class: 'part' }, again, other),
    update({ error, device, site, what }) {
      if (!error) return
      const label = explain(error, device?.name ?? null, site, what?.kind === 'tab').again
      setText(again, label ?? '')
      show(again, Boolean(label))
      show(other, !label || label === 'Try again')
    },
  }
}

// ------------------------------------------------------------------ the remote control

const STEP = 10

const stopButton = (tell: Tell) => button('stop', () => tell({ do: 'stop' }), icon(ICONS.stop), h('span', {}, 'Stop'))

function volumeOf(tell: Tell): { el: HTMLElement; update(shown: Shown): void } {
  let status: Shown['status'] = null
  const bar = slider('volume', 'Volume', level => tell({ do: 'volume', level, ...(level > 0 && status?.volume.muted && { muted: false }) }), true)
  const [loud, muted] = [icon(ICONS.loud), icon(ICONS.muted)]
  const mute = button('round', () => tell({ do: 'volume', muted: !status?.volume.muted }), loud, muted)
  const el = h('div', { class: 'volume' }, mute, bar.el)
  return {
    el,
    update(shown) {
      ({ status } = shown)
      show(el, shown.hasVolume && Boolean(status))
      if (!status) return
      const { level, muted: silent } = status.volume
      const at = bar.follow(silent ? 0 : level, 0)
      bar.el.setAttribute('aria-valuetext', silent ? 'Muted' : `${at} percent`)
      mute.setAttribute('aria-label', silent ? 'Switch the sound on' : 'Mute')
      show(loud, !silent)
      show(muted, silent)
    },
  }
}

/** For a tab, a window or a screen. */
export function live(tell: Tell): Part {
  let held = false
  const [pause, play] = [icon(ICONS.pause), icon(ICONS.play)]
  const label = h('span')
  const hold = button('quiet', () => tell({ do: held ? 'play' : 'pause' }), pause, play, label)
  const volume = volumeOf(tell)
  const here = h('input', { type: 'checkbox', role: 'switch', onchange: () => tell({ do: 'here', on: here.checked }) })
  const hereRow = h('label', { class: 'switch' }, h('span', {}, 'Play the sound here too'), here)
  const stop = stopButton(tell)
  return {
    el: h('div', { class: 'part' }, h('div', { class: 'two' }, hold, stop), volume.el, hereRow),
    update(shown) {
      if (!shown.live) return
      held = shown.live.held
      setText(label, held ? 'Resume' : 'Pause')
      show(pause, !held)
      show(play, held)
      volume.update(shown)
      if (!shown.live.sound) show(volume.el, false)
      show(hereRow, shown.live.here !== null)
      here.checked = shown.live.here ?? false
    },
  }
}

/** For something that the display plays by itself. */
export function film(tell: Tell): Part {
  let shown: Shown | null = null
  const media = () => shown?.status?.media
  const isRunning = () => ['playing', 'buffering', 'loading', 'connecting'].includes(shown?.status?.state ?? '')
  /** Seconds. A status says where it was, and this counts on from there. */
  const place = () => {
    if (!shown) return 0
    const on = shown.status?.state === 'playing' && !media()?.live ? Date.now() - shown.at : 0
    return Math.min(shown.position + on, media()?.duration ?? Infinity) / 1000
  }
  const seek = slider('seek', 'Position', value => tell({ do: 'seek', position: value * 1000 }), false)
  const [now, total] = [h('span'), h('span')]
  const line = h('div', {}, seek.el, h('div', { class: 'times', 'aria-hidden': 'true' }, now, total))
  const [playing, paused] = [icon(ICONS.pause), icon(ICONS.play)]
  const toggle = button('play', () => tell({ do: isRunning() ? 'pause' : 'play' }), playing, paused)
  const jump = (by: number, text: string, label: string) => {
    const el = button('jump', () => seek.ask(place() + by), text)
    el.setAttribute('aria-label', label)
    return el
  }
  const jumps = [jump(-STEP, `−${STEP}`, `Back ${STEP} seconds`), jump(STEP, `+${STEP}`, `Forward ${STEP} seconds`)] as const
  const transport = h('div', { class: 'transport', role: 'group', 'aria-label': 'Playback' }, jumps[0], toggle, jumps[1])
  const volume = volumeOf(tell)
  const stop = stopButton(tell)

  // Whole seconds are too small a step for a key, on a film of two hours.
  seek.el.addEventListener('keydown', event => {
    const by = { ArrowLeft: -STEP, ArrowDown: -STEP, ArrowRight: STEP, ArrowUp: STEP }[event.key]
    if (!by) return
    event.preventDefault()
    seek.ask(place() + by)
  })

  function tick(): void {
    const duration = media()?.duration
    show(line, Boolean(duration))
    if (!duration) return
    seek.el.max = String(Math.max(1, Math.floor(duration / 1000)))
    seek.el.disabled = !media()!.seekable
    const at = seek.follow(Math.floor(place()), 1.5) * 1000
    setText(now, clock(at, duration))
    setText(total, clock(duration))
    seek.el.setAttribute('aria-valuetext', `${spokenTime(at)} of ${spokenTime(duration)}`)
  }

  const timer = setInterval(tick, 250)
  return {
    el: h('div', { class: 'part' }, line, transport, h('div', { class: 'foot' }, volume.el, stop)),
    update(next) {
      shown = next
      const { status } = next
      const picture = media()?.mime?.startsWith('image/')
      tick()
      show(transport, Boolean(media() && !picture) && status?.state !== 'ended')
      for (const el of jumps) show(el, Boolean(media()?.seekable))
      show(playing, isRunning())
      show(paused, !isRunning())
      toggle.setAttribute('aria-label', isRunning() ? 'Pause' : 'Play')
      volume.update(next)
      if (picture) show(volume.el, false)
    },
    remove: () => clearInterval(timer),
  }
}
