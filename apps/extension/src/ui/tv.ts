/**
 * A picture of the display: black, 16 by 9, always at the top. Before anything is sent it shows what is about to go
 * there, and after that what the real one shows, so that people can match the two at a glance.
 */
import { h, icon, setText, show } from '@contrail/sdk/src/button/dom.ts'
import type { Shown } from '../shown.ts'
import { ICONS } from './icons.ts'
import { mark } from './mark.ts'

export interface Tv {
  readonly el: HTMLElement
  /** Lets something else, such as the box for a code, take the picture's place. */
  hold(node: HTMLElement | null): void
  draw(what: { name: string; caption: string; picture: string | null; sign: 'mark' | 'searching' | 'lost' | 'screen' | 'video' | 'link' | null; dim: boolean }): void
  /** The question as the display asks it. The digits are typed right where they are read. */
  ask(shown: Shown | null): void
  readonly digits: HTMLInputElement
}

export function tv(answer: (number: string) => void): Tv {
  const name = h('p', { class: 'tv-name' })
  const caption = h('p', { class: 'tv-caption' })
  const picture = h('img', { class: 'tv-picture', alt: '', onerror: () => show(picture, false) })
  const sign = h('div', { class: 'tv-sign', 'aria-hidden': 'true' })
  const held = h('div', { class: 'tv-held' })

  const who = h('span', { class: 'card-name' })
  const places = [h('i'), h('i')]
  const problem = h('p', { id: 'number-problem', class: 'card-problem', 'aria-live': 'assertive' })
  const digits = h('input', {
    type: 'text', inputmode: 'numeric', maxlength: 2, autocomplete: 'off', 'aria-label': 'Number on the display', 'aria-describedby': 'number-problem',
    oninput: () => {
      digits.value = digits.value.replace(/\D/g, '')
      write()
      if (digits.value.length === 2) answer(digits.value)
    },
  })
  const write = () => places.forEach((place, at) => {
    setText(place, digits.value[at] ?? '')
    place.classList.toggle('is-next', at === digits.value.length)
  })
  const number = h('div', { class: 'card-digits' }, h('span', { 'aria-hidden': 'true' }, ...places), digits)
  const light = h('b')
  const card = h('div', { class: 'card' }, h('p', { class: 'card-kicker' }, 'Someone new'), h('p', { class: 'card-title' }, who, ' wants to share here'), number, problem,
    h('div', { class: 'card-time', 'aria-hidden': 'true' }, light))
  const el = h('section', { class: 'tv', 'aria-label': 'On the display' }, picture, sign, caption, name, held, card)

  let drawn: string | null = null
  let until: number | null = null
  let asked: string | null = null
  let running: Animation | undefined
  show(card, false)
  write()

  return {
    el,
    digits,
    hold(node) {
      if (node === held.firstChild) return
      held.replaceChildren(...(node ? [node] : []))
    },
    draw({ name: called, caption: text, picture: source, sign: wanted, dim }) {
      setText(name, called)
      show(name, called !== '' && !source)
      setText(caption, text)
      show(caption, text !== '')
      if (source && picture.src !== source) {
        picture.src = source
        show(picture, true)
      }
      if (!source) show(picture, false)
      if (wanted !== drawn) {
        drawn = wanted
        const isMark = wanted === 'mark' || wanted === 'searching' || wanted === 'lost'
        sign.className = `tv-sign is-${wanted}`
        sign.replaceChildren(...(wanted ? [isMark ? mark() : icon(ICONS[wanted])] : []))
      }
      el.classList.toggle('is-dim', dim)
    },
    ask(shown) {
      const asks = shown?.scene === 'approve' || shown?.scene === 'number'
      show(card, asks)
      if (!shown || !asks) {
        running?.cancel()
        until = asked = null
        return
      }
      setText(who, shown.me)
      show(number, shown.scene === 'number')
      setText(problem, shown.numberWrong ? 'That is not the number. Look again.' : '')
      digits.setAttribute('aria-invalid', String(shown.numberWrong))
      if (shown.scene !== asked || (shown.numberWrong && digits.value.length === 2)) digits.value = ''
      asked = shown.scene
      write()
      // It comes back a few milliseconds off each time, having gone through two clocks.
      if (shown.until === null || (until !== null && Math.abs(shown.until - until) < 500)) return
      until = shown.until
      running?.cancel()
      const left = Math.max(0, until - Date.now())
      running = light.animate([{ transform: `translateX(${(Math.min(1, left / 60_000) - 1) * 100}%)` }, { transform: 'translateX(-100%)' }], { duration: left, fill: 'forwards' })
    },
  }
}
