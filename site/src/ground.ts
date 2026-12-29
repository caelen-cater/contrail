// The pieces on the ground that move with the page: the display that is sent to, what can be sent, the way it
// takes, and the sky of a display that waits. Places are measured when the window changes, never while it moves.
import { clockParts } from './hours.ts'

export interface Ground { paint(scrollY: number): void; measure(): void }

const clamp = (value: number, low = 0, high = 1): number => Math.min(high, Math.max(low, value))
const ramp = (at: number, from: number, to: number): number => clamp((at - from) / (to - from))

/** How far the story is moved, in window heights, when each of its moments begins. Typing takes the first stretch. */
const TYPING = [0.3, 0.95] as const
const ASKS = 1.3
const PLAYS = 1.8
/** Where the light in the code on the display's card is, as shares of its screen. */
const CARD_LIGHT = [0.888, 0.892] as const
const KINDS = ['screen', 'tab', 'file', 'link', 'photo', 'camera'] as const
const HOURS: readonly [string, number, number][] = [['dawn', 6, 10], ['day', 12, 30], ['gold', 18, 24], ['dusk', 19, 12], ['night', 23, 0]]

export function startGround(calm: MediaQueryList): Ground {
  const root = document.documentElement
  const story = document.querySelector<HTMLElement>('.story')
  const hand = story?.querySelector<HTMLElement>('.hand') ?? null
  const send = document.querySelector<HTMLElement>('.send')
  const show = send?.querySelector<HTMLElement>('.send-show') ?? null
  const says = send?.querySelector<HTMLElement>('.says') ?? null
  const kinds = [...document.querySelectorAll<HTMLButtonElement>('.kinds button')]
  const way = document.querySelector<HTMLElement>('.way')
  const skies = document.querySelector<HTMLElement>('.skies')
  const tall = skies?.querySelector<HTMLElement>('.display.tall') ?? null
  const hours = [...document.querySelectorAll<HTMLElement>('.hours')]

  let height = 1
  let told = false
  let step = 0, typed = -1
  let chosen = false
  const tops = new Map<HTMLElement, [number, number]>()
  const written = new Map<string, string>()
  const write = (el: HTMLElement, name: string, value: string, key: string): void => {
    if (written.get(key) === value) return
    written.set(key, value)
    el.style.setProperty(name, value)
  }

  // Pictures are fetched when their part of the page is two windows away.
  if ('IntersectionObserver' in window) {
    const near = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) { entry.target.classList.add('lit'); near.unobserve(entry.target) }
    }, { rootMargin: '200% 0px' })
    for (const el of [story, send, skies]) if (el) near.observe(el)
  } else for (const el of [story, send, skies]) el?.classList.add('lit')

  function place(el: HTMLElement): [number, number] {
    let top = 0
    for (let at: HTMLElement | null = el; at; at = at.offsetParent as HTMLElement | null) top += at.offsetTop
    return [top, el.offsetHeight]
  }
  /** 0 when the top of `el` is at the foot of the window, 1 when its foot is at the top. */
  const through = (el: HTMLElement, y: number): number => {
    const [top, tall] = tops.get(el) ?? [0, 1]
    return (y + height - top) / (height + tall)
  }

  function measure(): void {
    height = innerHeight || 1
    // The story is held still and told by the page where there is room for it, and to those who have not asked for less motion.
    const room = story?.querySelector<HTMLElement>('.story-pin')
    root.classList.remove('told')
    told = false
    if (story && room && !calm.matches) {
      root.classList.add('told')
      told = room.scrollHeight <= room.clientHeight + 1
      root.classList.toggle('told', told)
    }
    if (story) {
      if (told) { step = 0; typed = -1 } else { delete story.dataset.step; if (hand) hand.dataset.typed = '7' }
    }
    tops.clear()
    for (const el of [story, show, way, skies]) if (el) tops.set(el, place(el))
    written.clear()
  }

  /** The typed code crosses to the display as a trail, and its light is the light in the code on the card. */
  function arrive(): void {
    const trail = story?.querySelector<HTMLElement>('.arrive')
    const from = hand?.querySelector<HTMLElement>('.hand-typed')?.getBoundingClientRect()
    const last = hand?.querySelector<HTMLElement>('.hand-typed span:last-of-type')?.getBoundingClientRect()
    const screen = story?.querySelector<HTMLElement>('.screen')?.getBoundingClientRect()
    if (!trail || !from?.width || !last || !screen?.width) return
    const x = last.right + 12, y = from.top + from.height * 0.5
    const dx = screen.left + screen.width * CARD_LIGHT[0] - x, dy = screen.top + screen.height * CARD_LIGHT[1] - y
    trail.style.transform = `translate(${x}px, ${y}px) rotate(${Math.atan2(dy, dx)}rad)`
    trail.style.setProperty('--reach', `${Math.hypot(dx, dy)}px`)
    trail.classList.remove('go')
    void trail.offsetWidth
    trail.classList.add('go')
  }

  function tell(y: number): void {
    if (!story || !hand || !told) return
    const past = (y - (tops.get(story)?.[0] ?? 0)) / height
    const letters = Math.round(ramp(past, TYPING[0], TYPING[1]) * 6)
    const next = past >= PLAYS ? 4 : past >= ASKS ? 3 : letters === 6 ? 2 : 1
    // The dash stands between the second and the third character, and counts as one more.
    const shown = letters > 2 ? letters + 1 : letters
    if (shown !== typed) { typed = shown; hand.dataset.typed = String(shown) }
    if (next !== step) {
      const arriving = step === 1 && next === 2
      step = next
      story.dataset.step = String(next)
      if (arriving) arrive()
    }
    write(hand, '--lift', `${(-clamp(past, -0.5, 2.4) * 14).toFixed(1)}px`, 'hand')
  }

  function choose(kind: string): void {
    if (!show || show.dataset.kind === kind) return
    show.dataset.kind = kind
    for (const button of kinds) button.setAttribute('aria-pressed', String(button.dataset.kind === kind))
  }
  for (const button of kinds) button.addEventListener('click', () => { chosen = true; choose(button.dataset.kind ?? 'screen') })

  function setHour(index: number): void {
    if (!skies) return
    const [name, hour, minute] = HOURS[index]!
    if (skies.dataset.hour === name) return
    skies.dataset.hour = name
    const parts = clockParts(new Date(2026, 0, 1, hour, minute))
    for (const el of skies.querySelectorAll<HTMLElement>('.face-time')) el.textContent = parts.digits
    for (const el of skies.querySelectorAll<HTMLElement>('.face-half')) { el.textContent = parts.half; el.hidden = !parts.half }
  }

  function paint(y: number): void {
    tell(y)
    if (show) {
      const at = through(show, y)
      if (at <= 0 || at >= 1) chosen = false
      else {
        if (!chosen && !calm.matches) choose(KINDS[Math.min(5, Math.floor(ramp(at, 0.3, 0.74) * 6))]!)
        if (says && !calm.matches) write(says, '--lift', `${((0.5 - at) * 56).toFixed(1)}px`, 'says')
      }
    }
    if (way && !calm.matches) {
      const at = through(way, y)
      write(way, '--hello', ramp(at, 0.2, 0.32).toFixed(3), 'hello')
      write(way, '--arc', ramp(at, 0.32, 0.56).toFixed(3), 'arc')
      write(way, '--sealed', ramp(at, 0.52, 0.6).toFixed(3), 'sealed')
    }
    if (skies) {
      const at = through(skies, y)
      if (at > 0 && at < 1 && !calm.matches) {
        setHour(Math.min(4, Math.floor(ramp(at, 0.28, 0.74) * 5)))
        for (const [i, el] of hours.entries()) write(el, '--drift', `${((0.5 - at) * 9).toFixed(2)}%`, `drift${i}`)
        if (tall) write(tall, '--lift', `${((0.5 - at) * 70).toFixed(1)}px`, 'tall')
      }
    }
  }

  setHour(0)
  return { paint, measure }
}
