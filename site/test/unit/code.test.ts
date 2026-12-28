import { expect, test } from 'bun:test'
import { NO_CODE, isComplete, readCode, showCode, type TypedCode } from '../../../apps/web/src/code.ts'
import { NO_CODE_YET, REJECTED, TOO_SHORT, addressFor, longestFrom } from '../../src/code-logic.ts'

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
