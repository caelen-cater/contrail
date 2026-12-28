// What the display on the second plate shows, by how far the page has been moved through that plate.

/** The home screen with its card, the code arriving, the question, and what plays. */
export type Moment = 1 | 2 | 3 | 4
export const MOMENTS = 4
/** How far the plate is moved before the first moment ends, in heights of the window. Its words have stood a while by then. */
export const FIRST_MOMENT = 0.3
/** How much of a window's height each later moment lasts. */
export const MOMENT_LENGTH = 0.5

/** `past` is how far the top of the plate is above the top of the window, in window heights. */
export function momentAt(past: number): Moment {
  if (!(past >= FIRST_MOMENT)) return 1
  return Math.min(MOMENTS, 2 + Math.floor((past - FIRST_MOMENT) / MOMENT_LENGTH)) as Moment
}

/** How tall the plate has to be, in window heights, so that the last moment lasts as long as the others before the words go. */
export const plateHeight = (wordsLeaveAt: number): number => FIRST_MOMENT + (MOMENTS - 1) * MOMENT_LENGTH + wordsLeaveAt
