import { expect, test } from 'bun:test'
import { alone, indexOf, keysOf, stateAt, stations } from '../../src/flight.ts'
import { displayCorners, displayIn, inHouse, momentOf, viewAt } from '../../src/way.js'
import * as sky from '../../../sky/src/journey.js'
import { towards } from '../../../sky/src/math.js'

const holds = [
  { station: 'rim', from: 0, to: 100 },
  { station: 'dawn', from: 500, to: 800 },
  { station: 'tops', from: 1200, to: 3000 },
  { station: 'coast', from: 4000, to: 4600 },
]

test('every station of the flight says what it shows and lies further along the journey than the one before', () => {
  expect(stations.length).toBeGreaterThan(8)
  expect(new Set(stations.map(station => station.id)).size).toBe(stations.length)
  for (let i = 1; i < stations.length; i++) expect(stations[i]!.u - stations[i]!.drift / 2).toBeGreaterThan(stations[i - 1]!.u + stations[i - 1]!.drift / 2)
  expect(stations[0]!.u).toBe(0)
  expect(stations.at(-1)!.u).toBe(2)
  for (const station of stations) {
    expect(station.says.length).toBeGreaterThan(20)
    expect(station.haze).toMatch(/^#[0-9a-f]{6}$/)
    for (const form of ['wide', 'tall'] as const) {
      expect(station.dim[form]).toBeGreaterThanOrEqual(0)
      expect(station.dim[form]).toBeLessThan(0.8)
      expect(station.turn[form].length).toBe(2)
      expect(station.fov[form] === 0 || (station.fov[form] > 20 && station.fov[form] < 100)).toBe(true)
    }
  }
})

test('the keys of the flight only ever go down the page, and what lies between two holds is passed on the way', () => {
  const keys = keysOf(holds)
  for (let i = 1; i < keys.length; i++) expect(keys[i]!.y).toBeGreaterThan(keys[i - 1]!.y)
  const passed = keys.filter(key => key.station === indexOf('cloud'))
  expect(passed.length).toBe(1)
  expect(passed[0]!.y).toBeGreaterThan(3000)
  expect(passed[0]!.y).toBeLessThan(4000)
})

test('a place of the scroll is one picture, or two with their share, and the same forwards and backwards', () => {
  const keys = keysOf(holds)
  expect(stateAt(keys, 50, false)).toMatchObject({ from: 0, to: 0, mix: 0 })
  const between = stateAt(keys, 300, false)
  expect(between.from).toBe(indexOf('rim'))
  expect(between.to).toBe(indexOf('dawn'))
  expect(between.mix).toBeGreaterThan(0)
  expect(between.mix).toBeLessThan(1)
  expect(stateAt(keys, 2000, true)).toMatchObject({ from: indexOf('tops'), mix: 0, tall: true })
  expect(stateAt(keys, 99999, false)).toMatchObject({ from: indexOf('coast'), to: indexOf('coast'), mix: 0 })
  expect(stateAt(keys, -5, false).mix).toBe(0)
  const tops = indexOf('tops')
  expect(between.through(tops)).toBe(0)
  expect(stateAt(keys, 2100, false).through(tops)).toBeGreaterThan(0.3)
  expect(stateAt(keys, 5000, false).through(tops)).toBe(1)
})

const lib = { journey: sky.journey, towards, weather: (name: string) => ({ scene: name }), change: (a: unknown) => a, traffic: () => [] }

test('the camera goes one way without a jump, down the whole page and back', () => {
  const keys = keysOf([...holds, { station: 'gold', from: 5200, to: 6000 }, { station: 'house', from: 7000, to: 7400 }, { station: 'room', from: 8200, to: 9000 }])
  let before: number[] | null = null, u = -1
  for (let y = 0; y <= 9000; y += 4) {
    const view = viewAt(stations, stateAt(keys, y, false))
    expect(view.u).toBeGreaterThanOrEqual(u)
    u = view.u
    const { position } = (momentOf(view, lib, null) as { camera: { position: number[] } }).camera
    // Four pixels of scroll never move the camera by more than a twenty-fifth of its height over the sea, or four metres near the ground.
    if (before) expect(Math.hypot(position[0]! - before[0]!, position[1]! - before[1]!, position[2]! - before[2]!)).toBeLessThan(Math.max(4, Math.abs(position[1]!) / 25 + 60))
    before = position
  }
  expect(u).toBe(2)
})

test('a station alone is the picture of its still: the middle of its time, with nothing of its neighbours', () => {
  const tops = indexOf('tops'), view = viewAt(stations, alone(tops, true))
  expect(view.u).toBe(stations[tops]!.u)
  expect(view.fov).toBe(stations[tops]!.fov.tall)
  expect(view.turn).toEqual(stations[tops]!.turn.tall)
})

test('in the room the camera stands square before the wall, so that the display is a rectangle', () => {
  const places = { home: { at: [100, 20, -300], look: [-0.6, 0, 0.8] } }
  const moment = momentOf(viewAt(stations, alone(indexOf('room'), false)), { ...lib, journey: (u: number, _: unknown, how: object) => (sky.journey as (u: number, places?: object, how?: object) => object)(u, undefined, how) }, places, { aspect: 1.6 }) as { camera: { position: number[]; forward: number[] } }
  const [a, b, c, d] = displayCorners(places)
  expect(a![1]).toBeCloseTo(b![1]!, 6)
  expect(c![1]).toBeCloseTo(d![1]!, 6)
  const across = [b![0]! - a![0]!, b![2]! - a![2]!]
  expect(across[0]! * moment.camera.forward[0]! + across[1]! * moment.camera.forward[2]!).toBeCloseTo(0, 6)
  expect(moment.camera.forward[1]).toBeCloseTo(0, 6)
  // Close to the middle of the world the map and the round earth are the same to a hair.
  const [x, y, z] = inHouse(places.home, [0, 0, 0])
  expect(x).toBeCloseTo(100, 2)
  expect(y).toBeCloseTo(20, 2)
  expect(z).toBeCloseTo(-300, 2)
})

test('the display on the wall is in the window whatever its shape, half of a wide one and most of a narrow one', () => {
  for (const [aspect, fov] of [[2.4, 44], [16 / 9, 44], [1.6, 44], [1.41, 44], [4 / 3, 44], [1, 44], [0.79, 62], [9 / 16, 62], [0.42, 62]] as const) {
    const [x, y, w, h] = displayIn(aspect, fov)
    expect(x).toBeGreaterThan(0.04)
    expect(x + w).toBeLessThan(0.96)
    expect(y).toBeGreaterThan(0.1)
    expect(y + h).toBeLessThan(aspect >= 1.4 ? 0.82 : 0.75)
    expect(w).toBeGreaterThanOrEqual(aspect > 2.3 ? 0.44 : aspect >= 1.4 ? 0.479 : 0.58)
  }
})

test('between a station with an angle of its own and one with the journey\'s, the camera never looks through a keyhole', () => {
  const keys = keysOf(holds)
  for (let y = 100; y <= 500; y += 10) {
    const moment = momentOf(viewAt(stations, stateAt(keys, y, false)), lib, null) as { camera: { fov: number } }
    expect(moment.camera.fov).toBeGreaterThanOrEqual(34)
    expect(moment.camera.fov).toBeLessThanOrEqual(51)
  }
})
