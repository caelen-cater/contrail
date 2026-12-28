// The parts of the code box that need no page: what it says, and where a finished code goes.
import type { Rejected } from '../../apps/web/src/code.ts'

export const REJECTED: Readonly<Record<Rejected, string>> = {
  o: 'No code has an O or a 0 in it. It may be a Q or a D.',
  i: 'No code has a 1, an I or an L in it. It may be a 7, a T or a J.',
  other: 'Codes only have letters and numbers in them.',
}
export const TOO_SHORT = 'That code is too short. Look at the display again.'
export const NO_CODE_YET = 'Type the code the display shows.'

/** The web sender, with the code in the fragment, which no server is sent. */
export const addressFor = (chars: string): string => `/send#code=${encodeURIComponent(chars)}`

/** The length of the longest code this service gives out, from what `/.well-known/contrail` answered. Null when it did not say. */
export function longestFrom(answer: unknown): number | null {
  const length = (answer as { codeLength?: unknown } | null)?.codeLength
  return typeof length === 'number' && Number.isInteger(length) && length >= 6 && length <= 16 ? length : null
}
