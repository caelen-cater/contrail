import type { App } from '../app.ts'
import { isComplete, NO_CODE, readCode, type Rejected, type TypedCode } from '../code.ts'
import { findLink } from '../link.ts'
import { codeText } from './code-text.ts'
import { h, setText, show, type Part } from './dom.ts'
import { icon } from './icons.ts'

const REJECTED: Readonly<Record<Rejected, string>> = {
  o: 'No code has an O or a 0 in it. It may be a Q or a D.',
  i: 'No code has a 1, an I or an L in it. It may be a 7, a T or a J.',
  other: 'Codes only have letters and numbers in them.',
}
/** Long enough to see the last character arrive. */
const BEFORE_SENDING = 220

export interface CodeField extends Part {
  /** The code and the line it stands on. */
  readonly row: HTMLElement
  readonly line: HTMLElement
  /** What is wrong with the code, when something is. */
  readonly message: HTMLElement
  /** The site that a code belongs to, for a display that names another one. */
  readonly more: HTMLElement
  /** Takes the code that came with the address, and sends it on if it is a whole one. */
  take(): void
  update(): void
  focus(): void
  /** Whether a code stands in the box. */
  filled(): boolean
}

/**
 * The line that a code is typed on, as the landing page has it. It is a form of one field: the arrow beside it is
 * there for a code that may or may not be complete.
 */
export function codeField(app: App, problem: () => string | null): CodeField {
  let code: TypedCode = NO_CODE
  let hint = ''
  let sending: ReturnType<typeof setTimeout> | undefined
  /** An input method is still putting a character together, and the box is its own until it has. */
  let composing = false

  const input = h('input', {
    id: 'code', class: 'code-input code-type', type: 'text', name: 'code', placeholder: ' ',
    autocomplete: 'off', autocapitalize: 'characters', autocorrect: 'off', spellcheck: 'false',
    inputmode: 'text', enterkeyhint: 'go', 'aria-labelledby': 'title', 'aria-describedby': 'code-message', maxlength: 400,
    oninput: read,
    // A form whose only button is switched off is not sent, and Enter on half a code deserves an answer.
    onkeydown: (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || event.isComposing || !button.disabled || app.store.value.checkingCode) return
      event.preventDefault()
      send()
    },
    oncompositionstart: () => (composing = true),
    oncompositionend: () => {
      composing = false
      read()
    },
    onpaste: (event: ClipboardEvent) => {
      const link = findLink(event.clipboardData?.getData('text') ?? '')
      if (!link) return
      event.preventDefault()
      app.openLink(link)
    },
  })
  // Set like the box, with its letters unseen: the trail then falls where the gap is, in whatever font is there.
  const shadow = codeText({ class: 'code-shadow code-type', 'aria-hidden': 'true' }, input)
  const box = h('div', { class: 'code-box' }, input, h('i', { class: 'code-caret', 'aria-hidden': 'true' }), shadow.el)
  const button = h('button', { type: 'submit', class: 'code-go', 'aria-label': 'Connect', disabled: true }, icon('go'))
  const row = h('form', { class: 'code-row', novalidate: true, onsubmit: (event: SubmitEvent) => {
    event.preventDefault()
    send()
  } }, box, button)
  const line = h('span', { class: 'code-line' })
  const message = h('p', { id: 'code-message', class: 'code-message', role: 'status' })
  const site = h('input', {
    id: 'site', type: 'text', class: 'sky-input', placeholder: 'contrail.example.org',
    autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', inputmode: 'url', enterkeyhint: 'go',
    onkeydown: (event: KeyboardEvent) => {
      if (event.key === 'Enter') send()
    },
  })
  const siteRow = h('div', { class: 'site', hidden: true }, h('label', { for: 'site' }, 'Site next to the code'), site)
  const otherSite = h('button', { type: 'button', class: 'text-button', hidden: true, onclick: () => {
    show(siteRow, true)
    show(otherSite, false)
    site.focus()
  } }, 'The display names another site')
  const more = h('div', { class: 'code-more' }, siteRow, otherSite)

  function read(): void {
    if (composing) return
    clearTimeout(sending)
    sending = undefined
    const link = findLink(input.value)
    if (link) return app.openLink(link)
    const reading = readCode(input.value, input.selectionStart ?? input.value.length, code)
    code = reading.code
    if (input.value !== reading.value) {
      input.value = reading.value
      input.setSelectionRange(reading.caret, reading.caret)
    }
    hint = reading.rejected ? REJECTED[reading.rejected] : ''
    app.clearCodeTrouble()
    update()
    if (isComplete(code, app.store.value.codeLength) === 'yes' && siteRow.hidden) sending = setTimeout(send, BEFORE_SENDING)
  }

  function send(): void {
    clearTimeout(sending)
    sending = undefined
    if (isComplete(code, app.store.value.codeLength) === 'no') {
      hint = code.chars ? 'That is not the whole code yet. It has two groups, and four characters in the second.' : 'Type the code that the display shows.'
      update()
      input.focus()
      return
    }
    void app.submitCode(code.chars, site.value.trim() || undefined).then(() => {
      if (!app.store.value.codeTrouble) return
      // Selected, so that typing starts afresh and a single wrong letter can still be mended.
      input.focus()
      input.select()
    })
  }

  function take(): void {
    const given = app.takeGivenCode()
    if (!given) return
    code = NO_CODE
    input.value = given
    read()
    // Whoever typed it on the page before has seen its last character arrive there.
    if (sending !== undefined && isComplete(code, app.store.value.codeLength) === 'yes') send()
  }

  function update(): void {
    const { checkingCode, codeTrouble } = app.store.value
    const text = hint || problem() || ''
    setText(message, text)
    message.classList.toggle('is-problem', Boolean(text))
    if (codeTrouble?.reason === 'code_unknown') show(otherSite, siteRow.hidden === true)
    input.readOnly = checkingCode
    input.setAttribute('aria-invalid', String(Boolean(text)))
    shadow.set(input.value)
    shadow.fit()
    button.disabled = checkingCode || Boolean(hint) || isComplete(code, null) === 'no'
  }

  return {
    el: row, row, line, message, more, take, update,
    focus: () => input.focus(),
    filled: () => input.value !== '',
    remove: () => clearTimeout(sending),
  }
}
