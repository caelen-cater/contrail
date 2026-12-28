import { expect, test } from 'bun:test'
import { knownIn } from '../../src/known.ts'

const KITCHEN = 'mfrggzdfmztwq2lknnwg'
const HALL = 'orsxg5bamfrggzdfmztw'

test('the displays a browser knows are read from what the page that sends keeps, each once', () => {
  const visit = JSON.stringify([{ id: KITCHEN, name: 'Kitchen TV' }])
  const lasting = JSON.stringify([{ id: KITCHEN, name: 'Kitchen TV', key: 'x' }, { id: HALL, name: '' }])
  expect(knownIn(visit, lasting)).toEqual([{ id: KITCHEN, name: 'Kitchen TV' }, { id: HALL, name: 'A display without a name' }])
})

test('nothing kept, or something that is no list of displays, shows none', () => {
  expect(knownIn(null, null)).toEqual([])
  expect(knownIn('{', '"text"', '[1, null, {"id":"../../send"}, {"id":"SHOUTED2345678901234"}]')).toEqual([])
})

test('a name cannot turn the text around it or run on without end', () => {
  const [found] = knownIn(JSON.stringify([{ id: KITCHEN, name: `\u202eVT nehctiK\u0007${'x'.repeat(200)}` }]))
  expect(found!.name.startsWith('VT nehctiK')).toBe(true)
  expect(found!.name.length).toBe(80)
})
