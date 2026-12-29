// Measures what can be read on the landing page: every piece of text that stands on the picture, and what is behind
// it, at many places of the scroll. WCAG asks 4.5 of text and 3 of large text (24 px, or 18.66 px bold).
//   node tools/contrast.mjs <base> <width> <height> <places> <folder> && python3 tools/contrast.py <folder>
import { createRequire } from 'node:module'
import { writeFileSync, mkdirSync } from 'node:fs'
const { chromium } = createRequire(process.env.PLAYWRIGHT ?? '/opt/')('playwright')
const [base, w, h, count, out] = process.argv.slice(2)
mkdirSync(out, { recursive: true })
const all = []
const browser = await chromium.launch()
const page = await (await browser.newContext({ viewport: { width: +w, height: +h } })).newPage()
await page.goto(base)
await page.waitForFunction(() => document.documentElement.classList.contains('ready'))
await page.evaluate(() => document.fonts.ready)
await page.addStyleTag({ content: 'html { scroll-behavior: auto !important }' }).catch(() => {})
await page.waitForTimeout(800)
const total = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)
for (let i = 0; i < +count; i++) {
  const y = Math.round((total * i) / (count - 1))
  await page.evaluate(y => scrollTo(0, y), y)
  await page.waitForTimeout(650)
  const items = await page.evaluate(() => {
    const found = []
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.textContent.trim()) continue
      const el = n.parentElement
      if (el.closest('.hand, .says, .screen, figure.code, .unseen, .again, svg, .code-ghost, .code-shadow, noscript, script, style, .air')) continue
      const cs = getComputedStyle(el)
      let op = 1
      for (let e = el; e; e = e.parentElement) op *= Number(getComputedStyle(e).opacity)
      if (cs.visibility === 'hidden' || op < 0.9) continue
      const range = document.createRange(); range.selectNodeContents(n)
      for (const r of range.getClientRects()) {
        if (r.bottom < 4 || r.top > innerHeight - 4 || r.width < 4) continue
        const m = cs.color.match(/[\d.]+/g).map(Number)
        found.push({ x: r.left, y: r.top, w: r.width, h: r.height, c: m, size: parseFloat(cs.fontSize), weight: Number(cs.fontWeight), what: (el.closest('[class]')?.className || el.tagName) + ' / ' + n.textContent.trim().slice(0, 28) })
      }
    }
    return found
  })
  await page.evaluate(() => document.querySelectorAll('main, .again, .top').forEach(e => { e.style.visibility = 'hidden' }))
  await page.screenshot({ path: `${out}/bg-${i}.png` })
  await page.evaluate(() => document.querySelectorAll('main, .again, .top').forEach(e => { e.style.visibility = '' }))
  all.push({ y, i, items })
}
writeFileSync(`${out}/items.json`, JSON.stringify({ w: +w, h: +h, all }))
await browser.close()
