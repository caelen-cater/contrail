// Draws icons/ from design/icons: the icon of the app, and the one for while something is on a display.
import { mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const out = fileURLToPath(new URL('../icons/', import.meta.url))
const design = new URL('../../../design/', import.meta.url)
const { colour, mark } = JSON.parse(readFileSync(new URL('tokens.json', design), 'utf8'))
const plain = readFileSync(new URL('icons/contrail-icon.svg', design), 'utf8')
const swap = (svg, from, to) => svg.replaceAll(from, to)
const on = [mark['1-on-ink'], mark['2-on-ink'], mark['3-on-ink']].reduce((svg, streak) => swap(svg, streak, colour['text-on-signal']), swap(plain, mark.ground, mark['2-on-ink']))

mkdirSync(out, { recursive: true })
const browser = await chromium.launch()
const page = await browser.newPage()
// The shops want air around the large one.
for (const [name, svg, size, air] of [...[16, 32, 48].map(size => ['icon', plain, size, 0]), ['icon', plain, 128, 16], ['on', on, 16, 0], ['on', on, 32, 0]]) {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(`<style>body { margin: ${air}px } svg { display: block; width: ${size - 2 * air}px; height: ${size - 2 * air}px }</style>${svg}`)
  await page.screenshot({ path: `${out}${name}-${size}.png`, omitBackground: true })
}
await browser.close()
