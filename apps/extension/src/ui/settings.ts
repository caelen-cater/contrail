/** The few things there are to set. */
import { h, icon, setText, show } from '@contrail/sdk/src/button/dom.ts'
import { version } from '../../package.json' with { type: 'json' }
import { hostIn, SITE } from '../settings.ts'
import type { Order, Shown } from '../shown.ts'
import { ICONS } from './icons.ts'
import type { Part } from './scenes.ts'

export function settings(tell: (order: Order) => void): Part {
  const field = (id: string, label: string, props: Record<string, string | number>, save: (text: string) => void) => {
    const input = h('input', { id, type: 'text', class: 'line-input', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'done', ...props, onchange: () => save(input.value) })
    return { input, el: h('div', { class: 'field' }, h('label', { for: id }, label), input) }
  }
  const name = field('name', 'What displays call this browser', { maxlength: 40 }, text => tell({ do: 'rename', name: text }))
  const problem = h('p', { id: 'site-problem', class: 'problem', 'aria-live': 'polite' })
  const site = field('site', 'Site next to the code', { inputmode: 'url', autocapitalize: 'none', placeholder: SITE, 'aria-describedby': 'site-problem' }, text => {
    const host = text.trim() ? hostIn(text) : SITE
    setText(problem, host ? '' : `This is not the address of a site. It has to look like ${SITE}.`)
    site.input.setAttribute('aria-invalid', String(!host))
    if (!host) return
    site.input.value = host
    tell({ do: 'site', host })
  })
  const list = h('ul', { class: 'displays' })
  const displays = h('section', {}, h('h2', {}, 'Displays that know this browser'), list)
  let drawn = ''

  return {
    el: h('form', { class: 'part settings', onsubmit: (event: SubmitEvent) => {
      event.preventDefault()
      ;(document.activeElement as HTMLElement | null)?.blur()
    } }, name.el, h('div', {}, site.el, problem), displays,
    h('p', { class: 'small' }, `Contrail ${version}. No account, and nothing about you goes to anyone but your display. `,
      h('a', { href: 'https://github.com/caelen-cater/contrail', target: '_blank', rel: 'noopener' }, 'Source code'))),
    update({ me, site: host, known }) {
      if (document.activeElement !== name.input) name.input.value = me
      if (document.activeElement !== site.input && !problem.textContent) site.input.value = host
      show(displays, known.length > 0)
      const key = JSON.stringify(known)
      if (key === drawn) return
      drawn = key
      list.replaceChildren(...known.map(({ id, name }) => {
        const forget = h('button', { type: 'button', class: 'round', 'aria-label': `Forget ${name}`, title: 'Forget', onclick: () => tell({ do: 'forget', id }) }, icon(ICONS.close))
        return h('li', { class: 'row' }, h('span', {}, name ?? 'A display without a name'), forget)
      }))
    },
  }
}

export type { Shown }
