import { expect, test } from 'bun:test'
import { FIRST_MOMENT, MOMENTS, MOMENT_LENGTH, momentAt, plateHeight } from '../../src/story.ts'

test('the display starts on its home screen and ends on what plays', () => {
  expect(momentAt(-3)).toBe(1)
  expect(momentAt(0)).toBe(1)
  expect(momentAt(Number.NaN)).toBe(1)
  expect(momentAt(FIRST_MOMENT - 0.01)).toBe(1)
  expect(momentAt(FIRST_MOMENT)).toBe(2)
  expect(momentAt(FIRST_MOMENT + MOMENT_LENGTH * 1.5)).toBe(3)
  expect(momentAt(FIRST_MOMENT + MOMENT_LENGTH * 2)).toBe(4)
  expect(momentAt(99)).toBe(MOMENTS)
})

test('the moments never go backwards as the page is moved on', () => {
  let last = 1
  for (let past = -1; past < 5; past += 0.01) {
    const now = momentAt(past)
    expect(now).toBeGreaterThanOrEqual(last)
    expect(now - last).toBeLessThanOrEqual(1)
    last = now
  }
})

test('the plate is long enough for the last moment to be seen before its words go', () => {
  const wordsLeaveAt = 0.95
  const height = plateHeight(wordsLeaveAt)
  // The words start to go when the next plate is `wordsLeaveAt` windows away.
  expect(height - wordsLeaveAt - FIRST_MOMENT - (MOMENTS - 2) * MOMENT_LENGTH).toBeCloseTo(MOMENT_LENGTH)
})
