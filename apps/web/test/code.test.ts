import { describe, expect, it } from 'vitest'
import { isComplete, NO_CODE, readCode, showCode, type Reading, type TypedCode } from '../src/code.ts'

/** Types like a person: one key at a time at the end of the field, `<` for backspace. */
function type(keys: string, longest: number | null = 6): Reading & { sentAfter: string | null } {
  let reading: Reading = { code: NO_CODE, value: '', caret: 0, rejected: null }
  let sentAfter: string | null = null
  let typed = ''
  for (const key of keys) {
    typed += key
    const raw = key === '<' ? reading.value.slice(0, -1) : reading.value + key
    reading = readCode(raw, raw.length, reading.code)
    if (isComplete(reading.code, longest) === 'yes') sentAfter ??= typed
  }
  return { ...reading, sentAfter }
}

const paste = (text: string, before: TypedCode = NO_CODE) => readCode(text, text.length, before)

describe('what the field shows', () => {
  it('groups while typing', () => {
    const steps = [...'K74M9X'].map((_, at) => type('K74M9X'.slice(0, at + 1)).value)
    expect(steps).toEqual(['K', 'K7', 'K7 4', 'K7 4M', 'K7 4M9', 'K7 4M9X'])
  })

  it('moves the gap when the code turns out to be longer', () => {
    expect(type('K7Q4M9X').value).toBe('K7Q 4M9X')
    expect(type('K7QR4M9X').value).toBe('K7QR 4M9X')
  })

  it('takes any case, and spaces and dashes wherever they are', () => {
    for (const text of ['k7 4m9x', 'K7-4M9X', 'k-7-4-m-9-x', ' K7  4M9X ', 'K7\u20134M9X', 'k7.4m9x']) expect(paste(text).value).toBe('K7 4M9X')
  })

  it('reads letters and figures of full width as what they are', () => {
    expect(type('\uff2b\uff17\u3000\uff14\uff4d\uff19\uff38').value).toBe('K7 4M9X')
  })

  it('maps letters that look like others', () => {
    expect(type('bszu').code.chars).toBe('852V')
  })

  it('leaves out what is never in a code, and says what it was', () => {
    for (const [key, kind] of [['0', 'o'], ['o', 'o'], ['O', 'o'], ['1', 'i'], ['i', 'i'], ['l', 'i'], ['é', 'other'], ['%', 'other']] as const) {
      const { value, rejected } = type(`K7${key}`)
      expect([value, rejected]).toEqual(['K7', kind])
    }
    expect(type('K7o4').rejected).toBeNull()
  })

  it('removes the gap together with the character before it', () => {
    expect(type('K74<').value).toBe('K7')
    expect(type('K74<<').value).toBe('K')
  })
})

describe('where the caret is', () => {
  it('stays at the end while typing', () => {
    expect(type('K74').caret).toBe(4)
    expect(type('K74M9X').caret).toBe(7)
  })

  it('stays where a character in the middle was put in or taken out', () => {
    const before = type('K74M9').code
    expect(readCode('K7 4Q M9'.replace(' M', 'M'), 5, before)).toMatchObject({ value: 'K7 4QM9', caret: 5 })
    expect(readCode('K7 M9', 3, before)).toMatchObject({ value: 'K7 M9', caret: 2 })
  })

  it('gets past the gap with backspace', () => {
    expect(readCode('K74M', 2, type('K74M').code)).toMatchObject({ value: 'K7 4M', caret: 2 })
  })

  it('does not run ahead of a character that was refused', () => {
    expect(readCode('K7 4oM9', 5, type('K74M9').code)).toMatchObject({ value: 'K7 4M9', caret: 4 })
  })
})

describe('when a code is sent by itself', () => {
  it('sends the usual code at the sixth character, when the site has no longer ones', () => {
    expect(type('k74m9x', 6).sentAfter).toBe('k74m9x')
  })

  it('waits at six characters when longer codes exist', () => {
    expect(type('k7q4m9', 7).sentAfter).toBeNull()
    expect(type('k7q4m9x', 7).sentAfter).toBe('k7q4m9x')
    expect(type('k7qr4m9', 8).sentAfter).toBeNull()
    expect(type('k7qr4m9x', 8).sentAfter).toBe('k7qr4m9x')
  })

  it('leaves it to the button when the site does not say how long codes are', () => {
    const six = type('k74m9x', null)
    expect(six.sentAfter).toBeNull()
    expect(isComplete(six.code, null)).toBe('maybe')
    expect(type('k7qr4m9x', null).sentAfter).toBe('k7qr4m9x')
  })

  it('is certain once the person typed the gap and four characters after it', () => {
    for (const longest of [null, 8]) {
      expect(type('k7 4m9x', longest).sentAfter).toBe('k7 4m9x')
      expect(type('k7-4m9x', longest).sentAfter).toBe('k7-4m9x')
      expect(type('k7q 4m9x', longest).sentAfter).toBe('k7q 4m9x')
      expect(type('k7qr 4m9x', longest).sentAfter).toBe('k7qr 4m9x')
    }
  })

  it('does not take the gap it shows by itself for one that was typed', () => {
    expect(type('k74', null).code.gap).toBeNull()
    expect(type('k74<<7', null).code.gap).toBeNull()
  })

  it('does not take the gap it shows for a typed one after an edit in front of it', () => {
    expect(readCode('K94 M', 2, type('K4M', null).code)).toMatchObject({ value: 'K9 4M', caret: 3, code: { gap: null } })
  })

  it('does not mind a space at the end', () => {
    expect(type('k74m9x ', null)).toMatchObject({ value: 'K7 4M9X', code: { gap: null } })
    expect(type('k7 4m9x ', null)).toMatchObject({ value: 'K7 4M9X', code: { gap: 2 } })
  })

  it('forgets a typed gap when what was before it is removed', () => {
    expect(type('k7 <<', null).code.gap).toBeNull()
  })

  it('is certain about a pasted code of any usual length', () => {
    for (const text of ['K74M9X', 'k7q4m9x', 'K7QR 4M9X']) expect(isComplete(paste(text).code, null)).toBe('yes')
  })

  it('is never complete below six characters', () => {
    for (const keys of ['', 'k7', 'k7 4m9', 'k7 4 m9']) expect(isComplete(type(keys).code, 6)).toBe('no')
  })

  it('goes back to waiting after something else was added', () => {
    expect(isComplete(type('k7 4m9xq', null).code, null)).toBe('maybe')
  })
})

it('shows a code the way the display does', () => {
  expect(showCode({ chars: 'K7QR4M9X', gap: null, whole: true })).toBe('K7QR 4M9X')
})
