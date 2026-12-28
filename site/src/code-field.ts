// The box for the code. It works as a plain text box before this has loaded: this sets the code as the display
// sets it, says what is wrong with a character that no code has, and sends a finished code on its way.
import { NO_CODE, isComplete, readCode, showCode, type TypedCode } from '../../apps/web/src/code.ts'
import { NO_CODE_YET, REJECTED, TOO_SHORT, addressFor, longestFrom } from './code-logic.ts'

/** Long enough to see the last character arrive. */
const BEFORE_LEAVING = 260
const FLIGHT = 1050

export function startCode(calm: MediaQueryList): void {
  const form = document.querySelector<HTMLFormElement>('#code')
  const input = form?.querySelector<HTMLInputElement>('input')
  const button = form?.querySelector<HTMLButtonElement>('.code-go')
  const says = form?.querySelector<HTMLElement>('.code-says')
  const shadow = form?.querySelector<HTMLElement>('.code-shadow')
  const flight = document.querySelector<HTMLElement>('.flight')
  if (!form || !input || !button || !says || !shadow) return
  const run = shadow.firstElementChild as HTMLElement
  const [first, dash, second] = [...run.children] as [HTMLElement, HTMLElement, HTMLElement]

  let code: TypedCode = NO_CODE
  /** The longest code this service gives out, once it has said. Until then a code of six may be the start of a longer one. */
  let longest: number | null = null
  let leaving: ReturnType<typeof setTimeout> | undefined
  let gone = false

  function draw(): void {
    const shown = showCode(code)
    const gap = shown.indexOf(' ')
    first.textContent = gap === -1 ? shown : shown.slice(0, gap)
    second.textContent = gap === -1 ? '' : shown.slice(gap + 1)
    dash.hidden = gap === -1
    button!.disabled = isComplete(code, longest) === 'no'
    fit()
  }

  /** A long code is made smaller until it has room. Everything about it is sized in ems. */
  function fit(): void {
    form!.style.setProperty('--fit', '1')
    const room = shadow!.clientWidth
    const full = run.getBoundingClientRect().width
    if (room && full > room) form!.style.setProperty('--fit', String(Math.floor((room / full) * 1000) / 1000))
  }

  function read(): void {
    clearTimeout(leaving)
    const reading = readCode(input!.value, input!.selectionStart ?? input!.value.length, code)
    code = reading.code
    if (input!.value !== reading.value) {
      input!.value = reading.value
      input!.setSelectionRange(reading.caret, reading.caret)
    }
    says!.textContent = reading.rejected ? REJECTED[reading.rejected] : ''
    input!.setAttribute('aria-invalid', String(Boolean(reading.rejected)))
    draw()
    if (isComplete(code, longest) === 'yes') leaving = setTimeout(leave, BEFORE_LEAVING)
  }

  function leave(): void {
    clearTimeout(leaving)
    if (gone) return
    if (isComplete(code, longest) === 'no') {
      says!.textContent = code.chars ? TOO_SHORT : NO_CODE_YET
      input!.focus()
      return
    }
    gone = true
    const there = addressFor(code.chars)
    if (calm.matches || !flight || !fly(flight)) return location.assign(there)
    setTimeout(() => location.assign(there), FLIGHT)
  }

  /** Sets the trail off from the light in the code, towards the far top corner. False where there is nowhere to start from. */
  function fly(el: HTMLElement): boolean {
    const from = dash.getBoundingClientRect()
    if (!from.width) return false
    const x = from.right - from.width * 0.2, y = from.top + from.height * 0.514
    const dx = innerWidth + 60 - x, dy = -60 - y
    el.style.transform = `translate(${x}px, ${y}px) rotate(${Math.atan2(dy, dx)}rad)`
    el.style.setProperty('--reach', `${Math.hypot(dx, dy)}px`)
    document.documentElement.classList.add('flying')
    return true
  }

  input.addEventListener('input', read)
  form.addEventListener('submit', event => { event.preventDefault(); leave() })
  // A form whose button is switched off does not send itself, and Enter on a code that is too short deserves an answer.
  input.addEventListener('keydown', event => { if (event.key === 'Enter' && button.disabled) leave() })
  addEventListener('resize', fit)
  document.fonts?.addEventListener('loadingdone', fit)
  // Back from the next page: the code is still in the box, and nothing is in flight.
  addEventListener('pageshow', () => {
    gone = false
    document.documentElement.classList.remove('flying')
  })
  document.querySelector('.again')?.addEventListener('click', event => {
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
