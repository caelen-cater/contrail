// The box for the code. It works as a plain text box before this has loaded: this sets the code as the display
// sets it, says what is wrong with a character that no code has, and sends a finished code on its way.
import { NO_CODE, isComplete, readCode, showCode, type TypedCode } from '../../apps/web/src/code.ts'
import { NO_CODE_YET, REJECTED, TOO_SHORT, addressFor, linkIn, longestFrom } from './code-logic.ts'

/** Long enough to see the last character arrive. */
const BEFORE_LEAVING = 260
/** Long enough to see that the code is on its way. The page that sends goes on from there. */
const ON_ITS_WAY = 380
const FINDING = 'Finding the display'

/** `which` is the box: the page may have the first one again at its end. */
export function startCode(calm: MediaQueryList, which = '#code'): void {
  const form = document.querySelector<HTMLFormElement>(which)
  const input = form?.querySelector<HTMLInputElement>('input')
  const button = form?.querySelector<HTMLButtonElement>('.code-go')
  const says = form?.querySelector<HTMLElement>('.code-says')
  const shadow = form?.querySelector<HTMLElement>('.code-shadow')
  const label = form?.querySelector<HTMLElement>('label')
  if (!form || !input || !button || !says || !shadow || !label) return
  const asks = label.textContent
  const run = shadow.firstElementChild as HTMLElement
  const [first, dash, second] = [...run.children] as [HTMLElement, HTMLElement, HTMLElement]

  let code: TypedCode = NO_CODE
  /** The longest code this service gives out, once it has said. Until then a code of six may be the start of a longer one. */
  let longest: number | null = null
  let leaving: ReturnType<typeof setTimeout> | undefined
  let gone = false
  /** The last thing put in held a character that no code has. The arrow waits until that is mended. */
  let refused = false
  /** An input method is still putting a character together, and the box is its own until it has. */
  let composing = false

  function draw(): void {
    const shown = showCode(code)
    const gap = shown.indexOf(' ')
    first.textContent = gap === -1 ? shown : shown.slice(0, gap)
    second.textContent = gap === -1 ? '' : shown.slice(gap + 1)
    dash.hidden = gap === -1
    button!.disabled = refused || isComplete(code, longest) === 'no'
    fit()
  }

  /** A long code is made smaller until it has room. Everything about it is sized in ems. */
  function fit(): void {
    form!.style.setProperty('--fit', '1')
    const room = shadow!.clientWidth
    const full = run.getBoundingClientRect().width
    if (room && full > room) form!.style.setProperty('--fit', String(Math.floor((room / full) * 1000) / 1000))
  }

  /** A whole link in place of a code: the one from a display's QR code opens that display, and one to the page that sends gives up its code. */
  function follow(text: string): boolean {
    const link = linkIn(text, location.host)
    if (!link) return false
    if (link.kind === 'code') {
      input!.value = link.code
      read()
      return true
    }
    clearTimeout(leaving)
    gone = true
    input!.value = ''
    location.assign(link.address)
    return true
  }

  function read(): void {
    if (composing) return
    clearTimeout(leaving)
    if (/[:/]/.test(input!.value) && follow(input!.value)) return
    // Letters and figures of full width, as a Japanese keyboard gives them, are the same characters.
    const reading = readCode(input!.value.normalize('NFKC'), input!.selectionStart ?? input!.value.length, code)
    code = reading.code
    refused = reading.rejected !== null
    if (input!.value !== reading.value) {
      input!.value = reading.value
      input!.setSelectionRange(reading.caret, reading.caret)
    }
    says!.textContent = reading.rejected ? REJECTED[reading.rejected] : ''
    input!.setAttribute('aria-invalid', String(Boolean(reading.rejected)))
    draw()
    if (!refused && isComplete(code, longest) === 'yes') leaving = setTimeout(leave, BEFORE_LEAVING)
  }

  function leave(): void {
    clearTimeout(leaving)
    if (gone) return
    if (isComplete(code, longest) === 'no') {
      says!.textContent = code.chars ? TOO_SHORT : NO_CODE_YET
      input!.focus()
      return
    }
    // What was refused stays said, and nothing that held it is sent.
    if (refused) return input!.focus()
    gone = true
    const there = addressFor(code.chars)
    if (calm.matches) return location.assign(there)
    // What the page that sends shows first, shown here already: the code stays, and everything else changes around it.
    label!.textContent = FINDING
    says!.textContent = ''
    input!.readOnly = true
    document.documentElement.classList.add('flying')
    setTimeout(() => location.assign(there), ON_ITS_WAY)
  }

  input.addEventListener('input', read)
  input.addEventListener('compositionstart', () => { composing = true })
  input.addEventListener('compositionend', () => { composing = false; read() })
  input.addEventListener('paste', event => {
    if (follow(event.clipboardData?.getData('text') ?? '')) event.preventDefault()
  })
  form.addEventListener('submit', event => { event.preventDefault(); leave() })
  // A form whose button is switched off does not send itself, and Enter on a code that is too short deserves an answer.
  input.addEventListener('keydown', event => { if (event.key === 'Enter' && button.disabled) leave() })
  addEventListener('resize', fit)
  document.fonts?.addEventListener('loadingdone', fit)
  // Back from the next page: the code is still in the box, and nothing is in flight.
  addEventListener('pageshow', () => {
    gone = false
    label.textContent = asks
    input.readOnly = false
    document.documentElement.classList.remove('flying')
  })
  if (which === '#code') document.querySelector('.again')?.addEventListener('click', event => {
    event.preventDefault()
    scrollTo({ top: 0, behavior: calm.matches ? 'auto' : 'smooth' })
    input.focus({ preventScroll: true })
  })

  // Whatever was typed before this loaded.
  if (input.value.trim()) read()
  else draw()

  fetch('/.well-known/contrail', { credentials: 'omit' })
    .then(answer => answer.json())
    .then((answer: unknown) => {
      longest = longestFrom(answer)
      if (longest !== null && code.chars) read()
    })
    .catch(() => { /* the button is there for a code that may be longer */ })
}
