import { expect, test } from 'bun:test'
import { NO_CODE, isComplete, readCode, showCode, type TypedCode } from '../../../apps/web/src/code.ts'
import { NO_CODE_YET, REJECTED, TOO_SHORT, addressFor, linkIn, longestFrom } from '../../src/code-logic.ts'

/** Types `text` one character at a time, as a person does. */
function typed(text: string): TypedCode {
  let code = NO_CODE
  let value = ''
  for (const char of text) {
    const reading = readCode(value + char, value.length + 1, code)
    code = reading.code
    value = reading.value
  }
  return code
}

test('a finished code goes to the web sender, in the fragment', () => {
  expect(addressFor('K74M9X')).toBe('/send#code=K74M9X')
  const address = new URL(addressFor('K74M9X'), 'https://contrail.sh')
  expect(address.pathname).toBe('/send')
  expect(address.search).toBe('')
})

test('the service says how long its codes are', () => {
  expect(longestFrom({ protocol: [1], codeLength: 6 })).toBe(6)
  expect(longestFrom({ codeLength: 8 })).toBe(8)
  for (const answer of [null, undefined, {}, { codeLength: '6' }, { codeLength: 5 }, { codeLength: 6.5 }, { codeLength: 400 }, 'six']) expect(longestFrom(answer)).toBeNull()
})

test('six typed characters go by themselves once the service has said that no code is longer', () => {
  const code = typed('k74m9x')
  expect(code.chars).toBe('K74M9X')
  expect(showCode(code)).toBe('K7 4M9X')
  expect(isComplete(code, null)).toBe('maybe')
  expect(isComplete(code, longestFrom({ codeLength: 6 }))).toBe('yes')
  expect(isComplete(code, longestFrom({ codeLength: 7 }))).toBe('maybe')
  expect(isComplete(typed('k74m9'), 6)).toBe('no')
})

test('a pasted code is whole', () => {
  const reading = readCode('K7 4M9X', 7, NO_CODE)
  expect(reading.code.chars).toBe('K74M9X')
  expect(isComplete(reading.code, null)).toBe('yes')
})

test('every character that no code has is answered in words a person can use', () => {
  expect(readCode('K0', 2, typed('k')).rejected).toBe('o')
  expect(readCode('K1', 2, typed('k')).rejected).toBe('i')
  expect(readCode('K!', 2, typed('k')).rejected).toBe('other')
  for (const said of [...Object.values(REJECTED), TOO_SHORT, NO_CODE_YET]) {
    expect(said).toMatch(/\.$/)
    expect(said).not.toMatch(/relay|pairing|peer|session|invalid|error/i)
  }
})

const ID = 'abcdefghij234567abcd'
const KEY = 'k=ABCDEFGHIJKLMNOPQRSTUV'

test('the link of a display opens that display, with its secret still in the fragment', () => {
  expect(linkIn(`https://contrail.sh/c/${ID}?a=192.168.1.5:27272#${KEY}`, 'contrail.sh')).toEqual({ kind: 'display', address: `/c/${ID}?a=192.168.1.5:27272#${KEY}` })
  expect(linkIn(`Look: https://contrail.sh/c/${ID}#${KEY} `, 'contrail.sh')).toEqual({ kind: 'display', address: `/c/${ID}#${KEY}` })
  expect(linkIn(`contrail://c/${ID}?r=contrail.sh#${KEY}`, 'contrail.sh')).toEqual({ kind: 'display', address: `/c/${ID}?r=contrail.sh#${KEY}` })
})

test('a link to a display of another service is left to that service', () => {
  expect(linkIn(`https://relay.example.org/c/${ID}#${KEY}`, 'contrail.sh')).toEqual({ kind: 'display', address: `https://relay.example.org/c/${ID}#${KEY}` })
})

test('a link to the page that sends gives up its code', () => {
  expect(linkIn('https://contrail.sh/send#code=K74M9X', 'contrail.sh')).toEqual({ kind: 'code', code: 'K74M9X' })
  expect(linkIn('/send#code=K7%204M9X', 'contrail.sh')).toEqual({ kind: 'code', code: 'K7 4M9X' })
})

test('what is no link of ours is read as a code, as before', () => {
  for (const text of ['K7 4M9X', 'https://example.org/film.mp4', 'https://contrail.sh/apps', 'contrail.sh/send', '']) expect(linkIn(text, 'contrail.sh')).toBeNull()
})

test('letters and figures of full width are the same characters', () => {
  const reading = readCode('\uff4b\uff17\uff14\uff4d\uff19\uff58'.normalize('NFKC'), 6, NO_CODE)
  expect(reading.code.chars).toBe('K74M9X')
  expect(reading.rejected).toBeNull()
})
