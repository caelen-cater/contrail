// The day the page goes through. Every plate has a sky that fills the window and stands still. Moving the page
// takes the words of one plate away and brings the next sky in over the last, and its words while the last of that
// light arrives. It begins with the first turn of the wheel, so that nobody moves the page and sees nothing happen. Where a plate's words do not fit the window (a phone on
// its side, a page made twice as large), nothing is held still and the plates follow one another as a page does.
import { momentAt, plateHeight, type Moment } from './story.ts'

export interface Day {
  /** Tells `listener` whenever the first sky, the live one, comes into view or is covered. */
  onFirstSky(listener: (seen: boolean) => void): void
}

/** 0 where `at` is `from`, 1 where it is `to`, and no further. */
const ramp = (at: number, from: number, to: number): number => Math.min(1, Math.max(0, (at - from) / (to - from)))
const eased = (t: number): number => t * t * (3 - 2 * t)

// In heights of the window before the next plate begins: where the words go, the next sky comes, and its words come.
const WORDS_OUT = [0.97, 0.8] as const
const SKY_IN = [0.92, 0.6] as const
const WORDS_IN = [0.74, 0.5] as const
const DRIFT = 18
/** How many windows ahead a sky's picture is fetched. */
const AHEAD = 2.4
/** Where the light in the code on the display's card is, as shares of its screen. */
const CARD_LIGHT = [0.888, 0.892] as const

