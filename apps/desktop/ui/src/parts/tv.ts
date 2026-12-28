import type { Shown, Store } from '../state.ts'
import { spellCode } from '../../../../web/src/code.ts'
import { written, type CodeField } from './code-field.ts'
import { codeText, fadeIn, h, icon, setText, show } from './common.ts'

export interface Tv {
  readonly el: HTMLElement
  update(shown: Shown): void
}

const IDLE: readonly Shown[] = ['ready', 'choosing', 'picking', 'region', 'address', 'queue', 'sending', 'trouble', 'several']

/**
 * A picture of the display: black, 16 by 9, and always there. Whatever happens on the
 * real one happens on it too, so that a person can match the two at a glance.
 */
export function tv(store: Store, code: CodeField): Tv {
  const name = h('p', { class: 'tv-name' })
  const label = h('label', { for: 'code', class: 'tv-name' })
  const caption = h('p', { class: 'tv-caption' })
  const digits = codeText({ class: 'code tv-code', role: 'text' })
  const mark = h('div', { class: 'tv-mark', 'aria-hidden': 'true' }, icon('mark'))
  const image = h('img', { alt: '' })
  const whole = h('div', { class: 'tv-whole' })
  const picture = h('div', { class: 'tv-picture', hidden: true, 'aria-hidden': 'true' }, image, whole)
  const line = h('i', { class: 'code-line' })
  const { card, updateCard } = promptCard(store)
  const el = h('section', { class: 'tv', 'aria-label': 'On the display' }, picture, mark, digits.el, caption, name, label, code.input, code.dash, line, card)

  function update(shown: Shown): void {
    const { view, only, picture: address } = store.value
    const { display, code: typed, showing, found } = view
    el.dataset['scene'] = shown
    const home = shown === 'home'

    for (const part of [label, code.input, code.dash, line]) show(part, home)
    setText(label, only ? `Code on ${only.name ?? 'that display'}` : view.displays.length ? 'Code on another display' : 'Code on the display')
    setText(name, display?.name ?? '')
    show(name, Boolean(display?.name) && !home)

    // Nothing is on it yet, so it shows its code, or our mark when nobody typed one.
    const idle = IDLE.includes(shown)
    if (typed) {
      const chars = typed.replaceAll(' ', '')
      digits.set(written(chars))
      digits.el.setAttribute('aria-label', `Code ${spellCode(chars)}`)
    }
    show(digits.el, idle && Boolean(typed) && shown !== 'trouble')
    digits.fit()
    show(mark, idle && (!typed || shown === 'trouble'))
    mark.classList.toggle('is-searching', shown !== 'trouble' && display !== null && (!found || shown === 'sending' || shown === 'queue'))
    updateCard(shown)

    // A whole screen has this window on it, and a picture of itself in that without end.
    const mirror = shown === 'mirror' && showing !== null
    const isWhole = showing?.source === 'screen'
    show(whole, isWhole)
    show(image, !isWhole && address !== null)
    if (address && !isWhole && image.src !== address) image.src = address
    const full = mirror && (isWhole || address !== null)
    if (full && picture.hidden) fadeIn(picture)
    show(picture, full)
    el.classList.toggle('has-picture', full)
    el.classList.toggle('is-dim', Boolean(view.playing?.hidden) || !view.connected || Boolean(showing?.held))

    setText(caption, captionFor(shown))
    show(caption, caption.textContent !== '')
  }

  function captionFor(shown: Shown): string {
    const { showing, playing } = store.value.view
    if (shown === 'mirror') return showing?.source === 'screen' ? 'Your whole screen' : ''
    if ((shown !== 'remote' && shown !== 'replace') || !playing?.mode) return ''
    if (playing.title) return playing.title
    return playing.mode === 'mirror' ? `${playing.owner ?? 'Someone'}’s screen` : ''
  }

  return { el, update }
}

/** The question as the display shows it. With a number, the digits are typed right where they are read. */
function promptCard(store: Store): { card: HTMLElement; updateCard(shown: Shown): void } {
  const who = h('span', { class: 'card-name' })
  const title = h('p', { class: 'card-title' }, who, ' wants to share here')
  const number = h('input', {
    class: 'card-number', type: 'text', inputmode: 'numeric', pattern: '[0-9]*', maxlength: 2, autocomplete: 'off',
    'aria-label': 'Number on the display', 'aria-describedby': 'number-problem',
    oninput: () => {
      number.value = number.value.replace(/\D/g, '')
      drawDigits()
      if (number.value.length === 2) store.bridge.ask({ do: 'number', number: number.value })
    },
  })
  // The digits of the typeface are of many widths, so each is drawn in a place of its own, and the box to type in lies over both.
  const places = [h('i', {}), h('i', {})]
  const digits = h('div', { class: 'card-digits' }, number, h('span', { class: 'card-places', 'aria-hidden': 'true' }, ...places))
  const drawDigits = () => places.forEach((place, at) => setText(place, number.value[at] ?? ''))
  const problem = h('p', { id: 'number-problem', class: 'card-problem', 'aria-live': 'assertive' })
  // How long there is to answer, as the display draws it: a trail that gets shorter, with its light at the head.
  const trail = h('i', {})
  const light = h('b', {})
  const card = h('div', { class: 'card' }, h('p', { class: 'card-kicker' }, 'Someone new'), title, digits, problem,
    h('div', { class: 'card-time', 'aria-hidden': 'true' }, trail, light))
  let running: Animation[] = []
  let until: number | null = null
  let last: Shown | null = null
  let wasWrong = false

  function stop(): void {
    for (const animation of running) animation.cancel()
    running = []
  }

  return {
    card,
    updateCard(shown) {
      const { me, askedUntil, numberWrong, checkingNumber } = store.value.view
      const visible = shown === 'approve' || shown === 'number'
      show(card, visible)
      if (!visible) {
        stop()
        until = null
        last = shown
        return
      }
      setText(who, me)
      show(digits, shown === 'number')
      number.readOnly = checkingNumber
      setText(problem, numberWrong ? 'That is not the number. Look again.' : '')
      number.setAttribute('aria-invalid', String(numberWrong))
      if (shown !== last) {
        number.value = ''
        fadeIn(card, 12)
        last = shown
      } else if (numberWrong && !wasWrong) {
        number.value = ''
        number.focus()
      }
      wasWrong = numberWrong
      drawDigits()
      if (askedUntil !== null && askedUntil !== until) {
        until = askedUntil
        stop()
        const left = Math.max(0, until - Date.now())
        const share = Math.min(1, left / 60_000)
        running = [
          trail.animate([{ transform: `scaleX(${share})` }, { transform: 'scaleX(0)' }], { duration: left, fill: 'forwards' }),
          light.animate([{ transform: `translateX(${(share - 1) * 100}%)` }, { transform: 'translateX(-100%)' }], { duration: left, fill: 'forwards' }),
        ]
      }
    },
  }
}
