// The flight the page takes, from the edge of space to a lit room: which picture of flight.json the window shows at
// each place of the scroll. Nothing here touches the page, so the same numbers can drive stills or a living sky.
import flight from './flight.json'

export interface Camera {
  /** Metres east and south of the town, and above the ground there (or above the sea, over the clouds). */
  at: [number, number, number]
  /** Bearing from north through east, and height above the horizon, in degrees. */
  look: [number, number]
  /** The angle from the top of the window to its foot, in degrees. */
  fov: number
}
export interface Station {
  id: string
  /** Which sky draws it: sky/drafts/three above the clouds, sky/drafts/world below. The first is the page's own. */
  draft: 'page' | 'three' | 'world'
  wide?: Camera
  tall?: Camera
  /** Where the sun stands: bearing and height in degrees. */
  sun?: [number, number]
  exposure?: number
  /** The colour that stands in until the picture has come. */
  tone: string
  /** The place in the picture the camera is going to, as shares of its width and height. */
  focus: { wide: [number, number]; tall: [number, number] }
  /** How much darker the whole picture is while words stand on it. */
  dim: { wide: number; tall: number }
  /** How far the camera moves on into the picture while it is shown. */
  travel: number
  /** Where the display on the wall is in the picture, as shares of it: left, top, width, height. */
  screen?: { wide: [number, number, number, number]; tall: [number, number, number, number] }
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
    if (first < 0) return 0
    const start = keys[Math.max(0, first - 1)]!.y, end = keys[Math.min(keys.length - 1, final + 1)]!.y
    return end > start ? ramp(y, start, end) : 0
  }
  return { from: a.station, to: b.station, mix, through, tall }
}
