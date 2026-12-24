import { h, setText, show } from './dom.ts'

export interface CodeText {
  readonly el: HTMLElement
  /** Takes what `showCode` gives: `K7 4M9X`. */
  set(shown: string): void
  /** Makes it as large as its place allows. */
  fit(): void
}

/**
 * A code as the display sets it: wide capitals, and where the two groups part, a short trail
 * with its light at the head. The gap stays a space, so that the text still reads `K7 4M9X`
 * to whoever copies it or has it read out.
 *
 * `under` is a box with the same text in the same type, which then gets the same size.
 */
export function codeText(props: Parameters<typeof h>[1] = {}, under?: HTMLElement): CodeText {
  const first = h('span', {})
  const dash = h('span', { class: 'code-dash', hidden: true }, ' ')
  const second = h('span', {})
  const run = h('span', { class: 'code-run' }, first, dash, second)
  const el = h('p', props, run)
  let written = ''
  let share = 1
  let measured = false

  /** Everything about the code is sized in ems, so its share of the room is the same on every display and is worked out once for each code. */
  function fit(): void {
    if (measured) return
    const room = el.clientWidth
    // Not on the page yet. Whoever shows it asks again.
    if (!room) return
    const full = run.getBoundingClientRect().width / share
    share = full > room ? Math.floor(room / full * 1000) / 1000 : 1
    for (const node of [el, under]) node?.style.setProperty('--fit', String(share))
    measured = true
  }

  // A code that was set before the font was there is as wide as the font that stood in for it.
  document.fonts.addEventListener('loadingdone', () => {
    measured = false
    fit()
  })

  return {
    el,
    set(shown) {
      if (shown === written) return
      written = shown
      measured = false
      const gap = shown.indexOf(' ')
      setText(first, gap === -1 ? shown : shown.slice(0, gap))
      setText(second, gap === -1 ? '' : shown.slice(gap + 1))
      show(dash, gap !== -1)
    },
    fit,
  }
}
