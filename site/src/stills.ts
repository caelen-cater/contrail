// A stage made of stills: one picture of the living sky for every station of the flight (flight.json), wide and
// tall, drawn by that sky at exactly the station's camera. A still grows a little while it is in the window, as if
// the camera went on into it. Two stills are never laid over each other: the one that is left goes out into the
// colour of the air between them, and the next one comes out of it. Only transforms and opacities change.
import { ramp, stations, type State } from './flight.ts'
import type { Stage } from './stage.ts'
import { displayIn } from './way.js'

/** How many stations ahead a picture is fetched. */
const AHEAD = 2
/** The share of the way between two stations at which the first has gone, and at which the second is there. */
export const OUT = [0.36, 0.5] as const, IN = [0.5, 0.64] as const

export interface Stills extends Stage {
  /** The living sky has taken over, or has given up again. The first screen stays the page's own drawing either way. */
  rest(on: boolean): void
}

export function makeStills(air: HTMLElement): Stills {
  const rim = air.querySelector<HTMLElement>('.air-rim')
  const dim = air.querySelector<HTMLElement>('.air-dim')
  const pictures = new Map<number, HTMLImageElement>()
  for (const img of air.querySelectorAll<HTMLImageElement>('.air-stills img')) {
    const index = stations.findIndex(station => station.id === img.dataset.station)
    if (index >= 0) pictures.set(index, img)
  }
  let width = innerWidth, height = innerHeight, resting = false
  const written = new Map<string, string>()
  const write = (el: HTMLElement, name: 'opacity' | 'transform' | 'transformOrigin' | 'visibility' | 'backgroundColor', value: string, key: string): void => {
    if (written.get(key + name) === value) return
    written.set(key + name, value)
    el.style[name] = value
  }

  function fetch(index: number, tall: boolean): void {
    const img = pictures.get(index)
    const src = tall ? img?.dataset.tall : img?.dataset.wide
    if (img && src && img.getAttribute('src') !== src) { img.decoding = 'async'; img.src = src }
  }

  /** How much larger a station's picture is drawn, for how far the camera has gone on into it. Its own size at the middle of its time. */
  const grown = (index: number, state: State): number => 1 + stations[index]!.travel * Math.max(0, state.through(index) - 0.5) * 2

  function paint(state: State): void {
    const form = state.tall ? 'tall' : 'wide'
    // The one behind is fetched too, for whoever goes back up the page from where a jump has put them.
    for (let i = Math.max(0, state.from - 1); i <= Math.min(stations.length - 1, Math.max(state.to, state.from) + AHEAD); i++) fetch(i, state.tall)
    const leaving = state.from === state.to ? 0 : state.mix
    // What is between two pictures: the white of the cloud where one of them is in it, the dark of the hour elsewhere.
    const between = stations[state.to]!.id === 'cloud' ? state.to : stations[state.from]!.id === 'cloud' ? state.from : state.mix < 0.5 ? state.from : state.to
    write(air, 'backgroundColor', stations[between]!.tone, 'air')
    for (const [index, img] of pictures) {
      const shown = resting ? 0 : index === state.from ? 1 - ramp(leaving, OUT[0], OUT[1]) : index === state.to ? ramp(leaving, IN[0], IN[1]) : 0
      write(img, 'opacity', shown.toFixed(3), `o${index}`)
      write(img, 'visibility', shown > 0 ? 'visible' : 'hidden', `v${index}`)
      if (shown <= 0) continue
      const [x, y] = stations[index]!.focus[form]
      write(img, 'transformOrigin', `${x * 100}% ${y * 100}%`, `p${index}`)
      write(img, 'transform', `scale(${grown(index, state).toFixed(4)})`, `t${index}`)
    }
    // The first station is the page's own drawing: the edge of the world comes up, grows flat and is gone.
    if (rim) {
      const gone = state.from === 0 ? ramp(leaving, 0, OUT[1]) : 1
      write(rim, 'opacity', (1 - gone).toFixed(3), 'rim')
      write(rim, 'visibility', gone < 1 ? 'visible' : 'hidden', 'rim')
      write(rim, 'transform', `translate3d(0, ${(-gone * 12).toFixed(2)}%, 0) scale(${(1 + gone * 0.7).toFixed(4)}, ${(1 + gone * 0.2).toFixed(4)})`, 'rim')
    }
    if (dim) {
      const a = stations[state.from]!.dim[form], b = stations[state.to]!.dim[form]
      write(dim, 'opacity', (a + (b - a) * state.mix).toFixed(3), 'dim')
    }
  }

  /** The display in the still of the room: the camera stands square before the wall, so it is a plain rectangle. */
  function display(state: State): [number, number, number, number] | null {
    const index = stations.length - 1, form = state.tall ? 'tall' : 'wide', img = pictures.get(index)
    if (!img) return null
    // A picture covers the window: it is cut at the sides or at top and foot, never squeezed. A wide one keeps its right
    // side in the window, where the display is (land.css says the same of the picture).
    const wide = state.tall ? 9 : 16, high = state.tall ? 16 : 9
    const scale = Math.max(width / wide, height / high), left = (width - wide * scale) * (state.tall ? 0.5 : 0.895), top = (height - high * scale) / 2
    const [x, y, w, h] = displayIn(wide / high, stations[index]!.fov[form])
    return [left + x * wide * scale, top + y * high * scale, w * wide * scale, h * high * scale]
  }

  return {
    paint, display,
    size(w, h) { width = w; height = h; written.clear() },
    rest(on) { resting = on; written.clear() },
  }
}
