import type { App } from '../app.ts'
import type { Content, Scene } from '../state.ts'
import { isOurs } from '../state.ts'
import { spellCode } from '../code.ts'
import { fly } from './flight.ts'
import { fadeIn, h, setText, show } from './dom.ts'
import { icon } from './icons.ts'
import { written, type CodeField } from './code-field.ts'
import { codeText } from './code-text.ts'

export interface Tv {
  readonly el: HTMLElement
  update(scene: Scene): void
}

/**
 * A picture of the display: black, 16 by 9, and always there. Whatever happens on the
 * real one happens on it too, so that a person can match the two at a glance.
 */
export function tv(app: App, code: CodeField): Tv {
  const name = h('p', { class: 'tv-name' })
  const label = h('label', { for: 'code', class: 'tv-name' })
  const caption = h('p', { class: 'tv-caption' })
  const digits = codeText({ class: 'code tv-code', role: 'text' })
  const mark = h('div', { class: 'tv-mark', 'aria-hidden': 'true' }, icon('mark'))
  const picture = h('div', { class: 'tv-picture', hidden: true, 'aria-hidden': 'true' })
  const line = h('i', { class: 'code-line' })
  const { card, updateCard } = promptCard(app)
  const el = h('section', { class: 'tv', 'aria-label': 'On the display' }, picture, mark, digits.el, caption, name, label, code.input, code.dash, line, card)

  let shown: Content | null = null
  let undo = () => {}

  function update(scene: Scene): void {
    const { device, code: typed, status, showing, found, mine, known } = app.store.value
    el.dataset['scene'] = scene

    show(label, scene === 'code')
    show(code.input, scene === 'code')
    show(code.dash, scene === 'code')
    show(line, scene === 'code')
    setText(label, known.length ? 'Code on another display' : 'Code on the display')
    setText(name, device?.name ?? '')
    show(name, Boolean(device?.name) && scene !== 'code')

    // Nothing is on it yet, so it shows its code, or our mark when nobody typed one.
    const idle = ['ready', 'choosing', 'address', 'queue', 'sending', 'trouble'].includes(scene)
    if (typed) {
      digits.set(written(typed))
      digits.el.setAttribute('aria-label', `Code ${spellCode(typed)}`)
    }
    show(digits.el, idle && Boolean(typed) && scene !== 'trouble')
    digits.fit()
    show(mark, idle && (!typed || scene === 'trouble'))
    mark.classList.toggle('is-searching', scene !== 'trouble' && (!found || scene === 'sending' || scene === 'queue'))

    updateCard(scene)

    const content = scene === 'mirror' || (scene === 'remote' && showing) ? showing : null
    if (content !== shown) {
      undo()
      undo = content ? fill(picture, content) : empty(picture)
      shown = content
      show(picture, content !== null)
      if (content) fly(el, picture)
    }
    const video = picture.querySelector('video')
    if (video && content && 'capture' in content) mine?.held ? video.pause() : void video.play().catch(() => {})
    el.classList.toggle('is-dim', Boolean(status?.hidden) || app.store.value.connection === 'down' || Boolean(mine?.held))

    setText(caption, captionFor(scene))
    show(caption, caption.textContent !== '')
    el.classList.toggle('has-picture', picture.childElementCount > 0 && content !== null)
  }

  function captionFor(scene: Scene): string {
    const { status, showing } = app.store.value
    if (scene === 'mirror' && showing?.source === 'screen' && showing.capture.surface === 'monitor') return 'Your whole screen'
    if ((scene !== 'remote' && scene !== 'replace') || !status?.session) return ''
    if (status.media?.title) return status.media.title
    if (status.session.mode === 'mirror') return isOurs(app.store.value) ? 'Your screen, from another tab' : `${status.session.owner.name}’s screen`
    return ''
  }

  return { el, update }
}

/** Puts a small version of what is shared on the picture. Returns how to take it down. */
function fill(picture: HTMLElement, content: Content): () => void {
  let release = () => {}
  if ('capture' in content) {
    // A whole screen has this page on it, and a picture of itself in that without end.
    if (content.capture.surface !== 'monitor') {
      const video = h('video', { muted: true, playsinline: true, autoplay: true })
      video.muted = true
      video.srcObject = content.capture.stream
      picture.replaceChildren(video)
      release = () => (video.srcObject = null)
    } else {
      picture.replaceChildren(h('div', { class: 'tv-whole' }))
    }
  } else if (content.source === 'file' && content.file.type.startsWith('image/')) {
    const url = URL.createObjectURL(content.file)
    picture.replaceChildren(h('img', { src: url, alt: '' }))
    release = () => URL.revokeObjectURL(url)
  } else {
    picture.replaceChildren()
  }
  return () => {
    release()
    picture.replaceChildren()
  }
}

function empty(picture: HTMLElement): () => void {
  picture.replaceChildren()
  return () => {}
}

/** The question as the display shows it. With a number, the digits are typed right where they are read. */
function promptCard(app: App): { card: HTMLElement; updateCard(scene: Scene): void } {
  const who = h('span', { class: 'card-name' })
  const title = h('p', { class: 'card-title' }, who, ' wants to share here')
  const number = h('input', {
    class: 'card-number', type: 'text', inputmode: 'numeric', pattern: '[0-9]*', maxlength: 2, autocomplete: 'off',
    enterkeyhint: 'done', 'aria-label': 'Number on the display', 'aria-describedby': 'number-problem',
    oninput: () => {
      number.value = number.value.replace(/\D/g, '')
      drawDigits()
      if (number.value.length === 2) void app.answer(number.value)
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
  let until = 0
  let last: Scene | null = null

  return {
    card,
    updateCard(scene) {
      const { approval, me, numberWrong, checkingNumber } = app.store.value
      const visible = scene === 'approve' || scene === 'number'
      show(card, visible)
      if (!visible) {
        for (const animation of running) animation.cancel()
        running = []
        until = 0
        last = scene
        return
      }
      setText(who, me)
      show(digits, scene === 'number')
      number.readOnly = checkingNumber
      setText(problem, numberWrong ? 'That is not the number. Look again.' : '')
      number.setAttribute('aria-invalid', String(numberWrong))
      if (numberWrong && number.value.length === 2) {
        number.value = ''
        number.focus()
      }
      if (scene !== last) {
        number.value = ''
        fadeIn(card, 12)
        last = scene
      }
      drawDigits()
      if (approval?.state === 'asking' && approval.until !== until) {
        until = approval.until
        for (const animation of running) animation.cancel()
        const left = Math.max(0, until - performance.now())
        const share = Math.min(1, left / 60_000)
        running = [
          trail.animate([{ transform: `scaleX(${share})` }, { transform: 'scaleX(0)' }], { duration: left, fill: 'forwards' }),
          light.animate([{ transform: `translateX(${(share - 1) * 100}%)` }, { transform: 'translateX(-100%)' }], { duration: left, fill: 'forwards' }),
        ]
      }
    },
  }
}
