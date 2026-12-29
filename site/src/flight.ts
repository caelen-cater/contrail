// The flight of the page: where the camera is for how far the page has been moved. flight.json has the stations,
// this says which one the window is at, and what lies between two. Whatever draws the sky gets a State and nothing else.
import data from './flight.json'

export interface Deck { base: number; top: number; cover: number }
export interface Aircraft { bearing: number; elevation: number; range: number; flies: number; trail: number; there: number }
export interface State {
  /** Which part of the page, and how far towards the next. */
  at: number
  hour: number
  height: number
  pitch: number
  curve: number
  travel: number
  /** How far the camera is beside the track, in metres to the right. */
  side: number
  deck: Deck
  aircraft: Aircraft
}

interface Station extends Omit<State, 'side'> { id: string; side?: { wide: number; tall: number }; veil?: number }
const stations = data.stations as unknown as Station[]

const mix = (a: number, b: number, t: number): number => a + (b - a) * t

/** The state `at` a place between the stations. A tall window sees some things from a little to one side. */
export function stateAt(at: number, tall: boolean): State {
  const last = stations.length - 1
  let i = 0
  while (i < last - 1 && stations[i + 1]!.at <= at) i++
  const a = stations[i]!
  const b = stations[i + 1]!
  const t = Math.min(1, Math.max(0, (at - a.at) / (b.at - a.at)))
  const side = (s: Station): number => (tall ? s.side?.tall : s.side?.wide) ?? 0
  const both = <K extends 'deck' | 'aircraft'>(key: K): State[K] => {
    const out: Record<string, number> = {}
    const from = a[key] as unknown as Record<string, number>
    const to = b[key] as unknown as Record<string, number>
    for (const name of Object.keys(from)) if (typeof from[name] === 'number') out[name] = mix(from[name]!, to[name]!, t)
    return out as unknown as State[K]
  }
  const aircraft = both('aircraft')
  if (tall) {
    const seen = (s: Station, key: 'bearing' | 'elevation'): number => (s.aircraft as Aircraft & { tall?: Partial<Aircraft> }).tall?.[key] ?? s.aircraft[key]
    aircraft.bearing = mix(seen(a, 'bearing'), seen(b, 'bearing'), t)
    aircraft.elevation = mix(seen(a, 'elevation'), seen(b, 'elevation'), t)
  }
  // An aircraft that is not there at one end keeps the place it has at the other.
  for (const name of ['bearing', 'elevation', 'flies', 'trail', 'range'] as const) {
    if (!a.aircraft.there) aircraft[name] = b.aircraft[name]
    else if (!b.aircraft.there) aircraft[name] = a.aircraft[name]
  }
  return {
    at,
    hour: mix(a.hour, b.hour, t), height: mix(a.height, b.height, t), pitch: mix(a.pitch, b.pitch, t), curve: mix(a.curve, b.curve, t),
    travel: mix(a.travel, b.travel, t), side: mix(side(a), side(b), t),
    deck: both('deck'), aircraft,
  }
}

/** How much of a part's own stretch of the page the camera drifts through while it is read: a tenth of the way to its neighbours. */
const DRIFT = 0.05
const eased = (t: number): number => t * t * (3 - 2 * t)

export interface Leg { top: number; bottom: number }

/**
 * Where the flight is for a page moved by `y`. `legs` are the parts of the page in order, by where they begin and end
 * on the page, and `window` is the window's height. A part holds the camera from when its top is in the middle of the
 * window until its end is; between two parts the flight goes on to the next.
 */
export function placeAt(y: number, legs: Leg[], window: number): number {
  const arrive = legs.map((leg, i) => (i === 0 ? 0 : leg.top - 0.5 * window))
  const leave = legs.map((leg, i) => Math.max(arrive[i]! + 0.15 * window, i === 0 ? 0.12 * window : leg.bottom - 0.6 * window))
  for (let i = 0; i < legs.length; i++) {
    const first = i === 0
    const last = i === legs.length - 1
    if (y <= leave[i]! || last) {
      const t = Math.min(1, Math.max(0, (y - arrive[i]!) / (leave[i]! - arrive[i]!)))
      return i + (first ? t * DRIFT : last ? (t - 1) * DRIFT : (2 * t - 1) * DRIFT)
    }
    const next = Math.max(arrive[i + 1]!, leave[i]! + 1)
    if (y < next) return i + DRIFT + eased((y - leave[i]!) / (next - leave[i]!)) * (1 - 2 * DRIFT)
  }
  return legs.length - 1
}

const whole = stations.filter(s => Number.isInteger(s.at)) as (Station & { veil: number; calm: { wide: number[]; tall: number[] } })[]
const step = (lo: number, hi: number, v: number): number => eased(Math.min(1, Math.max(0, (v - lo) / (hi - lo))))

export interface Words {
  /** How much each part of the page is there, 0 to 1: its words stand only while the camera holds at its station. */
  there: number[]
  /** How strong the page's shade is behind them, and how far across the window it reaches. */
  veil: number
  reach: number
}

/** What the words do at a place of the flight. Between two stations there are none, and the sky has the window. */
export function wordsAt(at: number, tall: boolean): Words {
  const there = whole.map(s => 1 - step(DRIFT + 0.03, DRIFT + 0.2, Math.abs(at - s.at)))
  let veil = 0, reach = 0.5, most = 0
  whole.forEach((s, i) => {
    veil += there[i]! * s.veil
    if (there[i]! > most) { most = there[i]!; const calm = tall ? s.calm.tall : s.calm.wide; reach = calm[0]! + calm[2]! }
  })
  return { there, veil: Math.min(1, veil), reach }
}
