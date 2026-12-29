import type { App } from '../app.ts'
import { appLink } from '../link.ts'
import { holdsThePicture, isOurs, sceneOf, troubleOf, type Scene, type State } from '../state.ts'
import { coveredBy, explain, heading, type Around } from '../words.ts'
import { codeField } from './code-field.ts'
import { fadeIn, h, setText, show, type Part } from './dom.ts'
import { icon } from './icons.ts'
import { PANELS } from './panels.ts'
import { startSky } from './sky.ts'
import { tv } from './tv.ts'

export const STOPS_SHARING = 'This stops what you are sharing.'
const OURS = 'contrail.sh'

/** A scene that is over sooner than this was never seen, and should not be heard either. */
const TO_BE_HEARD = 250

/**
 * Puts the whole page together inside `root` and keeps it up to date.
 *
 * There are two grounds. The way to a display is written on the sky, as the landing page writes it: the code, and
 * the line it stands on, which is the trail of that way while a display is being found. Everything that happens at
 * a display is on one card.
 */
export function mountPage(root: HTMLElement, app: App): void {
  const around = (): Around => ({
    display: app.store.value.device?.name ?? null,
    relay: app.store.value.relay,
    online: navigator.onLine,
    mac: /^Mac/.test(navigator.platform) && navigator.maxTouchPoints === 0,
    now: new Date(),
  })

  const title = h('h1', { id: 'title', class: 'code-label', tabindex: -1 })
  const body = h('p', { class: 'body' })
  const note = h('p', { class: 'note' })
  const caption = h('p', { class: 'tv-caption' })
  const code = codeField(app, () => {
    const { codeTrouble } = app.store.value
    if (!codeTrouble) return null
    const said = explain(codeTrouble, around())
    return `${said.title}. ${said.body}`
  })
  const display = tv(app)
  const controls = h('div', { class: 'controls' })
  const foot = footer(app)
  const leave = h('button', { type: 'button', class: 'text-button leave', onclick: () => app.goHome() }, 'Cancel')
  const onWay = [title, code.row, code.line, code.message, body, code.more, leave]
  const way = h('div', { class: 'code' }, ...onWay)
  const stage = h('section', { class: 'stage' }, way, controls, foot.el)
  const card = h('section', { class: 'card' })
  const main = h('main', {}, stage)
  const logo = h('a', { href: '/', class: 'logo', onclick: (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return
    event.preventDefault()
    if (!holdsThePicture(app.store.value) || confirm(STOPS_SHARING)) app.goHome()
  } }, icon('logo'), h('span', { class: 'for-screen-readers' }, 'Send to Contrail'))
  const said = h('p', { class: 'for-screen-readers', role: 'status' })
  const live = h('div', { class: 'sky-live' })
  root.replaceChildren(h('div', { class: 'sky', 'aria-hidden': 'true' }, live, h('div', { class: 'sky-deeper' })), h('header', { class: 'top' }, logo), main, said)

  let scene: Scene | null = null
  let panel: Part | null = null
  let panelOf: unknown = null
  let device: string | undefined
  let onSky = true

  /** Moves what both grounds show to the one that is seen. Returns whether that was another one. */
  function arrange(sky: boolean): boolean {
    if (sky === onSky) return false
    onSky = sky
    if (sky) {
      way.replaceChildren(...onWay)
      stage.replaceChildren(way, controls, foot.el)
      main.replaceChildren(stage)
    } else {
      card.replaceChildren(title, body, note, caption, display.el, controls, foot.el)
      main.replaceChildren(card)
      fadeIn(card, 14)
    }
    return true
  }

  function draw(): void {
    // Before anything is drawn: a code that came with the address is on its way at once, and no box is shown for it.
    if (app.store.value.givenCode !== null) code.take()
    const state = app.store.value
    const next = sceneOf(state)
    const finding = next === 'code' ? state.checkingCode : next === 'ready' && !state.found
    const text = next === 'trouble' ? explain(troubleOf(state)!, around()) : heading(next, state)
    // From the sky to the card is a new page to whoever cannot see it, though the scene has the same name. And the
    // heading moves with it, which drops the focus it had.
    const moved = arrange(next === 'code' || finding)
    const changed = moved || next !== scene || state.device?.id !== device
    main.dataset['scene'] = next
    way.classList.toggle('is-finding', finding)
    way.classList.toggle('has-code', next === 'code' && code.filled())
    show(code.row, next === 'code')
    show(code.message, next === 'code')
    show(code.more, next === 'code' && !finding)
    show(controls, !finding)
    show(leave, finding)

    setText(title, keepTogether(text.title, state.device?.name))
    setText(body, text.body)
    show(body, text.body !== '')
    const line = coveredBy(state) ?? state.note ?? ''
    setText(note, line)
    show(note, line !== '' && next !== 'trouble')
    const playing = next === 'remote' || next === 'replace' ? captionFor(state) : ''
    setText(caption, playing)
    show(caption, playing !== '')

    display.update(next)
    if (next === 'code') code.update()
    if (PANELS[next] !== panelOf) {
      panel?.remove?.()
      panelOf = PANELS[next]
      panel = PANELS[next](app, around)
      controls.replaceChildren(panel.el)
      if (scene && !onSky) for (const part of panel.el.children) fadeIn(part)
    }
    panel?.update?.()
    foot.update(finding)
    document.title = titleOf(next, state, text.title)
    const focused = changed && moveFocus(next, scene === null)
    announce([line, text.title, text.body], focused ? text.title : null)
    scene = next
    device = state.device?.id
  }

  /**
   * Says what is new in one piece, once the page has come to rest: what is said twice in a row takes the first away
   * from whoever listens. `heading` is what the focus has just moved to, which is read out by itself.
   */
  let known: string[] = []
  let next: string[] = []
  let read: string | null = null
  let rest: ReturnType<typeof setTimeout> | undefined
  function announce(parts: string[], heading: string | null): void {
    read = heading ?? read
    if (parts.join() === next.join()) return
    next = parts
    clearTimeout(rest)
    rest = setTimeout(() => {
      const fresh = next.filter(part => part && part !== read && !known.includes(part))
      known = next
      read = null
      if (fresh.length) setText(said, fresh.map(part => /[.?!]$/.test(part) ? part : `${part}.`).join(' '))
    }, TO_BE_HEARD)
  }

  /** The keyboard goes where the person has to act next. Otherwise to the heading, which starts the new page. Returns whether it did that. */
  function moveFocus(next: Scene, first: boolean): boolean {
    if (next === 'code') {
      // On a phone the keyboard would cover the displays this browser knows, which are the quicker way.
      if (!app.store.value.checkingCode && (!app.store.value.known.length || matchMedia('(pointer: fine)').matches)) code.focus()
      return false
    }
    if (next === 'number') display.focus()
    else if (next === 'address') panel?.focus?.()
    else if (!first) {
      const there = document.activeElement === title
      title.focus({ preventScroll: next === 'mirror' || next === 'remote' })
      // Where the focus was on the heading already, nobody reads its new words out.
      return !there
    }
    return false
  }

  app.store.watch(draw)
  startSky(live, app)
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

/** What is on the display, by its name. A screen has none, and is called what it is: nobody should take it for a film. */
function captionFor(state: State): string {
  const session = state.status?.session
  if (!session) return ''
  if (state.status?.media?.title) return state.status.media.title
  if (session.mode !== 'mirror') return ''
  return isOurs(state) ? 'Your screen, from another tab' : `${session.owner.name}’s screen`
}

/** Quiet things: the name of this browser, and forgetting a display. */
function footer(app: App): { el: HTMLElement; update(finding: boolean): void } {
  const me = h('strong', {})
  const input = h('input', { id: 'me', class: 'line-input', type: 'text', maxlength: 40, autocomplete: 'off', enterkeyhint: 'done' })
  const change = h('button', { type: 'button', class: 'text-button', onclick: () => edit(true) }, 'Change')
  const line = h('p', {}, 'Displays call this browser ', me, '.')
  const form = h('form', { hidden: true, onsubmit: (event: SubmitEvent) => {
    event.preventDefault()
    void app.rename(input.value).then(() => edit(false))
  } }, h('label', { for: 'me' }, 'What displays call this browser'), input, h('button', { type: 'submit', class: 'text-button' }, 'Save'))
  // Links of contrail.sh open the app by themselves where there is one. Those of any other site cannot (PROTOCOL.md, section 8.2).
  const inApp = h('a', { class: 'text-button' }, 'Open in the app')
  const forget = h('button', { type: 'button', class: 'text-button', onclick: () => void app.forgetDevice() })
  const links = h('div', { class: 'links' }, change, inApp, forget)
  const el = h('footer', {}, line, links, form)

  let editing = false
  function edit(on: boolean): void {
    editing = on
    show(line, !on)
    show(links, !on)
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
    update(finding) {
      const state = app.store.value
      const scene = sceneOf(state)
      const atRest = state.myId !== null && !finding && (scene === 'code' || scene === 'ready')
      // One that is gone for good would stay in the list of displays for ever.
      const lost = scene === 'trouble' && ['offline', 'timeout', 'switched_off'].includes(troubleOf(state)!.reason)
      const mayForget = state.known.some(({ id }) => id === state.device?.id) && (lost || (atRest && scene === 'ready'))
      show(el, atRest || mayForget)
      show(line, atRest && !editing)
      show(form, atRest && editing)
      show(change, atRest)
      setText(me, state.me)
      const address = state.link && state.relay !== OURS && matchMedia('(pointer: coarse)').matches ? appLink(state.link, state.relay) : null
      show(inApp, atRest && address !== null)
      if (address) inApp.setAttribute('href', address)
      show(forget, mayForget)
      setText(forget, `Forget ${state.device?.name}`)
    },
  }
}
