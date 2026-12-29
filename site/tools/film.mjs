// Films the landing page as somebody scrolls it, from the top to the foot, in a real browser: a video of the window.
//   node tools/film.mjs <base> <out> <width> <height> [query] [pixels a step]
// CARD=1 on a machine with a graphics card. The query sky=auto waits for the living sky first. It also notes how
// long the frames of the page took while it moved (frames.json).
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
const { chromium } = createRequire(process.env.PLAYWRIGHT ?? '/opt/')('playwright')
const [base, out, w, h, query = '', step = '8'] = process.argv.slice(2)
mkdirSync(out, { recursive: true })
const browser = await chromium.launch(process.env.CARD ? { args: ['--ignore-gpu-blocklist', '--enable-gpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])] } : {})
// NOFILM=1 only measures: recording a video costs the machine frames of its own.
const context = await browser.newContext({ viewport: { width: +w, height: +h }, ...(process.env.NOFILM ? {} : { recordVideo: { dir: out, size: { width: +w, height: +h } } }) })
const page = await context.newPage()
page.on('pageerror', error => console.log('error:', String(error)))
await page.goto(`${base}/?${query}`)
await page.waitForFunction(() => document.documentElement.classList.contains('ready'))
if (/sky=(auto|best|good|low|least)/.test(query)) {
  await page.evaluate(() => window.flight.stage.start())
  await page.waitForFunction(() => window.flight.stage.live || /slow|failed|webgl|software|small|halffloat/.test(window.flight.stage.said), null, { timeout: 240_000 })
}
console.log('the sky is', await page.evaluate(() => window.flight.stage.said))
await page.waitForTimeout(2500)
const began = await page.evaluate(() => performance.now())
// The page notes its own frames while it is moved.
await page.evaluate(() => { window.took = []; window.stood = []; let last = performance.now(); const tick = now => { window.took.push(Math.round((now - last) * 10) / 10); window.stood.push(Math.round(scrollY)); last = now; requestAnimationFrame(tick) }; requestAnimationFrame(tick) })
const total = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)
await page.mouse.move(+w / 2, +h / 2)
for (let y = 0; y < total; y += +step) { await page.mouse.wheel(0, +step); await page.waitForTimeout(16) }
await page.waitForTimeout(1500)
const took = await page.evaluate(() => window.took), sorted = [...took].sort((a, b) => a - b), at = share => sorted[Math.floor((sorted.length - 1) * share)]
const note = { query, size: [+w, +h], filmFrom: Math.round(began), frames: took.length, middle: at(0.5), slow: at(0.95), slowest: at(1), over50: took.filter(ms => ms > 50).length, pace: await page.evaluate(() => window.flight.stage.pace), said: await page.evaluate(() => window.flight.stage.said) }
console.log(JSON.stringify(note))
// Where the page stood at each frame, so that a stall can be laid to a place of the flight.
writeFileSync(`${out}/frames.json`, JSON.stringify({ ...note, height: +h, took, stood: await page.evaluate(() => window.stood) }))
await context.close()
await browser.close()
