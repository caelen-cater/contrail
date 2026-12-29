import { expect, test } from 'bun:test'
import { stars } from '../../src/stars.ts'

test('the stars are the same at every build, differ in brightness, and keep clear of the words', () => {
  for (const tall of [false, true]) {
    const made = stars(tall)
    expect(stars(tall)).toBe(made)
    const each = [...made.matchAll(/([\d.]+)vw ([\d.]+)vh [^,]*?\/ ([\d.]+)\)/g)].map(match => match.slice(1).map(Number))
    expect(each.length).toBeGreaterThan(tall ? 20 : 90)
    expect(new Set(each.map(star => star[2])).size).toBeGreaterThan(15)
    // The two columns of the first screen, and the phone's one.
    for (const [x, y] of each) expect(tall ? y! > 12 && y! < 76 : x! > 4 && x! < 96 && y! > 24 && y! < 70).toBe(false)
  }
})
