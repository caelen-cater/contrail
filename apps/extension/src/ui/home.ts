/** What stands under the picture before anything is sent: what to send, and where to. */
import { h, icon, setText, show } from '@contrail/sdk/src/button/dom.ts'
import type { Message } from '@contrail/sdk/src/button/words.ts'
import type { Device } from '@contrail/sdk'
import { SOURCES, type Source } from '../words.ts'
import { ICONS } from './icons.ts'

export interface Home {
  /** What to send, right under the picture of it. */
  readonly row: HTMLElement
  /** Where to. */
  readonly el: HTMLElement
  update(state: {
    sources: readonly Source[]
    source: Source
    /** `null` when it has been asked to type a code. */
    known: readonly Device[] | null
    /** Why nothing can be sent yet, in place of the list. */
    message: Message | null
    form: HTMLElement
  }): void
}

export function home(acts: { /** `pointed` with a mouse or a finger. */ choose(source: Source, pointed: boolean): void; pick(device: Device): void; another(): void; again(): void }): Home {
  const row = h('div', { class: 'sources', role: 'radiogroup', 'aria-label': 'What to send' })
  const list = h('ul', { class: 'displays' })
  const again = h('button', { type: 'button', class: 'main', onclick: () => acts.again() })
  const place = h('div')
  const cells = new Map<Source, HTMLButtonElement>()
  let rowOf = ''
  let listOf = ''

  function sources(all: readonly Source[], chosen: Source): void {
    if (rowOf !== all.join()) {
      rowOf = all.join()
      cells.clear()
      for (const source of all) {
        cells.set(source, h('button', { type: 'button', role: 'radio', 'data-source': source, onclick: (event: MouseEvent) => acts.choose(source, event.detail > 0) }, icon(ICONS[source]), h('span', {}, SOURCES[source].tab)))
      }
      row.replaceChildren(...cells.values())
    }
    for (const [source, cell] of cells) {
      cell.setAttribute('aria-checked', String(source === chosen))
      cell.tabIndex = source === chosen ? 0 : -1
    }
  }

  row.addEventListener('keydown', event => {
    const by = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key]
    if (!by) return
    event.preventDefault()
    const all = [...cells.keys()]
    const now = all.findIndex(source => cells.get(source)!.tabIndex === 0)
    const next = all[(now + by + all.length) % all.length]!
    acts.choose(next, false)
    cells.get(next)!.focus()
  })

  return {
    row,
    el: place,
    update({ sources: all, source, known, message, form }) {
      sources(all, source)
      if (message) {
        setText(again, message.again ?? '')
        show(again, Boolean(message.again))
        if (place.firstChild !== again) place.replaceChildren(again)
      } else if (known) {
        const key = JSON.stringify(known)
        if (key !== listOf) {
          listOf = key
          const rows = known.map(device => h('button', { type: 'button', onclick: () => acts.pick(device) }, h('span', {}, device.name || 'A display without a name'), icon(ICONS.next)))
          const more = h('button', { type: 'button', class: 'is-more', onclick: () => acts.another() }, h('span', {}, 'Another display'), icon(ICONS.more))
          list.replaceChildren(...[...rows, more].map(button => h('li', {}, button)))
        }
        if (place.firstChild !== list) place.replaceChildren(list)
      } else if (place.firstChild !== form) {
        place.replaceChildren(form)
      }
    },
  }
}
