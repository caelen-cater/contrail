/**
 * Reading a typed code as it is typed (PROTOCOL.md, section 8.3).
 *
 * A code is a public half of 2 characters or more and a secret half of exactly 4,
 * so `K74M9X` may be whole or may be the start of `K74M9XQ`. A wrong guess costs the
 * display one of the few it allows, so the field sends a code by itself only when
 * nothing could follow, and otherwise leaves it to the button.
 */

const ALPHABET = '23456789ACDEFGHJKMNPQRTVWXY'
const LOOKALIKES: Readonly<Record<string, string>> = { B: '8', S: '5', Z: '2', U: 'V' }
const GAP = /[\s\p{Zs}\p{Pd}._]/u

const SECRET = 4
const SHORTEST = 6
/** The longest code of a relay with up to a quarter of a million displays, for relays that do not say. */
const USUAL_LONGEST = 8
const FIELD_LIMIT = 16

/** Characters that are never in a code, by what they are mistaken for. */
export type Rejected = 'o' | 'i' | 'other'

export interface TypedCode {
  /** The code so far, in its own alphabet and without gaps. */
  readonly chars: string
  /** After how many characters the person put a gap. `null` when they did not. */
  readonly gap: number | null
  /** The whole code came in one go, from the clipboard or a suggestion. */
  readonly whole: boolean
}

export interface Reading {
  readonly code: TypedCode
  /** What the field shows. */
  readonly value: string
  readonly caret: number
  readonly rejected: Rejected | null
}

export const NO_CODE: TypedCode = { chars: '', gap: null, whole: false }

/** Works out what is in the field after an edit, given what was in it before. */
export function readCode(raw: string, rawCaret: number, before: TypedCode): Reading {
  let chars = ''
  let charsBeforeCaret = 0
  let rejected: Rejected | null = null
  const gaps: number[] = []

  let offset = 0
  for (const char of raw) {
    if (offset < rawCaret) charsBeforeCaret = chars.length
    offset += char.length
    // Letters and figures of full width, as a Japanese keyboard gives them, are the same characters.
    const upper = char.normalize('NFKC').toUpperCase()
    const letter = LOOKALIKES[upper] ?? upper
    if (GAP.test(char)) {
      if (gaps.at(-1) !== chars.length) gaps.push(chars.length)
    } else if (upper === '0' || upper === 'O') rejected = 'o'
    else if (upper === '1' || upper === 'I' || upper === 'L') rejected = 'i'
    else if (!ALPHABET.includes(letter)) rejected = 'other'
    else if (chars.length < FIELD_LIMIT) chars += letter
    if (offset <= rawCaret) charsBeforeCaret = chars.length
  }

  const grown = chars.length - before.chars.length
  const code: TypedCode = {
    chars,
    gap: typedGap(gaps, grown === 0 && GAP.test(raw[rawCaret - 1] ?? '') ? charsBeforeCaret : null, before),
    whole: grown >= SHORTEST - 1 && chars.length >= SHORTEST,
  }
  const value = showCode(code)
  const split = value.indexOf(' ')
  // At the gap, typing goes on after it and backspace goes on before it.
  const erasing = raw.length < showCode(before).length
  const pastGap = split !== -1 && (charsBeforeCaret > split || (charsBeforeCaret === split && !erasing))
  return { code, value, caret: charsBeforeCaret + (pastGap ? 1 : 0), rejected }
}

/**
 * The field shows a gap by itself, which must not be taken for one that a person typed.
 * An edit that adds a gap was one. Otherwise the gap that was there has moved along.
 */
function typedGap(gaps: number[], justTyped: number | null, before: TypedCode): number | null {
  const shown = showCode(before).includes(' ') ? 1 : 0
  let gap: number | null | undefined
  if (gaps.length > shown) gap = before.gap ?? justTyped ?? gaps.find(at => at >= 2)
  else if (before.gap !== null) gap = gaps[0]
  return gap != null && gap >= 2 && gap <= USUAL_LONGEST - SECRET ? gap : null
}

/** Where to show the gap: where the person put it, or where it would be if the code ended here. */
function splitOf({ chars, gap }: TypedCode): number | null {
  if (gap !== null && chars.length - gap <= SECRET) return gap
  if (chars.length <= 2) return null
  return Math.max(2, chars.length - SECRET)
}

export function showCode(code: TypedCode): string {
  const split = splitOf(code)
  return split === null ? code.chars : `${code.chars.slice(0, split)} ${code.chars.slice(split)}`
}

/**
 * `yes` when nothing can follow, so the code may be sent without asking. `maybe` when
 * it is a possible code but could be the start of a longer one.
 *
 * `longest` is the length of the longest code the relay gives out, if it says.
 */
export function isComplete(code: TypedCode, longest: number | null): 'no' | 'maybe' | 'yes' {
  const { length } = code.chars
  if (length < SHORTEST) return 'no'
  // The display shows the gap. Whoever typed it and then four more characters is at the end.
  if (code.gap !== null && length - code.gap === SECRET) return 'yes'
  if (code.whole && length <= USUAL_LONGEST) return 'yes'
  return length === (longest ?? USUAL_LONGEST) ? 'yes' : 'maybe'
}

/** Read out one character at a time. */
export const spellCode = (chars: string): string => [...chars].join(' ')
