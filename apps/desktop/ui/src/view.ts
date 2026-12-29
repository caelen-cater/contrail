import { appearance } from './appearance.ts'
import { codeField } from './parts/code-field.ts'
import { fadeIn, h, icon, setText, show } from './parts/common.ts'
import { PANELS, type Panel } from './parts/panels.ts'
import { tv } from './parts/tv.ts'
import { shownOf, type Shown, type State, type Store } from './state.ts'
import { coveredBy, explain, heading, noteFor, receivingHeading } from './words.ts'

/** Puts the window together inside `root` and keeps it up to date. */
export function mountWindow(root: HTMLElement, store: Store): void {
  appearance()
  const title = h('h1', { tabindex: -1 })
  const body = h('p', { class: 'body' })
  const note = h('p', { class: 'note' })
  const words = h('div', { class: 'words' }, title, body, note)
  const code = codeField(store)
  const display = tv(store, code)
  const controls = h('div', { class: 'controls' })
  const main = h('main', {}, words, display.el, code.el, controls)

  const back = h('button', { type: 'button', class: 'round', 'aria-label': 'Back', title: 'Back', onclick: () => {
    const { page, addressing, only, view } = store.value
    if (page !== 'main') store.set({ page: 'main' })
    else if (addressing) store.set({ addressing: false })
    else if (only && view.scene === 'home') store.set({ only: null })
    else store.bridge.ask({ do: 'home' })
  } }, icon('back'))
  const brand = h('span', { class: 'brand' }, icon('logo'), h('span', { class: 'for-screen-readers' }, 'Contrail'))
  const settings = h('button', { type: 'button', class: 'round', 'aria-label': 'Settings', title: 'Settings', onclick: () => store.set({ page: 'settings' }) }, icon('settings'))
  const receive = h('button', { type: 'button', class: 'own-row', onclick: () => store.set({ page: 'receive' }) }, icon('display'), h('span', {}), icon('next'))
  const foot = h('footer', {}, receive)
  const said = h('p', { class: 'for-screen-readers', role: 'status' })
  root.replaceChildren(h('header', {}, back, brand, settings), main, foot, said)

  let shown: Shown | null = null
  let panel: Panel | null = null
  let panelOf: unknown = null
  let device: string | undefined
  let known: string[] = []

  function textOf(next: Shown, { view, receiving, only }: State): { title: string; body: string } {
    if (next === 'settings') return { title: 'Settings', body: '' }
    if (next === 'receive') return receivingHeading(receiving)
    if (next === 'address') {
      return { title: `Play a link on ${view.display?.name ?? 'the display'}`, body: 'One that leads straight to a video, a picture or music, such as an address ending in .mp4. Pages with a video in them do not work.' }
    }
    if (next === 'home' && only) return { title: `Enter the code that ${only.name ?? 'the display'} shows`, body: only.half ? 'The first half is there already. The rest is next to it on the display.' : 'It looks like K7\u00a04M9X.' }
    if (next === 'trouble' && view.failure) return explain(view.failure, { display: view.display?.name ?? null, site: view.site, now: new Date() })
    return heading(next, view)
  }

  function draw(state: State): void {
    const { view, receiving } = state
    const next = shownOf(state)
    // A display that was pressed is forgotten once its code has done its work.
    if (state.only && view.scene !== 'home') return store.set({ only: null })
    if (state.addressing && next !== 'address' && state.page === 'main') return store.set({ addressing: false })

    const changed = next !== shown || view.display?.id !== device
    const text = textOf(next, state)
    main.dataset['scene'] = next
    main.toggleAttribute('data-known', view.displays.length > 0 || view.wish !== null)
    main.toggleAttribute('data-only', state.only !== null)
    setText(title, keepTogether(text.title, view.display?.name ?? state.only?.name))
    setText(body, text.body)
    show(body, text.body !== '')
    const line = state.page === 'main' ? coveredBy(view) ?? (view.note ? noteFor(view.note, view.display?.name ?? null) : '') : ''
    setText(note, line)
    show(note, line !== '' && next !== 'trouble')

    show(display.el, state.page === 'main')
    show(code.el, next === 'home')
    display.update(next)
    // After the display, which is what puts the box on the page: the code in it is measured there.
    if (next === 'home') code.update()
    else if (view.scene !== 'home') code.clear()
    if (PANELS[next] !== panelOf) {
      panel?.remove?.()
      panelOf = PANELS[next]
      panel = PANELS[next](store)
      controls.replaceChildren(panel.el)
      if (shown) for (const part of panel.el.children) fadeIn(part)
    }
    panel?.update()
    if (state.only) show(controls, false)
    else show(controls, true)

    show(back, next !== 'home' || state.only !== null)
    show(settings, next !== 'settings')
    show(foot, next === 'home' && state.only === null && !receiving.missing)
    setText(receive.children[1]!, receiving.state === 'off' ? 'Use this computer as a display' : 'This computer is a display')

    if (changed) scrollTo(0, 0)
    const focused = (changed || (next === 'home' && Boolean(state.only) !== wasOnly)) && moveFocus(next, state, shown === null)
    wasOnly = state.only !== null
    announce(focused ? [text.body, line] : [text.title, text.body, line])
    shown = next
    device = view.display?.id
  }
  let wasOnly = false

  /** Says what is new, and not what the focus on the heading says already. */
  function announce(parts: string[]): void {
    const fresh = parts.filter(part => part && !known.includes(part))
    known = parts
    if (fresh.length) setText(said, fresh.map(part => (/[.?!]$/.test(part) ? part : `${part}.`)).join(' '))
  }

  /** The keyboard goes where the person has to act next. Otherwise to the heading, which starts the new page. */
  function moveFocus(next: Shown, state: State, first: boolean): boolean {
    if (next === 'home') {
      if (!state.view.displays.length || state.only) code.focus()
      else if (!first) title.focus()
      return false
    }
    if (next === 'number') document.querySelector<HTMLElement>('.card-number')?.focus()
    else if (next === 'address') panel?.focus?.()
    else if (!first) {
      title.focus()
      return true
    }
    return false
  }

  addEventListener('keydown', event => {
    if (event.key === 'Escape' && !back.hidden && document.activeElement?.id !== 'hotkey') back.click()
  })
  store.watch(draw)
}

/** Stops a short name from being split over two lines. */
const keepTogether = (text: string, name: string | null | undefined): string =>
  name && name.length <= 18 ? text.replaceAll(name, name.replaceAll(' ', '\u00a0')) : text
