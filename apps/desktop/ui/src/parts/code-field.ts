import { isComplete, NO_CODE, readCode, showCode, type Rejected, type TypedCode } from '../../../../web/src/code.ts'
import { findLink } from '../../../../web/src/link.ts'
import type { Store } from '../state.ts'
import { explain } from '../words.ts'
import { codeText, h, setText, show, type Part } from './common.ts'

const REJECTED: Readonly<Record<Rejected, string>> = {
  o: 'No code has an O or a 0 in it. It may be a Q or a D.',
  i: 'No code has a 1, an I or an L in it. It may be a 7, a T or a J.',
  other: 'Codes only have letters and numbers in them.',
}
/** Long enough to see the last character arrive. */
const BEFORE_SENDING = 220

export interface CodeField extends Part {
  /** The box to type in, which sits in the picture of the display. */
  readonly input: HTMLInputElement
  /** What the display draws between the two groups, laid over the gap in the box. */
  readonly dash: HTMLElement
  update(): void
  focus(): void
  /** For the next time. */
  clear(): void
}

/** The field for a typed code, and the button and messages that belong to it. */
export function codeField(store: Store): CodeField {
  let code: TypedCode = NO_CODE
  let hint = ''
  let failed: unknown = null
  let meant: string | null = null
  let sending: ReturnType<typeof setTimeout> | undefined

  const input = h('input', {
    form: 'code-form', id: 'code', class: 'code-input', type: 'text', name: 'code',
    autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', 'aria-describedby': 'code-message', maxlength: 400,
    oninput: read,
    onpaste: (event: ClipboardEvent) => {
      const link = findLink(event.clipboardData?.getData('text') ?? '')
      if (!link) return
      event.preventDefault()
      store.bridge.ask({ do: 'open', link })
    },
  })
  // Set like the box, with its letters unseen: the trail then falls where the gap is.
  const shadow = codeText({ class: 'code code-shadow', 'aria-hidden': 'true' }, input)
  const message = h('p', { id: 'code-message', class: 'code-message', 'aria-live': 'polite' })
  const button = h('button', { type: 'submit', class: 'big' }, h('span', {}, 'Connect'))
  const el = h('form', { id: 'code-form', class: 'code-form', novalidate: true, onsubmit: (event: SubmitEvent) => {
    event.preventDefault()
    send()
  } }, message, button)

  function put(value: string, caret: number): void {
    input.value = value
    input.setSelectionRange(caret, caret)
  }

  function read(): void {
    clearTimeout(sending)
    const link = findLink(input.value)
    if (link) return store.bridge.ask({ do: 'open', link })
    const reading = readCode(input.value, input.selectionStart ?? input.value.length, code)
    code = reading.code
    if (input.value !== reading.value) put(reading.value, reading.caret)
    hint = reading.rejected ? REJECTED[reading.rejected] : ''
    failed = store.value.view.codeFailure
    update()
    if (isComplete(code, store.value.view.codeLength) === 'yes') sending = setTimeout(send, BEFORE_SENDING)
  }

  function send(): void {
    clearTimeout(sending)
    if (isComplete(code, store.value.view.codeLength) === 'no') {
      hint = code.chars ? 'That is not the whole code yet. It has two groups, and four characters in the second.' : 'Type the code that the display shows.'
      update()
      input.focus()
      return
    }
    hint = ''
    const only = store.value.only
    // Whoever typed another first half means another display.
    const stillMeant = only?.half !== undefined && code.chars.startsWith(only.half)
    store.bridge.ask({ do: 'code', code: code.chars, ...(stillMeant && { only: only.id }) })
  }

  function update(): void {
    const { view, only } = store.value
    if (only && only.id !== meant) {
      // Half of the code is known already: the display says it to everyone nearby.
      code = { chars: only.half ?? '', gap: only.half?.length ?? null, whole: false }
      hint = ''
      const shown = code.chars ? `${code.chars} ` : ''
      put(shown, shown.length)
    }
    meant = only?.id ?? null
    const fresh = view.codeFailure !== null && view.codeFailure !== failed
    if (fresh) {
      const said = explain(view.codeFailure!, { display: null, site: view.site, now: new Date() })
      hint = `${said.title}. ${said.body}`
      failed = view.codeFailure
      // Selected, so that typing starts afresh and a single wrong letter can still be mended.
      input.focus()
      input.select()
    }
    setText(message, hint)
    message.classList.toggle('is-problem', hint !== '')
    input.readOnly = view.checkingCode
    input.setAttribute('aria-invalid', String(hint !== ''))
    shadow.set(input.value)
    shadow.fit()
    const incomplete = isComplete(code, null) === 'no'
    button.classList.toggle('is-quiet', incomplete)
    // A whole code goes off by itself, so the button is for those who look for one.
    show(button, code.chars !== '')
    setText(button.firstElementChild!, view.checkingCode ? 'Connecting' : 'Connect')
  }

  return {
    el, input, update,
    clear() {
      clearTimeout(sending)
      code = NO_CODE
      hint = ''
      input.value = ''
    },
    dash: shadow.el,
    focus: () => {
      input.focus()
      if (store.value.only) input.setSelectionRange(input.value.length, input.value.length)
    },
    remove: () => clearTimeout(sending),
  }
}

/** How a code is written on the display. */
export const written = (chars: string): string => showCode({ chars, gap: null, whole: true })
