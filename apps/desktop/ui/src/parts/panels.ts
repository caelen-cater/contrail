import { mediaAddress } from '../../../../web/src/link.ts'
import type { Display, Source, View } from '../bridge.ts'
import type { Shown, Store } from '../state.ts'
import { explain, isPicture, mirrorHints, origin, SOURCES, type Remedy } from '../words.ts'
import { h, icon, setText, show, type Part } from './common.ts'
import { receivePanel, settingsPanel } from './pages.ts'
import { seekBar, volumeBar } from './sliders.ts'

export type Panel = Part & { update(): void }

/** Which controls go with what is shown. Those with the same panel keep it, focus and all. */
export const PANELS: Readonly<Record<Shown, (store: Store) => Panel>> = {
  home: displays,
  several,
  ready: choice,
  choosing: waiting,
  picking: choices,
  region: waiting,
  address: addressForm,
  queue: waiting,
  approve: waiting,
  number: waiting,
  replace: replaceQuestion,
  sending: waiting,
  mirror: mirrorControls,
  remote: remoteControl,
  trouble: remedies,
  settings: settingsPanel,
  receive: receivePanel,
}

/** What this computer and the display can do together, the first one with the big button. */
export function sourcesOf({ modes, chooser }: View): Source[] {
  const takes = (mode: string) => modes.length === 0 || modes.includes(mode)
  const live = chooser !== 'none' && takes('mirror')
  const all: [Source, boolean][] = [
    ['screen', live], ['window', live], ['region', live], ['file', takes('file') || takes('url')], ['link', takes('url')],
  ]
  return all.filter(([, works]) => works).map(([source]) => source)
}

function begin(store: Store, source: Source): void {
  if (source === 'link') store.set({ addressing: true })
  else if (source === 'file') store.bridge.ask({ do: 'file' })
  else store.bridge.ask({ do: 'share', surface: source })
}

function sourceRow(store: Store, sources: readonly Source[]): HTMLElement {
  return h('div', { class: 'sources' }, ...sources.map(source =>
    h('button', { type: 'button', 'data-source': source, 'aria-label': SOURCES[source].big, title: SOURCES[source].big, onclick: () => begin(store, source) },
      icon(source), h('span', {}, SOURCES[source].small))))
}

/** Draws something only when it has changed: whoever is on a button with the keyboard would fall off. */
function whenChanged(draw: () => void): (key: unknown) => void {
  let drawn: string | undefined
  return key => {
    const next = JSON.stringify(key)
    if (next === drawn) return
    drawn = next
    draw()
  }
}

/** The one big button, and the other things that can be shown. */
function choice(store: Store): Panel {
  const buttons = h('div', { class: 'choice' })
  const why = h('p', { class: 'why' })
  const draw = whenChanged(() => {
    const [first, ...others] = sourcesOf(store.value.view)
    const big = first && h('button', { type: 'button', class: 'big', 'data-source': first, onclick: () => begin(store, first) },
      h('span', {}, SOURCES[first].big), icon(first))
    buttons.replaceChildren(...[big, others.length > 0 && sourceRow(store, others)].filter(node => node instanceof Node))
  })
  return {
    el: h('div', { class: 'panel' }, buttons, why),
    update() {
      const { view } = store.value
      draw(sourcesOf(view))
      const cannot = view.chooser === 'none' ? 'This desktop does not let apps see the screen.'
        : view.modes.length && !view.modes.includes('mirror') ? `${view.display?.name ?? 'This display'} cannot show a live screen, only videos, pictures and music.` : ''
      setText(why, cannot)
      show(why, cannot !== '')
    },
  }
}

function displayRow(display: Display, onclick: () => void, among: readonly Display[] = []): HTMLElement {
  // Said only where it tells one from another.
  const about = display.nearby && !display.known && among.some(({ known }) => known) ? 'On this network' : ''
  return h('li', {}, h('button', { type: 'button', onclick },
    h('span', {}, display.name ?? 'A display without a name', about && h('small', {}, about)), icon('next')))
}

function displays(store: Store): Panel {
  const list = h('ul', { class: 'known' })
  const cancel = h('button', { type: 'button', class: 'text-button', onclick: () => store.bridge.ask({ do: 'cancel' }) }, 'Never mind')
  const el = h('div', { class: 'panel' }, list, cancel)
  const draw = whenChanged(() => {
    const { displays } = store.value.view
    show(list, displays.length > 0)
    list.replaceChildren(...displays.map(display => displayRow(display, () => {
      if (display.known) store.bridge.ask({ do: 'display', id: display.id })
      else store.set({ only: display })
    }, displays)))
  })
  return {
    el,
    update() {
      const { view } = store.value
      draw(view.displays.map(({ id, name, known }) => [id, name, known]))
      show(cancel, view.wish !== null)
      show(el, view.displays.length > 0 || view.wish !== null)
    },
  }
}

