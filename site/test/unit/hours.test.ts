import { expect, test } from 'bun:test'
import { INKS, TONES, TOPS, clockText, isTone, solarHour, sunHeight, tone } from '../../src/hours.ts'

/** A moment at a place whose clock is `offset` hours ahead of UTC in winter. */
const at = (iso: string, zone: string, offset: number) => ({ time: Date.parse(iso), winterOffset: -offset * 60, zone })

test('the sun is high at noon and far down at midnight', () => {
  expect(sunHeight(at('2026-06-21T12:00:00Z', 'Europe/London', 0))).toBeGreaterThan(55)
  expect(sunHeight(at('2026-06-21T00:00:00Z', 'Europe/London', 0))).toBeLessThan(-10)
  expect(sunHeight(at('2026-12-21T12:00:00Z', 'Europe/London', 0))).toBeGreaterThan(10)
  expect(sunHeight(at('2026-12-21T12:00:00Z', 'Europe/London', 0))).toBeLessThan(25)
})

test('a day goes through all five skies, with the low sun on either side of the day', () => {
  const seen: string[] = []
  for (let minute = 0; minute < 24 * 60; minute += 5) {
    const sky = tone(at(new Date(Date.UTC(2026, 2, 20, 0, minute)).toISOString(), 'Europe/Berlin', 0))
    if (seen.at(-1) !== sky) seen.push(sky)
  }
  expect(seen).toEqual(['night', 'dawn', 'gold', 'day', 'gold', 'dusk', 'night'])
})

test('the sky goes by the clock of the place, not by UTC', () => {
  expect(tone(at('2026-03-20T03:00:00Z', 'Asia/Tokyo', 9))).toBe('day')
  expect(tone(at('2026-03-20T02:15:00Z', 'America/Los_Angeles', -8))).toBe('dusk')
  expect(tone(at('2026-03-20T12:00:00Z', 'America/Los_Angeles', -8))).toBe('night')
  expect(solarHour({ time: Date.parse('2026-03-20T23:30:00Z'), winterOffset: -120 })).toBeCloseTo(1.5)
})

test('a time zone nobody has heard of is taken for the middle latitudes', () => {
  expect(tone({ time: Date.parse('2026-06-21T12:00:00Z'), winterOffset: 0, zone: 'Nowhere/Much' })).toBe('day')
  expect(tone({ time: Date.parse('2026-06-21T12:00:00Z'), winterOffset: 0 })).toBe('day')
})

test('only the five skies can be asked for by name', () => {
  for (const name of TONES) expect(isTone(name)).toBe(true)
  for (const name of ['noon', '', null, 'DAY', 'day"><script>']) expect(isTone(name)).toBe(false)
})

test('every sky has its inks and the colour of its top', () => {
  for (const name of TONES) {
    expect(INKS[name].code).toMatch(/^(light|dark)$/)
    expect(TOPS[name]).toMatch(/^#[0-9a-f]{6}$/)
  }
  // By day and in the evening the foot of the sky is bright.
  expect(INKS.day.foot).toBe('dark')
  expect(INKS.night).toEqual({ code: 'light', foot: 'light' })
})

test('the clock is written without the half of the day', () => {
  expect(clockText(new Date(2026, 0, 1, 19, 6), 'en-GB')).toBe('19:06')
  expect(clockText(new Date(2026, 0, 1, 19, 6), 'en-US')).toBe('7:06')
  expect(clockText(new Date(2026, 0, 1, 7, 5), 'de-DE')).toBe('7:05')
})
