// The pieces on the ground that move with the page: the display that is sent to, what can be sent, the way it
// takes, and the sky of a display that waits. Places are measured when the window changes, never while it moves.
import { clockParts } from './hours.ts'

export interface Ground { paint(scrollY: number): void; measure(): void; holds(): { station: string; from: number; to: number }[]; covered(scrollY: number): boolean }

import { ramp } from './flight.ts'

const clamp = (value: number, low = 0, high = 1): number => Math.min(high, Math.max(low, value))

/** How far the story is moved, in window heights, when each of its moments begins. Typing takes the first stretch. */
const TYPING = [0.06, 0.36] as const
const ASKS = 0.52
const PLAYS = 0.74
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
  const route = document.querySelector<HTMLElement>('.route')
  const waits = document.querySelector<HTMLElement>('.waits')
  const skies = document.querySelector<HTMLElement>('.skies')
  const tall = skies?.querySelector<HTMLElement>('.display.tall') ?? null
  const hours = [...document.querySelectorAll<HTMLElement>('.hours')]
  const legs = [...document.querySelectorAll<HTMLElement>('.leg')]
  const name = document.querySelector<HTMLElement>('.leg.name')
  const lines = [...(name?.querySelectorAll<HTMLElement>('h2 span') ?? [])]
  const last = document.querySelector<HTMLElement>('.last')
  const room = last?.querySelector<HTMLElement>('.end') ?? null
  const approach = last?.querySelector<HTMLElement>('.approach') ?? null
  const solid = document.querySelector<HTMLElement>('.ground')

  const heads = [...document.querySelectorAll<SVGElement>('.way-head')].map(el => ({ el: el as unknown as HTMLElement, curve: (el.dataset.curve ?? '').split(' ').map(Number) }))
  /** The place on a curve of the second degree that lies at `x`, where x only grows along it. */
  const solve = (a: number, b: number, c: number, x: number): number => {
    const p = a - 2 * b + c, q = 2 * (b - a), r = a - x
    return Math.abs(p) < 1e-6 ? -r / q : (-q + Math.sqrt(Math.max(0, q * q - 4 * p * r))) / (2 * p)
  }
  const parts = [...(way?.querySelectorAll<HTMLElement>('[data-from]') ?? [])].map(el => ({ el, from: Number(el.dataset.from), to: Number(el.dataset.to) }))
  let height = 1, heroEnd = 0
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

  // The pictures on the displays further down are fetched when their part of the page is a window and a half away.
  const fetch = (part: Element): void => { for (const img of part.querySelectorAll<HTMLImageElement>('img[data-src]')) { img.src = img.dataset.src!; delete img.dataset.src } }
  if ('IntersectionObserver' in window) {
    const near = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) { fetch(entry.target); near.unobserve(entry.target) }
    }, { rootMargin: '150% 0px' })
    for (const el of [story, send, skies]) if (el) near.observe(el)
  } else for (const el of [story, send, skies]) if (el) fetch(el)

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

  /** How far a leg that is held still has been moved through: 0 as it is caught, 1 as it is let go. Elsewhere, how far its figure has crossed the window. */
  const moved = (leg: HTMLElement | null, figure: HTMLElement, y: number, from: number, to: number): number => {
    if (leg?.classList.contains('held')) { const [top, tall] = tops.get(leg) ?? [0, 1]; return ramp((y - top) / Math.max(1, tall - height), 0.04, 0.92) }
    return ramp(through(figure, y), from, to)
  }

  function measure(): void {
    height = innerHeight || 1
    const flown = root.classList.contains('flown')
    // The story is held still and told by the page where there is room for it, and to those who have not asked for less motion.
    const pin = story?.querySelector<HTMLElement>('.story-pin')
    root.classList.remove('told')
    told = false
    if (story && pin && flown && !calm.matches) {
      root.classList.add('told')
      told = pin.scrollHeight <= pin.clientHeight + 1
      root.classList.toggle('told', told)
    }
    if (story) {
      if (told) { step = 0; typed = -1 } else { delete story.dataset.step; if (hand) hand.dataset.typed = '7' }
    }
    // A leg whose content fits the window is held still for a while.
    for (const leg of legs) {
      if (leg === story || leg === name || leg === last) continue
      leg.classList.remove('held')
      const inner = leg.querySelector<HTMLElement>('.leg-in')
      if (flown && inner && leg.offsetHeight <= height + 1) leg.classList.add('held')
    }
    const said = document.querySelector<HTMLElement>('.hero .say')
    heroEnd = said ? said.getBoundingClientRect().bottom + scrollY : 0
    tops.clear()
    for (const el of [...legs, show, way, skies, room, approach, solid]) if (el) tops.set(el, place(el))
    written.clear()
  }

  /** Where in the scroll each leg's picture is held: from when its words come until they go. */
  function holds(): { station: string; from: number; to: number }[] {
    const list = [{ station: 'rim', from: 0, to: height * 0.16 }]
    for (const leg of legs) {
      const [top, tall] = tops.get(leg) ?? [0, 0]
      const station = leg.dataset.station ?? ''
      if (leg === name) list.push({ station, from: height * 0.6, to: height * 1.0 })
      else if (leg === last) {
        // The house is held while its sentence stands, then the camera goes to the window and through it.
        const [from, long] = tops.get(approach!) ?? [top, height], [to, stay] = tops.get(room!) ?? [top + long, height]
        list.push({ station: 'house', from: from - height * 0.3, to: from + Math.max(0, long - height) * 0.4 })
        list.push({ station, from: to - height * 0.04, to: to + stay })
      } else if (leg.classList.contains('held') || (leg === story && told)) { const from = top - height * 0.1; list.push({ station, from, to: Math.max(from + 1, top + tall - height) }) }
      // A leg that is read while it moves keeps its picture from when its words come in until they have gone out.
      else list.push({ station, from: top - height * (leg === story ? 0.3 : 0.62), to: top + tall - height * 0.6 })
    }
    // The camera is never thrown from one station to the next: it has a third of a window for the way at least.
    for (let i = 1; i < list.length; i++) {
      const hold = list[i]!
      hold.from = Math.max(hold.from, list[i - 1]!.to + height * 0.3)
      hold.to = Math.max(hold.to, hold.from + 1)
    }
    return list
  }

  /** The words of a leg come when its picture is nearly there, and are gone before the next one comes. Quickly: nobody should stop at a paragraph that is half there. */
  function say(y: number): void {
    for (const leg of legs) {
      if (leg === name) continue
      const [top, tall] = tops.get(leg) ?? [0, 0]
      const upper = (top - y) / height, lower = (top + tall - y) / height
      const held = leg.classList.contains('held') || (leg === story && told)
      let said = held ? ramp(upper, 0.12, 0.04) * (1 - ramp(lower, 1, 0.92)) : (leg === story ? ramp(upper, 0.3, 0.22) : ramp(upper, 0.6, 0.52)) * (1 - ramp(lower, 0.5, 0.42))
      if (leg === last) {
        const [from, long] = tops.get(approach!) ?? [top, height], [to] = tops.get(room!) ?? [top, 0]
        said = ramp((to - y) / height, 0.1, 0.02)
        const stay = Math.max(0, long - height) * 0.4
        if (approach) write(approach, '--said', (ramp((from - y) / height, 0.3, 0.22) * (1 - ramp(y - from, stay, stay + height * 0.08))).toFixed(3), 'approach')
      }
      write(leg, '--said', said.toFixed(3), `said${top}`)
      const off = said <= 0
      if (leg.classList.contains('off') !== off) leg.classList.toggle('off', off)
    }
    // The two sentences about the name, one after the other, and gone together before the story comes.
    if (name) {
      const at = y / height, gone = 1 - ramp(at, 1.2, 1.28)
      // In a low window the words of the first screen are still on their way out when the sentences would come.
      const late = Math.min(0.3, Math.max(0, heroEnd / height - 0.5))
      for (const [i, line] of lines.entries()) {
        const from = (i === 0 ? 0.54 : 0.66) + late
        write(line, '--said', (ramp(at, from, from + 0.08) * gone).toFixed(3), `line${i}`)
        write(line, '--shift', `${((1 - ramp(at, from, from + 0.12)) * 14).toFixed(1)}px`, `shift${i}`)
      }
    }
  }

  /** Whether the window is wholly on the solid ground, where nothing of the sky is seen. */
  function covered(y: number): boolean {
    if (!solid || !root.classList.contains('flown')) return false
    const [top, tall] = tops.get(solid) ?? [0, 0], edge = height * 0.2
    return y >= top + edge && y + height <= top + tall - edge
  }

  /** The typed code crosses to the display as a trail, and its light is the light in the code on the card. */
  function arrive(): void {
    const trail = document.querySelector<HTMLElement>('.arrive')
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
    if (root.classList.contains('flown')) say(y)
    tell(y)
    if (show) {
      const at = through(show, y)
      if (at <= 0 || at >= 1) chosen = false
      else {
        if (!chosen && !calm.matches) choose(KINDS[Math.min(5, Math.floor(moved(send, show, y, 0.3, 0.74) * 6))]!)
        if (says && !calm.matches) write(says, '--lift', `${((0.5 - at) * 56).toFixed(1)}px`, 'says')
      }
    }
    if (way && !calm.matches) {
      const at = moved(route, way, y, 0.2, 0.64)
      const arc = ramp(at, 0.24, 0.84)
      write(way, '--hello', ramp(at, 0, 0.2).toFixed(3), 'hello')
      for (const [i, part] of parts.entries()) write(part.el, '--cut', (arc >= 1 ? 1 : part.from + (part.to - part.from) * arc + 0.004).toFixed(4), `cut${i}`)
      write(way, '--lit', arc > 0 && arc < 1 ? '1' : '0', 'lit')
      write(way, '--played', ramp(at, 0.84, 0.96).toFixed(3), 'played')
      write(way, '--sealed', ramp(at, 0.8, 0.96).toFixed(3), 'sealed')
      // The light at the head of the trail, on the same curve: each drawing says where its curve begins, bends and ends.
      for (const [i, head] of heads.entries()) {
        const [x0 = 0, y0 = 0, cx = 0, cy = 0, x1 = 1, y1 = 0] = head.curve
        const x = x0 + (x1 - x0) * arc, t = solve(x0, cx, x1, x)
        const py = (1 - t) * (1 - t) * y0 + 2 * (1 - t) * t * cy + t * t * y1
        write(head.el, '--hx', `${x.toFixed(1)}px`, `hx${i}`)
        write(head.el, '--hy', `${py.toFixed(1)}px`, `hy${i}`)
      }
    }
    if (skies) {
      const at = through(skies, y)
      if (at > 0 && at < 1 && !calm.matches) {
        setHour(Math.min(4, Math.floor(moved(waits, skies, y, 0.28, 0.74) * 5)))
        for (const [i, el] of hours.entries()) write(el, '--drift', `${((0.5 - at) * 9).toFixed(2)}%`, `drift${i}`)
        if (tall) write(tall, '--lift', `${((0.5 - at) * 70).toFixed(1)}px`, 'tall')
      }
    }
  }

  setHour(0)
  return { paint, measure, holds, covered }
}
