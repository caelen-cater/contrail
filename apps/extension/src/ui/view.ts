/** Puts the whole view together, and keeps it up to date with the stage and with the page that the person is on. */
import { h, icon, setText, show } from '@contrail/sdk/src/button/dom.ts'
import type { Message } from '@contrail/sdk/src/button/words.ts'
import type { Line } from '../line.ts'
import type { Found } from '../page.ts'
import type { Order, Scene, Shown, What } from '../shown.ts'
import { ALLOW, caption, CODE, COMING, covered, explain, heading, NOT_THIS_TAB, PIECES, PROTECTED, SOURCES, STAYS_BLACK, titleOf, type Source } from '../words.ts'
import { codeBox } from './code.ts'
import { home } from './home.ts'
import { ICONS } from './icons.ts'
import * as scenes from './scenes.ts'
import { settings } from './settings.ts'
import { tv } from './tv.ts'

/** What the browser says about the page in front of the person. It comes in bits. */
export interface Here {
  readonly tab: { readonly id: number; readonly title: string; readonly can: boolean } | null
  /** Tabs can be sent without the browser's picker, once the person has allowed it. */
  readonly tabs: 'yes' | 'ask' | 'never'
  /** What the tab looks like. */
  readonly picture: string | null
  readonly video: (Found & { readonly frameId: number }) | null
  readonly moves: boolean
  /** What somebody has pointed at with the right mouse button. */
  readonly wish: (What & { kind: 'media' }) | null
}

export interface Options {
  readonly here: Here
  readonly first: Shown
  /** Asks the browser whether tabs may be sent. */
  allow(): void
  /** Takes an order somewhere else, where it can be carried out, and says whether it has. */
  launch?(order: Order): boolean
  /** Only the settings, for the page that the browser's list of extensions opens. */
  readonly settingsOnly?: boolean
}

export interface View {
  connect(line: Line): void
  update(here: Partial<Here>): void
}

