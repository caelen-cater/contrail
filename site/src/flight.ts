// The flight the page takes, from the edge of space to a lit room: which stations of flight.json the window is
// between at each place of the scroll. Nothing here touches the page, so the same numbers drive the stills and the
// living sky.
import flight from './flight.json'

export interface Station {
  id: string
  /** The page draws this one itself, so it has no still. */
  own?: boolean
  /** How far along the sky's journey it lies: 0 at the edge of space, 1 before the house, 2 in its room. */
  u: number
  /** How much of that way the camera goes on while the station is in the window. */
  drift: number
  /** Degrees to the right and upwards by which the camera is turned from the journey's own direction. */
  turn: { wide: [number, number]; tall: [number, number] }
  /** The angle from the top of the window to its foot, in degrees. 0 is the journey's own. */
  fov: { wide: number; tall: number }
  /** How bright the camera is told to be. Left out, it finds its own light. */
  exposure?: number
  /** The colour of the air there. It stands in until the picture has come, and between two stills the page passes through it. */
  haze: string
  /** The place in the still that the camera is going to, as shares of its width and height. */
  focus: { wide: [number, number]; tall: [number, number] }
  /** How much darker the whole picture is while words stand on it. */
  dim: { wide: number; tall: number }
  /** How far a still grows while it is shown. */
  travel: number
  /** The hour, the height and the place, for the small line beside the kicker. */
  where: string
  says: string
}
/** A place of the scroll, in pixels, at which a station is fully there. Two keys of one station are a hold. */
export interface Key { y: number; station: number }
export interface State {
  from: number
  to: number
  /** 0 at `from`, 1 at `to`. */
  mix: number
  /** For every station, how far through its time in the window it is: 0 as it comes, 1 as it has gone. */
  through(station: number): number
  tall: boolean
}

export const stations = flight.stations as unknown as Station[]
export const indexOf = (id: string): number => stations.findIndex(station => station.id === id)

const clamp = (value: number, low = 0, high = 1): number => Math.min(high, Math.max(low, value))
export const ramp = (at: number, from: number, to: number): number => clamp((at - from) / (to - from))
const ease = (x: number): number => x * x * (3 - 2 * x)

/** The stations between two that have words, in the order they are flown through. */
export function keysOf(holds: { station: string; from: number; to: number }[]): Key[] {
  const keys: Key[] = []
  let last = -1
  for (const hold of holds) {
    const index = indexOf(hold.station)
    if (index < 0) continue
    const from = Math.max(hold.from, keys.length ? keys[keys.length - 1]!.y + 1 : hold.from)
    // What lies between two holds is passed on the way, evenly.
    if (last >= 0 && index - last > 1) {
      const start = keys[keys.length - 1]!.y
      for (let i = last + 1; i < index; i++) keys.push({ y: start + (from - start) * (i - last) / (index - last), station: i })
    }
    keys.push({ y: from, station: index })
    if (hold.to > from) keys.push({ y: hold.to, station: index })
    last = index
  }
  return keys
}

export function stateAt(keys: Key[], y: number, tall: boolean): State {
  let i = 0
  while (i < keys.length - 2 && y >= keys[i + 1]!.y) i++
  const a = keys[i]!, b = keys[i + 1] ?? a
  const mix = a.station === b.station ? 0 : ease(ramp(y, a.y, b.y))
  const through = (station: number): number => {
    let first = -1, final = -1
    for (const [n, key] of keys.entries()) if (key.station === station) { if (first < 0) first = n; final = n }
    if (first < 0) return 0.5
    const start = keys[Math.max(0, first - 1)]!.y, end = keys[Math.min(keys.length - 1, final + 1)]!.y
    return end > start ? ramp(y, start, end) : 0.5
  }
  return { from: a.station, to: b.station, mix, through, tall }
}

/** A station alone, as its still shows it. */
export const alone = (station: number, tall: boolean): State => ({ from: station, to: station, mix: 0, through: () => 0.5, tall })
