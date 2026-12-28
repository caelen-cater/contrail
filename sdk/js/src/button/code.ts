/** Reading a code as it is typed. What a code means is the engine's business: here it only has to look like one. */

const ALPHABET = '23456789ACDEFGHJKMNPQRTVWXY'
/** Codes have only one of each two that people mix up. */
const LOOKALIKES: Readonly<Record<string, string>> = { B: '8', S: '5', Z: '2', U: 'V' }
const SECRET = 4
const SHORTEST = 6
const LONGEST = 16

export interface Typed {
  readonly chars: string
  /** As the display writes it: `K7 4M9X`. */
  readonly shown: string
  readonly caret: number
  /** A character that no code has. */
  readonly stray: string | null
}

export function readCode(raw: string, rawCaret: number): Typed {
  let chars = ''
  let before = 0
  let stray: string | null = null
  ;[...raw].forEach((char, at) => {
    const letter = LOOKALIKES[char.toUpperCase()] ?? char.toUpperCase()
    if (ALPHABET.includes(letter) && chars.length < LONGEST) chars += letter
    else if (/[\p{L}\p{N}]/u.test(char)) stray = char.toUpperCase()
    if (at < rawCaret) before = chars.length
  })
  const gap = chars.length > 2 ? Math.max(2, chars.length - SECRET) : null
  const shown = gap === null ? chars : `${chars.slice(0, gap)} ${chars.slice(gap)}`
  return { chars, shown, caret: before + (gap !== null && before > gap ? 1 : 0), stray }
}

/** `yes` when nothing can follow. A wrong guess costs the display one of the few it allows, so anything else waits for the button. */
export const isWhole = ({ chars }: Typed, longest: number | null, pasted: boolean): 'no' | 'maybe' | 'yes' =>
  chars.length < SHORTEST ? 'no' : chars.length === longest || pasted ? 'yes' : 'maybe'

/** Whether some text holds a link from the QR code of a display. The engine checks the rest of it. */
export const findLink = (text: string): string | null => /https?:\/\/\S*?\/c\/[a-z2-7]{20}\b[^\s<>"]*#[^\s<>"]*/i.exec(text)?.[0] ?? null
