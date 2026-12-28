import { describe, expect, test } from 'vitest'
import { between, placeFor, toPixels } from '../src/area.ts'
import { combination } from '../src/keys.ts'
import { positionOf } from '../src/state.ts'
import { mockBridge } from '../src/mock.ts'
import type { View } from '../src/bridge.ts'

describe('a rectangle', () => {
  test('is the same whichever corner it was drawn from', () => {
    const area = { x: 10, y: 20, width: 100, height: 50 }
    expect(between({ x: 10, y: 20 }, { x: 110, y: 70 })).toEqual(area)
    expect(between({ x: 110, y: 20 }, { x: 10, y: 70 })).toEqual(area)
  })

  test('is measured in the pixels of the screen, not of the window', () => {
    const area = { x: 100, y: 50, width: 400, height: 300 }
    expect(toPixels(area, { width: 960, height: 540 }, { width: 1920, height: 1080 })).toEqual({ x: 200, y: 100, width: 800, height: 600 })
    // Never past the edge, whatever the rounding does.
    const all = toPixels({ x: 0.4, y: 0, width: 1279.6, height: 720 }, { width: 1280, height: 720 }, { width: 1921, height: 1081 })
    expect(all.x + all.width).toBeLessThanOrEqual(1921)
  })

  test('has its buttons where there is room', () => {
    const [size, screen] = [{ width: 300, height: 60 }, { width: 1280, height: 720 }]
    expect(placeFor({ x: 400, y: 100, width: 500, height: 300 }, size, screen)).toEqual({ x: 600, y: 412 })
    const low = placeFor({ x: 0, y: 100, width: 100, height: 620 }, size, screen)
    expect(low.x).toBe(12)
    expect(low.y + size.height).toBeLessThan(720)
  })
})

describe('keys', () => {
  const press = (code: string, held: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>> = {}, key = '') =>
    combination({ code, key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...held })

  test('are written as people write them', () => {
    expect(press('KeyS', { ctrlKey: true, altKey: true })).toBe('Ctrl+Alt+S')
    expect(press('Digit5', { metaKey: true, shiftKey: true }, '%')).toBe('Shift+Super+5')
    expect(press('F9')).toBe('F9')
  })

  test('are not taken from every other program', () => {
    expect(press('KeyS')).toBeNull()
    expect(press('KeyS', { shiftKey: true })).toBeNull()
    expect(press('ControlLeft', { ctrlKey: true }, 'Control')).toBeNull()
  })
})

test('a film goes on between two words from the display, and a picture does not', () => {
  let view: View | undefined
  mockBridge(new URLSearchParams({ show: 'remote' })).onView(seen => (view = seen))
  const { playing } = view!
  expect(positionOf(view!, playing!.at + 2000)).toBe(playing!.position + 2000)
  expect(positionOf({ ...view!, playing: { ...playing!, state: 'paused' } }, playing!.at + 2000)).toBe(playing!.position)
  expect(positionOf({ ...view!, playing: { ...playing!, mime: 'image/png' } }, playing!.at + 2000)).toBe(playing!.position)
  expect(positionOf(view!, playing!.at + 9e9)).toBe(playing!.duration)
})
