// Measures what can be read: for every piece of text on every plate, the contrast between its ink and the sky
// that is really behind its letters, halo included. WCAG asks 4.5 of text and 3 of large text (24 px, or 18.66 px bold).
//
//   node tools/contrast.mjs http://127.0.0.1:4400 [phone|desk|wide ...]
import { createRequire } from 'node:module'

const { chromium } = createRequire(process.env.PLAYWRIGHT ?? '/opt/')('playwright')
const [base, ...asked] = process.argv.slice(2)
const SIZES = { phone: [390, 844], small: [360, 640], tablet: [768, 1024], laptop: [1024, 768], desk: [1440, 900], wide: [1920, 1080] }

const browser = await chromium.launch()
// A second page reads the pictures: where a pixel is fully ink there is a letter, and the other picture shows what is behind it.
const bench = await browser.newPage()
const compare = (withInk, without, ink) => bench.evaluate(async ([a, b, ink]) => {
  const read = async data => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height), context = canvas.getContext('2d')
    context.drawImage(bitmap, 0, 0)
    return context.getImageData(0, 0, bitmap.width, bitmap.height).data
  }
  const lum = (r, g, b) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b) }
  const one = await read(a), two = await read(b), inkLum = lum(...ink), ratios = []
  for (let p = 0; p < one.length; p += 4) {
    if (Math.abs(one[p] - ink[0]) + Math.abs(one[p + 1] - ink[1]) + Math.abs(one[p + 2] - ink[2]) >= 24) continue
    const behind = lum(two[p], two[p + 1], two[p + 2])
    ratios.push((Math.max(inkLum, behind) + 0.05) / (Math.min(inkLum, behind) + 0.05))
  }
  ratios.sort((x, y) => x - y)
  return ratios.length ? { low: ratios[Math.floor(ratios.length * 0.05)], least: ratios[0] } : null
}, [withInk.toString('base64'), without.toString('base64'), ink])
let worst = Infinity
for (const name of asked.length ? asked : ['phone', 'desk']) {
  const [width, height] = SIZES[name]
  const page = await browser.newPage({ viewport: { width, height } })
  for (const sky of ['day', 'gold', 'dusk', 'night', 'dawn']) {
    await page.goto(`${base}/?live=0&sky=${sky}`)
    await page.evaluate(() => document.fonts.ready)
    const tops = await page.evaluate(() => [...document.querySelectorAll('.plate')].map(plate => plate.offsetTop))
    // The first plate under each of its skies, the others once.
    for (const i of sky === 'day' ? tops.keys() : [0]) {
      if (i === tops.length - 1) continue
      await page.evaluate(top => scrollTo(0, top), tops[i])
      await page.waitForTimeout(700)
      const texts = await page.evaluate(i => {
        const words = document.querySelectorAll('.plate')[i].querySelector('.words')
        for (const el of document.querySelectorAll('[data-measured]')) delete el.dataset.measured
        const found = [...words.querySelectorAll('h1, h2, p, label, time, a')].concat(i === 0 ? [...document.querySelectorAll('.top a')] : [])
        return found.filter(el => el.getClientRects().length && el.textContent.trim() && !el.closest('.unseen, noscript, .display') && !(el.tagName === 'P' && el.querySelector('time, a')))
          .map((el, n) => {
            el.dataset.measured = String(n)
            const style = getComputedStyle(el), box = el.getBoundingClientRect()
            const size = parseFloat(style.fontSize), weight = Number(style.fontWeight)
            return { n, text: el.textContent.trim().slice(0, 28), ink: style.color.match(/[\d.]+/g).slice(0, 3).map(Number), large: size >= 24 || (size >= 18.66 && weight >= 700), size, box: { x: Math.max(0, box.x), y: Math.max(0, box.y), width: box.width, height: box.height } }
          })
      }, i)
      for (const text of texts) {
        if (text.box.width < 2 || text.box.y + text.box.height > height) continue
        const clip = { x: Math.floor(text.box.x), y: Math.floor(text.box.y), width: Math.ceil(text.box.width), height: Math.ceil(text.box.height) }
        const withInk = await page.screenshot({ clip })
        // A small drawing in the text's own ink goes with it.
        await page.evaluate(n => { const el = document.querySelector(`[data-measured="${n}"]`); el.style.webkitTextFillColor = 'transparent'; for (const drawn of el.querySelectorAll('svg')) drawn.style.visibility = 'hidden' }, text.n)
        const without = await page.screenshot({ clip })
        await page.evaluate(n => { const el = document.querySelector(`[data-measured="${n}"]`); el.style.webkitTextFillColor = ''; for (const drawn of el.querySelectorAll('svg')) drawn.style.visibility = '' }, text.n)
        const found = await compare(withInk, without, text.ink)
        if (!found) continue
        const { low, least } = found, need = text.large ? 3 : 4.5
        worst = Math.min(worst, low / need)
        console.log(`${low < need ? 'LOW ' : 'ok  '} ${name} ${i === 0 ? `first/${sky}` : `plate ${i}`}  ${low.toFixed(2)} (needs ${need}, least ${least.toFixed(2)})  ${Math.round(text.size)}px  "${text.text}"`)
      }
    }
  }
  await page.close()
}
await browser.close()
console.log(worst >= 1 ? 'Everything can be read.' : 'Some text is too faint: see LOW above.')
