// Pictures of the landing page, to look at. It needs Playwright (PLAYWRIGHT=/path/that/has/node_modules).
//   node tools/shots.mjs <base> <out> <size> <name> <y1,y2,...|n:count> [query]   y in window heights, 'end', or n:30 for thirty places from top to foot
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
const { chromium } = createRequire(process.env.PLAYWRIGHT ?? '/opt/')('playwright')
const [base, out, size, name, list, query = ''] = process.argv.slice(2)
const SIZES = {
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  phone1: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
  small: { viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  tablet: { viewport: { width: 768, height: 1024 }, deviceScaleFactor: 1 },
  laptop: { viewport: { width: 1024, height: 768 }, deviceScaleFactor: 1 },
  side: { viewport: { width: 844, height: 390 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  desk: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  desk2: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
  wide: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 },
  calm: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' },
  nojs: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, javaScriptEnabled: false },
}
mkdirSync(out, { recursive: true })
// On a Mac with a graphics card: CARD=1, and the query sky=auto waits for the living sky as a visitor's computer would choose it.
const browser = await chromium.launch(process.env.CARD ? { args: ['--ignore-gpu-blocklist', '--enable-gpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])] } : {})
const context = await browser.newContext({ ...SIZES[size], bypassCSP: true })
const page = await context.newPage()
page.on('console', m => { if (m.type() === 'error') console.log('console:', m.text()) })
page.on('pageerror', e => console.log('error:', String(e)))
await page.goto(`${base}/?${query}`)
if (size !== 'nojs') await page.waitForFunction(() => document.documentElement.classList.contains('ready'))
await page.addStyleTag({ content: 'html { scroll-behavior: auto !important }' }).catch(() => {})
await page.waitForTimeout(1800)
// With ?sky=low and the like the living sky is asked for, also where there is no graphics card: wait until it flies.
const living = /sky=(auto|best|good|low|least)/.test(query)
if (living) { await page.evaluate(() => window.flight.stage.start()); await page.waitForFunction(() => window.flight.stage.live || /slow|failed|webgl|software|small|halffloat/.test(window.flight.stage.said), null, { timeout: 240_000 }); console.log('the sky is', await page.evaluate(() => window.flight.stage.said)) }
const pace = () => page.evaluate(() => JSON.stringify(window.flight.stage.pace))
const h = SIZES[size].viewport.height
const total = await page.evaluate(() => document.documentElement.scrollHeight)
let ys
if (list.startsWith('n:')) { const n = Number(list.slice(2)); ys = Array.from({ length: n }, (_, i) => ({ share: i / (n - 1) })) }
else ys = list.split(',').map(v => (v === 'end' ? (total - h) / h : Number(v)))
console.log('page height in windows:', (total / h).toFixed(2))
let i = 0
for (let y of ys) {
  if (typeof y === 'object') y = (await page.evaluate(() => document.documentElement.scrollHeight) - h) * y.share / h
  await page.evaluate(top => scrollTo(0, top), Math.round(y * h))
  await page.waitForTimeout(size === 'nojs' ? 200 : living ? Number(process.env.SETTLE ?? 2500) : 900)
  await page.screenshot({ path: `${out}/${name}-${String(i++).padStart(2, '0')}.jpg`, type: 'jpeg', quality: 86 })
}
if (living) console.log('at the end:', await pace())
await browser.close()
