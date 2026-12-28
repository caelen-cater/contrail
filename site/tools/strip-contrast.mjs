// The contrast of the logo and the links at the top of each page for reading against the strip of sky behind them,
// over the whole box of each and not only under its letters. WCAG asks 4.5 of text of this size.
//
//   node tools/strip-contrast.mjs http://127.0.0.1:4400
import { createRequire } from 'node:module'

const { chromium } = createRequire(process.env.PLAYWRIGHT ?? '/opt/')('playwright')
const base = process.argv[2]
const lum = (r, g, b) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b) }
const browser = await chromium.launch()
// A page of its own reads the pictures, because the site's policy lets its pages fetch nothing but the site.
const bench = await browser.newPage()
let worst = Infinity
for (const colorScheme of ['light', 'dark']) for (const [width, height] of [[360, 640], [390, 844], [768, 1024], [1024, 768], [1440, 900], [1920, 1080]]) {
  const page = await browser.newPage({ viewport: { width, height }, colorScheme })
  for (const slug of ['apps', 'self-host', 'developers', 'privacy', 'status']) {
    await page.goto(`${base}/${slug}`)
    await page.waitForLoadState('networkidle')
    const ink = await page.evaluate(() => getComputedStyle(document.querySelector('.top')).color.match(/\d+/g).map(Number))
    const boxes = await page.evaluate(() => [...document.querySelectorAll('.top .logo, .top nav a')].map(el => { const box = el.getBoundingClientRect(); return [box.x, box.y, box.width, box.height] }))
    await page.evaluate(() => { document.querySelector('.top').hidden = true })
    let least = Infinity
    for (const [x, y, w, h] of boxes) {
      const data = await bench.evaluate(async ([shot]) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${shot}`)).blob())
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height), context = canvas.getContext('2d')
        context.drawImage(bitmap, 0, 0)
        return [...context.getImageData(0, 0, bitmap.width, bitmap.height).data]
      }, [(await page.screenshot({ clip: { x, y, width: w, height: h } })).toString('base64')])
      const ratios = []
      for (let p = 0; p < data.length; p += 4) {
        const a = lum(...ink), b = lum(data[p], data[p + 1], data[p + 2])
        ratios.push((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05))
      }
      // The lowest fiftieth is left out: a star behind a letter does not make it hard to read, a trail across it does.
      ratios.sort((x, y) => x - y)
      least = Math.min(least, ratios[Math.floor(ratios.length * 0.02)])
    }
    worst = Math.min(worst, least)
    if (least < 4.5) console.log(`${colorScheme} ${width} /${slug}: ${least.toFixed(2)}`)
  }
  await page.close()
}
await browser.close()
console.log(`the least contrast anywhere: ${worst.toFixed(2)}`)
if (worst < 4.5) process.exit(1)
