// The seam between the page and its sky. The page says where in the flight it is, and a stage paints that: the
// living sky where a computer can draw it (engine.ts), and stills of that same sky at the stations of the flight
// everywhere else, and until the living one is there (stills.ts).
import type { State } from './flight.ts'

export interface Stage {
  /** Draw this place of the flight. Called once in a frame while the page moves, in any order. */
  paint(state: State): void
  /** Where the display on the wall of the room is in the window, in CSS pixels: left, top, width, height. Null while it cannot be said. */
  display(state: State): [number, number, number, number] | null
  /** The window has changed. */
  size(width: number, height: number): void
}
