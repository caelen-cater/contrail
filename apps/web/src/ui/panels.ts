import type { App } from '../app.ts'
import { isPicture, sceneOf, sourcesOf, theirs, troubleOf, type Scene, type Source } from '../state.ts'
import { ANOTHER, explain, inFull, mirrorHints, SOURCES, whyNoScreen, type Around, type Remedy } from '../words.ts'
import { appLink } from '../link.ts'
import { h, setText, show, type Part } from './dom.ts'
import { icon } from './icons.ts'
import { seekBar, volumeBar } from './sliders.ts'

type Panel = Part & { update(): void }

/** Which controls go with which scene. Scenes with the same panel keep it, focus and all. */
export const PANELS: Readonly<Record<Scene, (app: App, around: () => Around) => Panel>> = {
  code: knownDisplays,
  ready: choice,
  choosing: waiting,
  address: addressForm,
  queue: waiting,
  approve: waiting,
  number: waiting,
  replace: replaceQuestion,
  sending: waiting,
  away,
  mirror: mirrorControls,
  remote: remoteControl,
  trouble: remedies,
}

/** Opens the file picker of the system. It has to be in the page for some browsers to keep it alive. */
function filePicker(app: App): { el: HTMLInputElement; open(): void } {
  const el = h('input', {
    type: 'file', accept: 'video/*,image/*,audio/*', hidden: true, 'aria-hidden': 'true', tabindex: -1,
    onchange: () => {
      const file = el.files?.[0]
      el.value = '' // So that picking the same file again counts as a change.
      if (file) void app.shareFile(file)
    },
  })
  return { el, open: () => el.click() }
}

function start(app: App, source: Source, openFiles: () => void): void {
  if (source === 'screen') void app.shareScreen()
  else if (source === 'camera') void app.shareCamera()
  else if (source === 'link') app.openAddressForm()
  else openFiles()
}

/** The one teal button, and the other things that can be shown. */
function choice(app: App): Panel {
  const files = filePicker(app)
  const why = h('p', { class: 'why' })
  const buttons = h('div', { class: 'choice' })
  const el = h('div', { class: 'panel' }, buttons, why, files.el)
  let drawn = ''

  function update(): void {
    const state = app.store.value
    const sources = sourcesOf(state)
    const reason = whyNoScreen(state)
    setText(why, reason ?? '')
    show(why, reason !== null)
    if (sources.join() === drawn) return
    drawn = sources.join()
    const [first, ...others] = sources
    const big = first && h('button', { type: 'button', class: 'primary', 'data-source': first, onclick: () => start(app, first, files.open) },
      icon(first), h('span', {}, SOURCES[first].big))
    buttons.replaceChildren(...[big, others.length > 0 && sourceRow(app, others, files.open)].filter(node => node instanceof Node))
  }

  return { el, update }
}

function sourceRow(app: App, sources: Source[], openFiles: () => void): HTMLElement {
  return h('div', { class: 'sources' }, ...sources.map(source =>
    h('button', { type: 'button', 'data-source': source, 'aria-label': inFull(source), onclick: () => start(app, source, openFiles) },
      icon(source), h('span', {}, SOURCES[source].small))))
}

function knownDisplays(app: App): Panel {
  const list = h('ul', { class: 'known' })
  const el = h('div', {}, h('h2', {}, 'Your displays'), list)
  let drawn = ''
  return {
    el,
    update() {
      const { known } = app.store.value
      // Only when something has changed: whoever is on a button with the keyboard would fall off.
      const next = JSON.stringify(known)
      if (next === drawn) return
      drawn = next
      show(el, known.length > 0)
      list.replaceChildren(...known.map(device => h('li', {},
        h('button', { type: 'button', onclick: () => app.openDevice(device) }, h('span', {}, device.name ?? 'A display without a name'), icon('next')))))
    },
  }
}

function waiting(app: App): Panel {
  const way = h('div', { class: 'way', 'aria-hidden': 'true' })
  const cancel = h('button', { type: 'button', class: 'quiet', onclick: () => app.cancel() }, 'Cancel')
  return {
    el: h('div', { class: 'panel' }, way, cancel),
    // The display shows its own trail while it asks. The one here is for the way to it.
    update: () => show(way, ['sending', 'queue'].includes(sceneOf(app.store.value))),
  }
}

function away(app: App): Panel {
  const leave = h('button', { type: 'button', class: 'quiet', onclick: () => app.goHome() }, ANOTHER.label)
  return { el: h('div', { class: 'panel' }, h('div', { class: 'way', 'aria-hidden': 'true' }), leave), update() {} }
}

function replaceQuestion(app: App): Panel {
  const yes = h('button', { type: 'button', class: 'primary', onclick: () => void app.takeOver() }, h('span', {}, 'Replace it'))
  const no = h('button', { type: 'button', class: 'quiet', onclick: () => app.cancel() }, 'Leave it on')
  return { el: h('div', { class: 'panel' }, yes, no), update() {} }
}

function addressForm(app: App): Panel {
  const input = h('input', {
    id: 'address', class: 'line-input', type: 'url', placeholder: 'https://', autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off',
    spellcheck: 'false', inputmode: 'url', enterkeyhint: 'go', maxlength: 8192, 'aria-describedby': 'address-problem',
  })
  const problem = h('p', { id: 'address-problem', class: 'problem', 'aria-live': 'polite' })
  const el = h('form', { class: 'panel', novalidate: true, onsubmit: (event: SubmitEvent) => {
    event.preventDefault()
    void app.playAddress(input.value)
  } },
  h('div', { class: 'field' }, h('label', { for: 'address', class: 'field-label' }, 'Address'), input, problem),
  h('button', { type: 'submit', class: 'primary' }, h('span', {}, 'Play it')),
  h('button', { type: 'button', class: 'quiet', onclick: () => app.closeAddressForm() }, 'Back'))
  return {
    el,
    update() {
      const { addressWrong } = app.store.value
      setText(problem, addressWrong ? 'That is not a web address. It looks like https://example.org/film.mp4.' : '')
      input.setAttribute('aria-invalid', String(addressWrong))
      if (addressWrong) input.focus()
    },
    focus: () => input.focus(),
  }
}

