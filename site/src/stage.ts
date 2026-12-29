// The seam between the page and its sky. The page says where in the flight it is, and a stage paints that: today
// stills of the real world, dissolving into each other with a little movement in depth (stills.ts). The living sky
// goes behind the same two functions: it takes the cameras of the two stations in flight.json and mixes them.
import type { State } from './flight.ts'

export interface Stage {
  /** Draw this place of the flight. Called once in a frame while the page moves, in any order. */
  paint(state: State): void
  /** Where a part of a station's picture is in the window, in CSS pixels: left, top, width, height. */
  where(station: number, part: [number, number, number, number], state: State): [number, number, number, number]
  /** The window has changed. */
  size(width: number, height: number): void
}
