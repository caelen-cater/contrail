import { expect, test } from 'bun:test'
import { indexOf, keysOf, stateAt, stations } from '../../src/flight.ts'

const holds = [
  { station: 'rim', from: 0, to: 100 },
  { station: 'fall', from: 500, to: 800 },
  { station: 'tops', from: 1200, to: 3000 },
  { station: 'sea', from: 4000, to: 4600 },
]

test('every station of the flight says what it shows, and all but the first have a camera in the world', () => {
  expect(stations.length).toBeGreaterThan(8)
  expect(new Set(stations.map(station => station.id)).size).toBe(stations.length)
  for (const station of stations) {
    expect(station.says.length).toBeGreaterThan(20)
    expect(station.tone).toMatch(/^#[0-9a-f]{6}$/)
    for (const form of ['wide', 'tall'] as const) {
      expect(station.dim[form]).toBeGreaterThanOrEqual(0)
      expect(station.dim[form]).toBeLessThan(0.8)
      if (station.draft !== 'page') expect(station[form]!.at.length).toBe(3)
    }
  }
})

test('the keys of the flight only ever go down the page, and what lies between two holds is passed on the way', () => {
  const keys = keysOf(holds)
  for (let i = 1; i < keys.length; i++) expect(keys[i]!.y).toBeGreaterThan(keys[i - 1]!.y)
  const passed = keys.filter(key => key.station === indexOf('among'))
  expect(passed.length).toBe(1)
  expect(passed[0]!.y).toBeGreaterThan(3000)
  expect(passed[0]!.y).toBeLessThan(4000)
})

test('a place of the scroll is one picture, or two with their share, and the same forwards and backwards', () => {
  const keys = keysOf(holds)
  expect(stateAt(keys, 50, false)).toMatchObject({ from: 0, to: 0, mix: 0 })
  const between = stateAt(keys, 300, false)
  expect(between.from).toBe(indexOf('rim'))
  expect(between.to).toBe(indexOf('fall'))
  expect(between.mix).toBeGreaterThan(0)
  expect(between.mix).toBeLessThan(1)
  expect(stateAt(keys, 2000, true)).toMatchObject({ from: indexOf('tops'), mix: 0, tall: true })
  expect(stateAt(keys, 99999, false)).toMatchObject({ from: indexOf('sea'), to: indexOf('sea'), mix: 0 })
  expect(stateAt(keys, -5, false).mix).toBe(0)
  const tops = indexOf('tops')
  expect(between.through(tops)).toBe(0)
  expect(stateAt(keys, 2100, false).through(tops)).toBeGreaterThan(0.3)
  expect(stateAt(keys, 5000, false).through(tops)).toBe(1)
})