function several(store: Store): Panel {
  const list = h('ul', { class: 'known' })
  const back = h('button', { type: 'button', class: 'second', onclick: () => store.bridge.ask({ do: 'home' }) }, 'Back')
  const draw = whenChanged(() => {
    list.replaceChildren(...store.value.view.several.map(display =>
      displayRow(display.name ? display : { ...display, name: `The one on ${store.value.view.site}` }, () => store.bridge.ask({ do: 'display', id: display.id }))))
  })
  return { el: h('div', { class: 'panel' }, list, back), update: () => draw(store.value.view.several) }
}

/** The screens or windows to choose from, where the desktop does not ask by itself. */
function choices(store: Store): Panel {
  const list = h('ul', { class: 'known choices' })
  const none = h('p', { class: 'why' }, 'No other window is open.')
  const cancel = h('button', { type: 'button', class: 'second', onclick: () => store.bridge.ask({ do: 'cancel' }) }, 'Cancel')
  const draw = whenChanged(() => {
    const { choices } = store.value.view
    show(none, choices.length === 0)
    show(list, choices.length > 0)
    list.replaceChildren(...choices.map((choice, at) => h('li', {}, h('button', { type: 'button', onclick: () => store.bridge.ask({ do: 'pick', id: choice.id }) },
      h('span', {}, choice.surface === 'screen' ? `Screen ${at + 1}` : choice.name, h('small', {}, `${choice.width} × ${choice.height}`)), icon('next')))))
  })
  return { el: h('div', { class: 'panel' }, list, none, cancel), update: () => draw(store.value.view.choices) }
}

function waiting(store: Store): Panel {
  const cancel = h('button', { type: 'button', class: 'second', onclick: () => store.bridge.ask({ do: 'cancel' }) }, 'Cancel')
  return { el: h('div', { class: 'panel' }, cancel), update() {} }
}

function replaceQuestion(store: Store): Panel {
  const yes = h('button', { type: 'button', class: 'big', onclick: () => store.bridge.ask({ do: 'replace' }) }, h('span', {}, 'Replace it'))
  const no = h('button', { type: 'button', class: 'second', onclick: () => store.bridge.ask({ do: 'cancel' }) }, 'Leave it on')
  return { el: h('div', { class: 'panel' }, yes, no), update() {} }
}

function addressForm(store: Store): Panel {
  const input = h('input', {
    id: 'address', class: 'line-input', type: 'text', inputmode: 'url', placeholder: 'https://', autocomplete: 'off', autocorrect: 'off',
    spellcheck: 'false', maxlength: 8192, 'aria-describedby': 'address-problem', oninput: () => complain(''),
  })
  const problem = h('p', { id: 'address-problem', class: 'problem', 'aria-live': 'polite' })
  const complain = (text: string) => {
    setText(problem, text)
    input.setAttribute('aria-invalid', String(text !== ''))
  }
  const el = h('form', { class: 'panel', novalidate: true, onsubmit: (event: SubmitEvent) => {
    event.preventDefault()
    const address = mediaAddress(input.value)
    if (!address) {
      complain('That is not a web address. It looks like https://example.org/film.mp4.')
      return input.focus()
    }
    store.bridge.ask({ do: 'play', address })
    store.set({ addressing: false })
  } },
  h('label', { for: 'address', class: 'field-label' }, 'Address'), input, problem,
  h('button', { type: 'submit', class: 'big' }, h('span', {}, 'Play it'), icon('play')),
  h('button', { type: 'button', class: 'second', onclick: () => {
    store.set({ addressing: false })
    if (store.value.view.scene === 'trouble') store.bridge.ask({ do: 'else' })
  } }, 'Back'))
  return { el, update() {}, focus: () => input.focus() }
}

const stopButton = (label: string, store: Store) =>
  h('button', { type: 'button', class: 'big stop', onclick: () => store.bridge.ask({ do: 'stop' }) }, h('span', {}, label), icon('stop'))