export function mount(root: HTMLElement, { here: at, first, allow, launch, settingsOnly = false }: Options): View {
  let here = at
  let shown = first
  let source: Source | null = null
  let place: 'home' | 'code' | 'settings' = settingsOnly ? 'settings' : 'home'
  let picture: string | null = null
  let line: Line | null = null
  const early: Order[] = []

  const tell = (order: Order) => {
    if (launch?.(order)) return
    if (line) line.tell(order)
    else early.push(order)
  }

  const display = tv(number => tell({ do: 'answer', number }))
  const title = h('h1', { tabindex: -1 })
  const body = h('p', { class: 'body' })
  const note = h('p', { class: 'note' })
  const words = h('div', { class: 'words' }, title, body, note)
  const panel = h('div', { class: 'panel' })
  const spoken = h('p', { class: 'unseen', role: 'status' })
  const back = h('button', { type: 'button', class: 'round', 'aria-label': 'Back', onclick: () => go('home') }, icon(ICONS.close))
  const gear = h('button', { type: 'button', class: 'round', 'aria-label': 'Settings', title: 'Settings', onclick: () => go('settings') }, icon(ICONS.settings))
  const logo = document.importNode((document.getElementById('logo') as HTMLTemplateElement).content, true)
  const top = h('header', {}, h('span', { class: 'brand' }, logo), back, gear)
  let other: 'tab' | 'link' | null = null
  const instead = h('button', { type: 'button', class: 'quiet', onclick: () => tell({ do: 'change', what: whatOf(other!)! }) })

  const code = codeBox(
    text => tell({ do: 'type', code: text, what: whatOf(chosen())! }),
    link => tell({ do: 'open', link, what: whatOf(chosen())! }),
  )
  const start = home({
    choose(next, pointed) {
      source = next
      draw()
      // Whoever was typing a code goes on with it.
      if (pointed && code.input.isConnected) code.input.focus()
    },
    pick: ({ id }) => tell({ do: 'pick', id, what: whatOf(chosen())! }),
    another: () => go('code'),
    again() {
      const now = chosen()
      if (now === 'tab' && here.tab?.can) return allow()
      source = now === 'tab' ? 'screen' : 'tab'
      draw()
    },
  })

  root.replaceChildren(top, display.el, start.row, words, panel, spoken)

  let part: scenes.Part | null = null
  let partOf: unknown = null

  function go(next: typeof place): void {
    place = next
    draw()
    ;(next === 'code' ? code.input : title).focus()
  }

  // ---------------------------------------------------------------- what can be sent

  function sources(): Source[] {
    const all: [Source, boolean][] = [
      ['link', here.wish !== null],
      ['tab', here.tabs !== 'never' && here.tab !== null],
      ['screen', true],
      ['video', here.video !== null],
    ]
    return all.filter(([, there]) => there).map(([name]) => name)
  }

  function chosen(): Source {
    const all = sources()
    if (source && all.includes(source)) return source
    return all.find(name => name !== 'tab' || here.tab!.can)!
  }

  function whatOf(name: Source): What | null {
    if (name === 'screen') return { kind: 'screen' }
    if (name === 'link') return here.wish
    if (!here.tab) return null
    if (name === 'tab') return { kind: 'tab', tabId: here.tab.id, title: here.tab.title, moves: here.moves }
    const { video, tab } = here
    if (!video) return null
    return { kind: 'media', from: 'page', url: video.url, title: video.title, ...(video.poster && { poster: video.poster }), player: { tabId: tab.id, frameId: video.frameId } }
  }

  /** What is in the way of sending it. */
  function hurdle(name: Source): Message | null {
    if (name === 'tab') return !here.tab?.can ? NOT_THIS_TAB : here.tabs === 'ask' ? ALLOW : null
    if (name !== 'video' || here.video?.how === 'address') return null
    return here.video?.how === 'protected' ? PROTECTED : here.tabs === 'never' ? { ...PIECES, body: 'The page puts it together by itself, so it has no address that a display could open. Its window can be sent instead.', again: 'Send a window' } : PIECES
  }

  // ---------------------------------------------------------------- drawing

  const PARTS: Readonly<Record<Exclude<Scene, 'pick'>, (tell: (order: Order) => void) => scenes.Part>> = {
    connecting: scenes.waiting, queue: scenes.waiting, approve: scenes.waiting, number: scenes.waiting, choosing: scenes.waiting,
    choose: scenes.choose, replace: scenes.replace, trouble: scenes.trouble, remote: scenes.film,
  }

  function setPart(make: (tell: (order: Order) => void) => scenes.Part): void {
    if (make === partOf) return part!.update(shown)
    part?.remove?.()
    partOf = make
    part = make(tell)
    panel.replaceChildren(part.el)
    part.update(shown)
  }

  function setWords({ title: heading, body: text }: Pick<Message, 'title' | 'body'>, extra = ''): void {
    setText(title, keepTogether(heading, shown.device?.name))
    setText(body, text)
    show(body, text !== '')
    setText(note, extra)
    show(note, extra !== '')
  }

  let scene = ''
  function draw(): void {
    // Whatever goes on on a display is more important than where the person was in here.
    if (shown.scene !== 'pick' && place !== 'settings') place = 'home'
    const next = place === 'settings' ? 'settings' : shown.scene === 'pick' ? `pick ${place}` : shown.scene
    root.dataset['scene'] = shown.scene === 'pick' || place === 'settings' ? place : shown.scene
    const adding = shown.scene === 'pick' && (place === 'code' || !shown.known.length)
    show(gear, place === 'home' && ['pick', 'trouble'].includes(shown.scene))
    show(back, (place === 'settings' && !settingsOnly) || (place === 'code' && shown.known.length > 0))
    show(display.el, place !== 'settings')
    show(start.row, place !== 'settings' && shown.scene === 'pick' && sources().length > 1)

    if (place === 'settings') {
      setWords({ title: 'Settings', body: '' })
      setPart(settings)
    } else if (shown.scene === 'pick') {
      drawHome(adding)
    } else {
      drawCast()
    }
    const changed = next !== scene
    scene = next
    if (changed) focus(next)
    say()
  }

  function drawHome(adding: boolean): void {
    const now = chosen()
    const message = hurdle(now)
    const typing = adding && !message
    if (partOf !== start) {
      part?.remove?.()
      part = null
      partOf = start
      panel.replaceChildren(start.el)
    }
    start.update({ sources: sources(), source: now, known: typing ? null : shown.known, message, form: code.form })
    display.ask(null)
    display.hold(typing ? code.box : null)
    const what = whatOf(now)
    display.draw(typing
      ? { name: '', caption: '', picture: null, sign: null, dim: false }
      : {
          name: '',
          caption: now === 'screen' ? COMING.screen : what?.kind === 'media' ? what.title : '',
          picture: now === 'tab' ? here.picture : what?.kind === 'media' ? what.poster ?? null : null,
          sign: now === 'tab' ? null : now,
          dim: Boolean(message),
        })
    const failed = shown.codeError && explain(shown.codeError, null, shown.site, false)
    code.update({
      label: shown.known.length ? 'Code on another display' : 'Code on the display',
      checking: shown.checking,
      problem: failed ? `${failed.title}. ${failed.body}` : '',
      longest: shown.codeLength,
    })
    if (message) setWords(message)
    else if (typing) setWords({ title: CODE.title, body: CODE.body(shown.site, now, titleOf(what)) }, shown.note ?? '')
    else setWords({ title: SOURCES[now].title, body: '' }, shown.note ?? (now === 'tab' && here.video?.how === 'protected' ? STAYS_BLACK : ''))
  }

  function drawCast(): void {
    const isRemote = shown.scene === 'remote'
    setPart(isRemote && shown.live ? scenes.live : PARTS[shown.scene as Exclude<Scene, 'pick'>])
    code.clear()
    display.hold(null)
    display.ask(shown)
    const covers = covered(shown)
    const text = caption(shown)
    const image = isRemote && shown.live ? (shown.live.surface === 'monitor' ? null : picture) : null
    display.draw({
      name: shown.scene === 'number' ? '' : shown.device?.name ?? '',
      caption: text,
      picture: image,
      sign: text || image || ['approve', 'number'].includes(shown.scene) ? null : shown.scene === 'trouble' ? 'lost' : isRemote || shown.scene === 'choose' ? 'mark' : 'searching',
      dim: Boolean(shown.status?.hidden) || shown.connection === 'down' || Boolean(shown.live?.held),
    })
    const said = heading(shown, document.body.dataset['open'] === 'share')
    setWords(isRemote && covers ? { ...said, body: '' } : said, isRemote ? covers : '')
    other = isRemote ? another() : null
    if (!other) return instead.remove()
    setText(instead, `Send this ${other} instead`)
    panel.append(instead)
  }

  /** What one press puts in the place of what is on: a link that somebody has just pointed at, or the tab when it is another. */
  function another(): 'tab' | 'link' | null {
    const { what, live } = shown
    if (here.wish && !(what?.kind === 'media' && what.url === here.wish.url)) return 'link'
    return here.tabs === 'yes' && here.tab?.can && !(what?.kind === 'tab' && what.tabId === here.tab.id && live) ? 'tab' : null
  }

  /** The keyboard goes where the person has to act next, and otherwise to the heading. */
  function focus(next: string): void {
    // Firefox makes the popup before it shows it, and nothing in it can take the keyboard in between.
    if (!document.hasFocus()) return
    if (next === 'number') display.digits.focus()
    else if (next.startsWith('pick')) (code.input.isConnected ? code.input : title).focus({ preventScroll: true })
    else (part?.focus ?? title).focus({ preventScroll: true })
  }

  let known: string[] = []
  function say(): void {
    const parts = [title.textContent, body.textContent, note.textContent].filter((text): text is string => Boolean(text))
    const fresh = parts.filter(text => !known.includes(text) && !(document.activeElement === title && text === title.textContent))
    known = parts
    if (fresh.length) setText(spoken, fresh.map(text => (/[.?!]$/.test(text) ? text : `${text}.`)).join(' '))
  }

  draw()
  addEventListener('focus', () => document.activeElement === document.body && focus(scene))

  return {
    connect(next) {
      line = next
      for (const order of early.splice(0)) next.tell(order)
      next.listen(news => {
        if ('picture' in news) ({ picture } = news)
        else {
          ({ shown } = news)
          if (!shown.live) picture = null
        }
        draw()
      })
    },
    update(more) {
      here = { ...here, ...more }
      draw()
    },
  }
}

/** Stops a short name from being split over two lines. */
const keepTogether = (text: string, name: string | null | undefined): string =>
  name && name.length <= 18 ? text.replaceAll(name, name.replaceAll(' ', ' ')) : text
