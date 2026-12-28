// Takes the still skies of the page from the real scene of the display's home screen.
//
//   python3 -m http.server 8000 -b 127.0.0.1 -d apps/receiver-linux/ui
//   node site/tools/skies.mjs http://127.0.0.1:8000 [name ...]
//   python3 site/tools/skies.py
//
// It needs Playwright (PLAYWRIGHT=/path/that/has/node_modules). The same query gives the same picture, so run it
// again only when the scene has changed. `skies.py` then makes the files the page loads.
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'

const { chromium } = createRequire(process.env.PLAYWRIGHT ?? '/opt/')('playwright')
const [base, ...only] = process.argv.slice(2)
const out = new URL('../skies/raw/', import.meta.url).pathname
mkdirSync(out, { recursive: true })

// One day, as the page tells it. `hour` is an hour of the scene's model day, with the sun up from 6.1 to 18.9.
export const SKIES = {
  dawn: 'hour=5.8&weather=few&t=90',
  fog: 'hour=7.3&weather=fog&t=90',
  day: 'hour=12.5&weather=clear&t=200',
  // The same noon, looking higher: no horizon, so that words can stand anywhere on it. Only its upper part is kept.
  noon: 'hour=12.5&weather=clear&t=120',
  gold: 'hour=18.4&weather=few&t=90',
  dusk: 'hour=19.2&weather=partly&t=90',
  night: 'hour=23&weather=clear&t=90',
}
// An upright window shows another piece of the same sky, and some of them had a trail where the words stand.
const TALL = {
  dawn: 'hour=5.8&weather=clear&t=260',
  noon: 'hour=12.5&weather=clear&t=120',
  gold: 'hour=18.4&weather=clear&t=260',
  dusk: 'hour=19.15&weather=clear&t=260',
}
const SHAPES = { wide: [1920, 1080], tall: [780, 1688] }

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
for (const [shape, [width, height]] of Object.entries(SHAPES)) {
  const page = await browser.newPage({ viewport: { width, height } })
  // The first sky of a browser is photographed before it is painted: the shaders are still being made. So one for nothing.
  await page.goto(`${base}/preview.html?screen=sky&face=none&tools=0&hour=12&t=1`)
  await page.waitForTimeout(8000)
  for (const [name, wide] of Object.entries(SKIES)) {
    const query = shape === 'tall' ? TALL[name] ?? wide : wide
    if (only.length && !only.includes(name)) continue
    await page.setViewportSize({ width, height: name === 'noon' ? Math.round(height * (shape === 'wide' ? 1.36 : 1.3)) : height })
    await page.goto(`${base}/preview.html?screen=sky&face=none&tools=0&${query}`)
    await page.waitForFunction(() => document.querySelector('.sky-scene-box')?.dataset.painted, null, { timeout: 300_000 })
    await page.waitForTimeout(4000)
    await page.screenshot({ path: `${out}${name}-${shape}.png`, clip: { x: 0, y: 0, width, height } })
    console.log(name, shape)
  }
  await page.close()
}
await browser.close()
