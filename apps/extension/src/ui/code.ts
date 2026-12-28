/** The box for a code, on the picture of the display, and what belongs under it. */
import { findLink, isWhole, readCode, type Typed } from '@contrail/sdk/src/button/code.ts'
import { h, setText, show } from '@contrail/sdk/src/button/dom.ts'
import { NOT_WHOLE, straying } from '@contrail/sdk/src/button/words.ts'

/** Long enough to see the last character arrive. */
const BEFORE_SENDING = 220

export interface CodeBox {
  readonly box: HTMLElement
  readonly form: HTMLElement
  readonly input: HTMLInputElement
  /** The code has done its work. It is good for one time. */
  clear(): void
  update(state: { label: string; checking: boolean; problem: string; longest: number | null }): void
}

export function codeBox(type: (code: string) => void, open: (link: string) => void): CodeBox {
  let typed: Typed = readCode('', 0)
  let state = { label: '', checking: false, problem: '', longest: null as number | null }
  let hint = ''
  /** Changed since it was last tried. */
  let edited = false
  let sending: ReturnType<typeof setTimeout> | undefined

  const label = h('label', { class: 'code-label', for: 'code' })
  const input = h('input', {
    id: 'code', class: 'code-input', type: 'text', form: 'code-form', autocomplete: 'off', autocapitalize: 'characters', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'go', 'aria-describedby': 'code-problem',
    oninput: (event: InputEvent) => {
      clearTimeout(sending)
      const link = findLink(input.value)
      if (link) return open(link)
      const { length } = typed.chars
      typed = readCode(input.value, input.selectionStart ?? input.value.length)
      input.value = typed.shown
      input.setSelectionRange(typed.caret, typed.caret)
      hint = typed.stray ? straying(typed.stray) : ''
      edited = true
      draw()
      if (isWhole(typed, state.longest, event.inputType === 'insertFromPaste' || typed.chars.length > length + 1) === 'yes') sending = setTimeout(send, BEFORE_SENDING)
    },
  })
  // The same text on top of the box with its letters unseen, so that the trail falls where the gap is.
  const [first, second] = [h('span'), h('span')]
  const dash = h('span', { class: 'code-dash' }, ' ')
  const run = h('span', { class: 'code-run' }, first, dash, second)
  const box = h('div', { class: 'code-box' }, label, input, h('p', { class: 'code-over', 'aria-hidden': 'true' }, run), h('i', { class: 'code-line' }))
  const problem = h('p', { id: 'code-problem', class: 'problem', 'aria-live': 'polite' })
  const connect = h('button', { type: 'submit', class: 'main' })
  const form = h('form', { id: 'code-form', class: 'code-form', novalidate: true, onsubmit: (event: SubmitEvent) => {
    event.preventDefault()
    if (isWhole(typed, null, false) !== 'no') return send()
    hint = NOT_WHOLE
    draw()
    input.focus()
  } }, problem, connect)

  function send(): void {
    clearTimeout(sending)
    edited = false
    type(typed.chars)
  }

  /** As large as its place allows. All of it is sized in ems, so one measurement is enough. */
  function fit(): void {
    const room = input.clientWidth
    if (!room) return
    box.style.setProperty('--fit', '1')
    const wide = run.getBoundingClientRect().width
    if (wide > room) box.style.setProperty('--fit', String(Math.floor((room / wide) * 1000) / 1000))
  }

  function draw(): void {
    setText(label, state.label)
    const text = hint || (edited ? '' : state.problem)
    setText(problem, text)
    input.setAttribute('aria-invalid', String(Boolean(text)))
    input.readOnly = state.checking
    const [front = '', back] = input.value.split(' ')
    setText(first, front)
    setText(second, back ?? '')
    show(dash, back !== undefined)
    fit()
    setText(connect, state.checking ? 'Connecting' : 'Connect')
    connect.classList.toggle('is-early', isWhole(typed, null, false) === 'no')
  }

  document.fonts.addEventListener('loadingdone', fit)
  return {
    box, form, input,
    clear() {
      if (!typed.chars) return
      input.value = ''
      typed = readCode('', 0)
      hint = ''
      draw()
    },
    update(next) {
      const failed = next.problem !== '' && next.problem !== state.problem
      const late = state.longest === null && next.longest !== null
      state = next
      draw()
      // Selected, so that typing starts afresh and a single wrong letter can still be mended.
      if (failed) input.select()
      // How long codes are here can come after the last character.
      if (late && edited && isWhole(typed, next.longest, false) === 'yes') send()
    },
  }
}