function mirrorControls(store: Store): Panel {
  const word = h('span', {})
  const [pause, play] = [icon('pause'), icon('play')]
  const hold = h('button', { type: 'button', class: 'second', onclick: () => store.bridge.ask({ do: 'paused', paused: !store.value.view.showing?.held }) }, pause, play, word)
  const volume = volumeBar(store)
  const hints = h('div', { class: 'hints' })
  const draw = whenChanged(() => hints.replaceChildren(...mirrorHints(store.value.view).map(line => h('p', {}, line))))
  return {
    el: h('div', { class: 'panel' }, stopButton('Stop sharing', store), hold, volume.el, hints),
    update() {
      const { view } = store.value
      const held = Boolean(view.showing?.held)
      setText(word, held ? 'Resume' : 'Pause')
      pause.toggleAttribute('hidden', held)
      play.toggleAttribute('hidden', !held)
      volume.update()
      if (!view.showing?.sound) show(volume.el, false)
      draw(mirrorHints(view))
    },
  }
}

function remoteControl(store: Store): Panel {
  const seek = seekBar(store)
  const volume = volumeBar(store)
  const [play, pause] = [icon('play'), icon('pause')]
  const isRunning = () => ['playing', 'buffering', 'loading'].includes(store.value.view.playing?.state ?? '')
  const toggle = h('button', { type: 'button', class: 'play', onclick: () => store.bridge.ask({ do: 'paused', paused: isRunning() }) }, play, pause)
  const jump = (seconds: number, text: string, label: string) =>
    h('button', { type: 'button', class: 'jump', 'aria-label': label, onclick: () => seek.jump(seconds) }, text)
  const buttons = h('div', { class: 'transport', role: 'group', 'aria-label': 'Playback' },
    jump(-10, '−10', 'Back 10 seconds'), toggle, jump(10, '+10', 'Forward 10 seconds'))
  const stop = stopButton('Stop', store)
  const from = h('p', { class: 'why' })
  const more = h('div', { class: 'more' })
  const draw = whenChanged(() => {
    const { view } = store.value
    more.replaceChildren(h('h2', {}, view.playing?.ours ? 'Show something else' : 'Replace it with yours'), sourceRow(store, sourcesOf(view)))
  })
  return {
    el: h('div', { class: 'panel' }, h('div', { class: 'player' }, seek.el, buttons, volume.el), h('div', { class: 'rest' }, stop, from, more)),
    update() {
      const { view } = store.value
      const { playing } = view
      const running = isRunning()
      seek.update()
      volume.update()
      if (isPicture(playing)) show(volume.el, false)
      show(buttons, Boolean(playing && (playing.duration || playing.live) && playing.state !== 'ended' && playing.mode !== 'mirror'))
      for (const button of buttons.querySelectorAll<HTMLElement>('.jump')) show(button, Boolean(playing?.seekable))
      toggle.setAttribute('aria-label', running ? 'Pause' : 'Play')
      play.toggleAttribute('hidden', running)
      pause.toggleAttribute('hidden', !running)
      const ours = Boolean(playing?.ours)
      setText(stop.firstElementChild!, ours ? 'Stop' : `Stop what ${playing?.owner ?? 'someone else'} is showing`)
      stop.classList.toggle('is-quiet', !ours)
      setText(from, origin(view))
      show(from, from.textContent !== '')
      draw([sourcesOf(view), ours])
    },
    remove: () => seek.remove?.(),
  }
}

function remedies(store: Store): Panel {
  const buttons = h('div', { class: 'choice' })
  const { bridge } = store
  const act: Record<Remedy, () => void> = {
    retry: () => bridge.ask({ do: 'retry' }),
    again: () => bridge.ask({ do: 'again' }),
    else: () => bridge.ask({ do: 'else' }),
    home: () => bridge.ask({ do: 'home' }),
    address: () => store.set({ addressing: true }),
    file: () => bridge.ask({ do: 'file' }),
    start_over: () => {
      const { display } = store.value.view
      if (display) bridge.ask({ do: 'forget', id: display.id })
    },
  }
  const draw = whenChanged(() => {
    const { failure, display, site } = store.value.view
    if (!failure) return
    const { remedies } = explain(failure, { display: display?.name ?? null, site, now: new Date() })
    buttons.replaceChildren(...remedies.map(({ do: remedy, label }, at) =>
      h('button', { type: 'button', class: at === 0 ? 'big' : 'second', onclick: act[remedy] }, h('span', {}, label))))
  })
  return { el: h('div', { class: 'panel' }, buttons), update: () => draw(store.value.view.failure) }
}
