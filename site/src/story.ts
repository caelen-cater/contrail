// What the display on the second plate shows, by how far the page has been moved through that plate.

/** The home screen with its card, the code arriving, the question, and what plays. */
export type Moment = 1 | 2 | 3 | 4
export const MOMENTS = 4
/** How much of a window's height each moment lasts. */
export const MOMENT_LENGTH = 0.6

/** `past` is how far the top of the plate is above the top of the window, in window heights. */
export function momentAt(past: number): Moment {
  if (!(past > 0)) return 1
  return Math.min(MOMENTS, 1 + Math.floor(past / MOMENT_LENGTH)) as Moment
}

/** How tall the plate has to be, in window heights, so that the last moment lasts as long as the others before the words go. */
export const plateHeight = (wordsLeaveAt: number): number => MOMENTS * MOMENT_LENGTH + wordsLeaveAt
