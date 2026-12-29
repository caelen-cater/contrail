// A stage made of stills: one picture of the real world for every station of the flight (flight.json), wide and
// tall. The picture of where the camera is going lies over the one it leaves and comes in as the page moves, and
// each moves on a little into its depth all the while. Only transforms and opacities change.
import { stations, type State } from './flight.ts'
import type { Stage } from './stage.ts'

/** How many stations ahead a picture is fetched. */
const AHEAD = 2

export function makeStills(air: HTMLElement): Stage {
  const rim = air.querySelector<HTMLElement>('.air-rim')
  const dim = air.querySelector<HTMLElement>('.air-dim')
  const pictures = new Map<number, HTMLImageElement>()
  for (const img of air.querySelectorAll<HTMLImageElement>('.air-stills img')) {
    const index = stations.findIndex(station => station.id === img.dataset.station)
    if (index < 0) continue
    img.style.backgroundColor = stations[index]!.tone
    pictures.set(index, img)
  }
  let width = innerWidth, height = innerHeight
  const written = new Map<string, string>()
  const write = (el: HTMLElement, name: 'opacity' | 'transform' | 'transformOrigin' | 'visibility', value: string, key: string): void => {
    if (written.get(key + name) === value) return
    written.set(key + name, value)
    el.style[name] = value
  }

  function fetch(index: number, tall: boolean): void {
    const img = pictures.get(index)
    const src = tall ? img?.dataset.tall : img?.dataset.wide
    if (img && src && img.getAttribute('src') !== src) { img.decoding = 'async'; img.src = src }
  }

  /** How much larger a station's picture is drawn, for how far the camera has moved on into it. */
  const grown = (index: number, state: State): number => 1 + stations[index]!.travel * state.through(index)

  function paint(state: State): void {
    const form = state.tall ? 'tall' : 'wide'
    for (let i = state.from; i <= Math.min(stations.length - 1, Math.max(state.to, state.from) + AHEAD); i++) fetch(i, state.tall)
    for (const [index, img] of pictures) {
      const shown = index === state.from ? 1 : index === state.to ? state.mix : 0
      write(img, 'opacity', shown.toFixed(3), `o${index}`)
      write(img, 'visibility', shown > 0 ? 'visible' : 'hidden', `v${index}`)
      if (shown <= 0) continue
      const [x, y] = stations[index]!.focus[form]
      write(img, 'transformOrigin', `${x * 100}% ${y * 100}%`, `p${index}`)
      write(img, 'transform', `scale(${grown(index, state).toFixed(4)})`, `t${index}`)
    }
    // The first station is the page's own drawing: the edge of the world comes up, grows flat and is gone.
    if (rim) {
      const leaving = state.from === 0 ? (state.to === 0 ? 0 : state.mix) : 1
      write(rim, 'opacity', (1 - leaving).toFixed(3), 'rim')
      write(rim, 'visibility', leaving < 1 ? 'visible' : 'hidden', 'rim')
      write(rim, 'transform', `translate3d(0, ${(-leaving * 16).toFixed(2)}%, 0) scale(${(1 + leaving * 0.9).toFixed(4)}, ${(1 + leaving * 0.25).toFixed(4)})`, 'rim')
    }
    if (dim) {
      const a = stations[state.from]!.dim[form], b = stations[state.to]!.dim[form]
      write(dim, 'opacity', (a + (b - a) * state.mix).toFixed(3), 'dim')
    }
  }

  function where(index: number, part: [number, number, number, number], state: State): [number, number, number, number] {
    const img = pictures.get(index)
    // A picture covers the window: it is cut at the sides or at top and foot, never squeezed.
    const wide = img?.naturalWidth || (state.tall ? 9 : 16), high = img?.naturalHeight || (state.tall ? 16 : 9)
    const scale = Math.max(width / wide, height / high), left = (width - wide * scale) / 2, top = (height - high * scale) / 2
    const [fx, fy] = stations[index]!.focus[state.tall ? 'tall' : 'wide']
    const k = grown(index, state), ox = fx * width, oy = fy * height
    const x = left + part[0] * wide * scale, y = top + part[1] * high * scale
    return [ox + (x - ox) * k, oy + (y - oy) * k, part[2] * wide * scale * k, part[3] * high * scale * k]
  }

  return { paint, where, size(w, h) { width = w; height = h; written.clear() } }
}