export function startDay(calm: MediaQueryList): Day {
  const root = document.documentElement
  const plates = [...document.querySelectorAll<HTMLElement>('.plate')]
  const skies = plates.map(plate => plate.querySelector<HTMLElement>('.sky')!)
  const words = plates.map(plate => plate.querySelector<HTMLElement>('.words')!)
  const top = document.querySelector<HTMLElement>('.top')
  const story = document.querySelector<HTMLElement>('.plate-fog')
  const storyAt = story ? plates.indexOf(story) : -1
  const last = plates.length - 1
  const listeners: ((seen: boolean) => void)[] = []
  let tops: number[] = []
  let height = 1
  let asked = false
  let pinned = false
  let firstSeen = true
  let moment: Moment = 1
  const written = new Map<string, string>()

  /** Writes only what has changed: every write is work for the page. */
  function write(el: HTMLElement, name: string, value: string, key: string): void {
    if (written.get(key) === value) return
    written.set(key, value)
    if (name.startsWith('--')) el.style.setProperty(name, value)
    else el.classList.toggle(name, value === '1')
  }

  function pin(on: boolean): void {
    pinned = on
    root.classList.toggle('pinned', on)
    // The plate with the display is as long as its four moments. Whoever asked for less motion sees one of them.
    const told = on && !calm.matches
    if (story) {
      story.style.height = told ? `${plateHeight(WORDS_OUT[0]) * 100}vh` : ''
      moment = 1
      if (told) story.dataset.step = '1'
      else delete story.dataset.step
    }
    if (!on) {
      written.clear()
      for (const el of [...skies, ...words]) { el.removeAttribute('style'); el.classList.remove('away', 'here') }
      top?.removeAttribute('style')
      top?.classList.remove('gone')
    }
  }

  function measure(): void {
    pin(true)
    // Held still, a plate's words have the window and no more.
    if (words.slice(0, last).some(el => el.scrollHeight > el.clientHeight + 1)) pin(false)
    height = innerHeight || 1
    tops = plates.map(plate => plate.offsetTop)
    paint()
  }

  /** The display on the second plate. */
  function show(next: Moment): void {
    if (!story || next === moment) return
    const arriving = moment === 1 && next === 2
    moment = next
    story.dataset.step = String(next)
    if (arriving) arrive()
  }

  /** The typed code crosses the sky as a trail, from the words to the card on the display. */
  function arrive(): void {
    const trail = story?.querySelector<HTMLElement>('.arrive')
    const from = story?.querySelector<HTMLElement>('[data-at="2"]')?.getBoundingClientRect()
    const before = story?.querySelector<HTMLElement>('[data-at="1"]')?.getBoundingClientRect()
    const screen = story?.querySelector<HTMLElement>('.screen')?.getBoundingClientRect()
    if (!trail || !from?.width || !before || !screen?.width) return
    // Where the words stand in two lines, it leaves from the end of the line that says so, and nothing is in its way.
    // Where every sentence has a line, the next ones are: there it comes in from the edge of the window, over the
    // display's own sky, so that it crosses no word.
    const open = Math.abs(from.top - before.top) < 4
    const x = open ? from.right + 30 : -20, y = open ? from.top + from.height * 0.5 : screen.top + screen.height * 0.3
    const dx = screen.left + screen.width * CARD_LIGHT[0] - x, dy = screen.top + screen.height * CARD_LIGHT[1] - y
    trail.style.transform = `translate(${x}px, ${y}px) rotate(${Math.atan2(dy, dx)}rad)`
    trail.style.setProperty('--reach', `${Math.hypot(dx, dy)}px`)
    trail.classList.remove('go')
    void trail.offsetWidth
    trail.classList.add('go')
  }

  function paint(): void {
    asked = false
    const y = Math.max(0, scrollY)
    const before = (i: number): number => (i > last ? Infinity : (tops[i]! - y) / height)
    for (let i = 0; i <= last; i++) if (before(i) < AHEAD) skies[i]!.classList.add('lit')
    if (!pinned) {
      const seen = before(1) > 0
      if (seen !== firstSeen) { firstSeen = seen; for (const listener of listeners) listener(seen) }
      return
    }
    let ink = 'light'
    let covered = 0
    for (let i = 0; i <= last; i++) {
      const lit = i === 0 ? 1 : eased(ramp(before(i), ...SKY_IN))
      const covering = eased(ramp(before(i + 1), ...SKY_IN))
      const came = i === 0 ? 1 : ramp(before(i), ...WORDS_IN)
      const went = ramp(before(i + 1), ...WORDS_OUT)
      const said = Math.min(came, 1 - went)
      if (lit >= 0.5) ink = plates[i]!.dataset.top ?? plates[i]!.dataset.ink ?? ink
      if (i === 1) covered = lit

      write(skies[i]!, '--lit', lit.toFixed(3), `lit${i}`)
      write(skies[i]!, 'away', lit === 0 || covering === 1 ? '1' : '0', `away${i}`)
      if (i < last) {
        write(words[i]!, '--said', said.toFixed(3), `said${i}`)
        write(words[i]!, '--shift', calm.matches ? '0' : `${((1 - came) * DRIFT - went * DRIFT).toFixed(1)}px`, `shift${i}`)
        write(words[i]!, 'here', said > 0.5 ? '1' : '0', `here${i}`)
      }
      if (i === storyAt) show(calm.matches || came < 1 ? 1 : momentAt(-before(i)))
    }
    if (root.dataset.ink !== ink) root.dataset.ink = ink
    // The last plate scrolls as a page does, so the top makes room for it.
    if (top) {
      const gone = ramp(before(last), 0.95, 0.75)
      write(top, '--top', (1 - gone).toFixed(3), 'top')
      write(top, 'gone', gone === 1 ? '1' : '0', 'topGone')
    }
    const seen = covered < 1
    if (seen !== firstSeen) {
      firstSeen = seen
      for (const listener of listeners) listener(seen)
    }
  }

  const ask = (): void => {
    if (asked) return
    asked = true
    requestAnimationFrame(paint)
  }

  measure()
  addEventListener('scroll', ask, { passive: true })
  addEventListener('resize', measure)
  addEventListener('load', measure)
  document.fonts?.ready.then(measure).catch(() => { /* measured again when the page has loaded */ })
  calm.addEventListener?.('change', measure)
  // Whoever moves through the page with the keyboard is taken to the plate the link is on.
  document.addEventListener('focusin', event => {
    if (!pinned) return
    const i = words.findIndex(el => el.contains(event.target as Node))
    if (i < 0 || i === last || words[i]!.classList.contains('here')) return
    scrollTo({ top: i === 0 ? 0 : tops[i]!, behavior: 'auto' })
  })

  // A link to a place on a plate that is held still has nowhere to scroll to by itself.
  document.addEventListener('click', event => {
    const link = (event.target as Element).closest?.<HTMLAnchorElement>('a[href^="#"]')
    const target = link && document.getElementById(link.hash.slice(1))
    const i = target ? words.findIndex(el => el.contains(target)) : -1
    if (!pinned || i < 1 || i === last) return
    event.preventDefault()
    // To where its words have arrived, which is a little before the plate begins.
    scrollTo({ top: tops[i]! - height * (WORDS_IN[1] - 0.06), behavior: calm.matches ? 'auto' : 'smooth' })
    target!.closest<HTMLElement>('h2, [tabindex]')?.focus?.({ preventScroll: true })
  })

  return { onFirstSky: listener => { listeners.push(listener) } }
}
