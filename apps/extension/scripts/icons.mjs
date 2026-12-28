// Draws icons/ from design/icons: the icon of the app, and the one for while something is on a display.
import { mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const out = fileURLToPath(new URL('../icons/', import.meta.url))
const design = new URL('../../../design/', import.meta.url)
const { colour, mark } = JSON.parse(readFileSync(new URL('tokens.json', design), 'utf8'))
const plain = readFileSync(new URL('icons/contrail-icon.svg', design), 'utf8')
// The streaks first: the ground takes the colour that one of them had.
const on = [1, 2, 3].reduce((svg, at) => svg.replaceAll(mark[`${at}-on-ink`], colour['text-on-signal']), plain).replaceAll(mark.ground, mark['2-on-ink'])

/** In a toolbar the streaks need more of the little room there is. */
const larger = svg => {
  const [from, to] = ['translate(38 38) scale(.62)', 'translate(9 9) scale(.91)']
  if (!svg.includes(from)) throw new Error('design/icons/contrail-icon.svg is drawn in another way now')
  return svg.replace(from, to)
}

mkdirSync(out, { recursive: true })
const browser = await chromium.launch()
const page = await browser.newPage()
// The shops want air around the large one.
for (const [name, svg, size, air] of [['icon', larger(plain), 16, 0], ['icon', larger(plain), 32, 0], ['icon', plain, 48, 0], ['icon', plain, 128, 16], ['on', larger(on), 16, 0], ['on', larger(on), 32, 0]]) {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(`<style>body { margin: ${air}px } svg { display: block; width: ${size - 2 * air}px; height: ${size - 2 * air}px }</style>${svg}`)
  await page.screenshot({ path: `${out}${name}-${size}.png`, omitBackground: true })
}
await browser.close()