const stopButton = (label: string, app: App) =>
  h('button', { type: 'button', class: 'quiet stop', onclick: () => app.stop() }, icon('stop'), h('span', {}, label))

function mirrorControls(app: App): Panel {
  const camera = app.store.value.showing?.source === 'camera'
  const stop = stopButton(camera ? 'Stop camera' : 'Stop sharing', app)
  const paused = h('span', {})
  const [pause, play] = [icon('pause'), icon('play')]
  const hold = h('button', { type: 'button', class: 'quiet', onclick: () => app.store.value.mine?.held ? app.play() : app.pause() }, pause, play, paused)
  const volume = volumeBar(app)
  const hints = h('div', { class: 'hints' })
  const el = h('div', { class: 'panel' }, h('div', { class: 'pair' }, stop, hold), volume.el, hints)
  return {
    el,
    update() {
      const state = app.store.value
      const held = Boolean(state.mine?.held)
      setText(paused, held ? 'Resume' : 'Pause')
      pause.toggleAttribute('hidden', held)
      play.toggleAttribute('hidden', !held)
      volume.update()
      const sound = 'capture' in (state.showing ?? {}) && state.showing!.source === 'screen'
        && (state.showing as { capture: { stream: MediaStream } }).capture.stream.getAudioTracks().length > 0
      if (!sound) show(volume.el, false)
      const lines = mirrorHints(state)
      if (hints.childElementCount !== lines.length) hints.replaceChildren(...lines.map(line => h('p', {}, line)))
    },
  }
}

function remoteControl(app: App): Panel {
  const files = filePicker(app)
  const seek = seekBar(app)
  const volume = volumeBar(app)
  const [play, pause] = [icon('play'), icon('pause')]
  const toggle = h('button', { type: 'button', class: 'play', onclick: () => isRunning() ? app.pause() : app.play() }, play, pause)
  const jump = (seconds: number, text: string, label: string) => h('button', {
    type: 'button', class: 'jump', 'aria-label': label,
    onclick: () => app.seek((app.session?.position ?? 0) + seconds * 1000),
  }, text)
  const buttons = h('div', { class: 'transport', role: 'group', 'aria-label': 'Playback' },
    jump(-10, '−10', 'Back 10 seconds'), toggle, jump(10, '+10', 'Forward 10 seconds'))
  const stop = stopButton('Stop', app)
  const more = h('div', { class: 'more' })
  const el = h('div', { class: 'panel' }, h('div', { class: 'player' }, seek.el, buttons, volume.el), stop, more, files.el)
  let drawn = ''

  const isRunning = () => ['playing', 'buffering', 'loading'].includes(app.store.value.status?.state ?? '')

  function update(): void {
    const state = app.store.value
    const { status } = state
    const media = status?.media
    // A screen is held where it comes from. From here it can only be stopped or replaced.
    const moves = Boolean(media && (media.duration || media.live)) && status?.session?.mode !== 'mirror'
    const running = isRunning()
    seek.update()
    volume.update()
    if (isPicture(status)) show(volume.el, false)
    show(buttons, moves && status?.state !== 'ended')
    for (const button of buttons.querySelectorAll<HTMLElement>('.jump')) show(button, Boolean(media?.seekable))
    toggle.setAttribute('aria-label', running ? 'Pause' : 'Play')
    play.toggleAttribute('hidden', running)
    pause.toggleAttribute('hidden', !running)

    const other = theirs(state)
    setText(stop.lastElementChild!, other ? `Stop what ${other.owner} is showing` : 'Stop')
    const sources = sourcesOf(state)
    const key = `${sources.join()}|${other?.owner ?? ''}`
    if (key === drawn) return
    drawn = key
    more.replaceChildren(h('h2', {}, other ? 'Replace it with yours' : 'Show something else'), sourceRow(app, sources, files.open))
  }

  return { el, update, remove: () => seek.remove?.() }
}

function remedies(app: App, around: () => Around): Panel {
  const files = filePicker(app)
  const buttons = h('div', { class: 'choice' })
  let drawn = ''
  const { relay, link } = app.store.value
  const act: Record<Remedy, () => void> = {
    retry: () => app.retry(),
    share_again: () => app.shareAgain(),
    share_other: () => app.shareOther(),
    type_code: () => app.goHome(),
    type_address: () => app.openAddressForm(),
    pick_file: files.open,
    start_over: () => void app.forgetDevice(),
    open_app: () => {
      const address = link && appLink(link, relay)
      if (address) location.href = address
    },
    reload: () => location.reload(),
    home: () => app.goHome(),
  }
  return {
    el: h('div', { class: 'panel' }, buttons, files.el),
    update() {
      const trouble = troubleOf(app.store.value)
      if (!trouble) return
      const { remedies } = explain(trouble, around())
      const next = JSON.stringify(remedies)
      if (next === drawn) return
      drawn = next
      buttons.replaceChildren(...remedies.map(({ do: remedy, label }, at) => h('button', {
        type: 'button', class: at === 0 ? 'primary' : 'quiet', onclick: act[remedy],
      }, h('span', {}, label))))
    },
  }
}
