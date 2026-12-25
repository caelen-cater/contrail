import type { App } from '../app.ts'
import { appLink } from '../link.ts'
import { holdsThePicture, sceneOf, type Scene, type State } from '../state.ts'
import { coveredBy, explain, heading, type Around } from '../words.ts'
import { codeField } from './code-field.ts'
import { fadeIn, h, setText, show, type Part } from './dom.ts'
import { icon } from './icons.ts'
import { PANELS } from './panels.ts'
import { tv } from './tv.ts'

export const STOPS_SHARING = 'This stops what you are sharing.'

/** Puts the whole page together inside `root` and keeps it up to date. */
export function mountPage(root: HTMLElement, app: App): void {
  const around = (): Around => ({
    display: app.store.value.device?.name ?? null,
    relay: app.store.value.relay,
    online: navigator.onLine,
    mac: /^Mac/.test(navigator.platform) && navigator.maxTouchPoints === 0,
    now: new Date(),
  })

  const title = h('h1', { tabindex: -1 })
  const body = h('p', { class: 'body' })
  const note = h('p', { class: 'note' })
  const words = h('div', { class: 'words' }, title, body, note)
  const code = codeField(app, () => {
    const { codeTrouble } = app.store.value
    if (!codeTrouble) return null
    const said = explain(codeTrouble, around())
    return `${said.title}. ${said.body}`
  })
  const display = tv(app, code)
  const controls = h('div', { class: 'controls' })
  const main = h('main', {}, words, display.el, code.el, controls)
  const brand = h('a', { href: '/', class: 'brand', onclick: (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return
    event.preventDefault()
    if (!holdsThePicture(app.store.value) || confirm(STOPS_SHARING)) app.goHome()
  } }, icon('logo'), h('span', { class: 'for-screen-readers' }, 'Send to Contrail'))
  const said = h('p', { class: 'for-screen-readers', role: 'status' })
  const foot = footer(app)
  root.replaceChildren(h('header', {}, brand), main, foot.el, said)

  let scene: Scene | null = null
  let panel: Part | null = null
  let panelOf: unknown = null
  let device: string | undefined

  function draw(state: State): void {
    const next = sceneOf(state)
    const changed = next !== scene || state.device?.id !== device
    const text = next === 'trouble' ? explain(state.trouble!, around()) : heading(next, state)
    main.dataset['scene'] = next
    main.toggleAttribute('data-known', state.known.length > 0)
    setText(title, keepTogether(text.title, state.device?.name))
    setText(body, text.body)
    show(body, text.body !== '')
    const line = coveredBy(state) ?? state.note ?? ''
    setText(note, line)
    show(note, line !== '' && next !== 'trouble')

    show(code.el, next === 'code')
    display.update(next)
    // After the display, which is what puts the box on the page: the code in it is measured there.
    if (next === 'code') code.update()
    if (PANELS[next] !== panelOf) {
      panel?.remove?.()
      panelOf = PANELS[next]
      panel = PANELS[next](app, around)
      controls.replaceChildren(panel.el)
      if (scene) for (const part of panel.el.children) fadeIn(part)
    }
    panel?.update?.()
    foot.update()
    document.title = titleOf(next, state, text.title)
    const focused = changed && moveFocus(next, scene === null)
    announce(focused ? [text.body, line] : [text.title, text.body, line])
    scene = next
    device = state.device?.id
  }

  /** Says what is new, and not what the focus on the heading says already. */
  let known: string[] = []
  function announce(parts: string[]): void {
    const fresh = parts.filter(part => part && !known.includes(part))
    known = parts
    if (fresh.length) setText(said, fresh.map(part => /[.?!]$/.test(part) ? part : `${part}.`).join(' '))
  }

  /** The keyboard goes where the person has to act next. Otherwise to the heading, which starts the new page. Returns whether it did that. */
  function moveFocus(next: Scene, first: boolean): boolean {
    if (next === 'code') {
      // On a phone the keyboard would cover the list of displays, which is the quicker way.
      if (!app.store.value.known.length || matchMedia('(pointer: fine)').matches) code.focus()
      return false
    }
    if (next === 'number') document.querySelector<HTMLElement>('.card-number')?.focus()
    else if (next === 'address') panel?.focus?.()
    else if (!first) {
      title.focus({ preventScroll: next === 'mirror' || next === 'remote' })
      return true
    }
    return false
  }

  app.store.watch(draw)
}

/** Stops a short name from being split over two lines. */
const keepTogether = (text: string, name: string | null | undefined): string =>
  name && name.length <= 18 ? text.replaceAll(name, name.replaceAll(' ', '\u00a0')) : text

function titleOf(scene: Scene, { device }: State, text: string): string {
  const name = device?.name
  if (scene === 'mirror') return `Sharing to ${name}`
  if (scene === 'approve' || scene === 'number' || scene === 'trouble') return text
  return name ? `${name} · Send to Contrail` : 'Send to Contrail'
}

/** Quiet things: the name of this browser, the app, and forgetting a display. */
function footer(app: App): { el: HTMLElement; update(): void } {
  const me = h('strong', {})
  const input = h('input', { id: 'me', class: 'line-input', type: 'text', maxlength: 40, autocomplete: 'off', enterkeyhint: 'done' })
  const change = h('button', { type: 'button', class: 'text-button', onclick: () => edit(true) }, 'Change')
  const line = h('p', {}, 'Displays call this browser ', me, '. ', change)
  const form = h('form', { hidden: true, onsubmit: (event: SubmitEvent) => {
    event.preventDefault()
    void app.rename(input.value).then(() => edit(false))
  } }, h('label', { for: 'me' }, 'What displays call this browser'), input, h('button', { type: 'submit', class: 'second' }, 'Save'))
  const openApp = h('a', { class: 'text-button' }, 'Open in the app')
  const appLine = h('p', {}, 'Is Contrail installed here? ', openApp)
  const forget = h('button', { type: 'button', class: 'text-button', onclick: () => void app.forgetDevice() })
  const forgetLine = h('p', {}, forget)
  const el = h('footer', {}, line, form, appLine, forgetLine)

  function edit(on: boolean): void {
    show(line, !on)
    show(form, on)
    if (on) {
      input.value = app.store.value.me
      input.select()
    } else {
      change.focus()
    }
  }

  return {
    el,
    update() {
      const state = app.store.value
      const scene = sceneOf(state)
      show(el, state.myId !== null && (scene === 'code' || scene === 'ready'))
      setText(me, state.me)
      const address = state.link && appLink(state.link, state.relay)
      show(appLine, Boolean(address))
      if (address) openApp.setAttribute('href', address)
      show(forgetLine, Boolean(state.device?.known) && scene === 'ready')
      setText(forget, `Forget ${state.device?.name}`)
    },
  }
}
