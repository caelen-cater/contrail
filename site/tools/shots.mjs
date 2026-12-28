// Pictures of the page, to look at: `node tools/shots.mjs http://127.0.0.1:4400 /some/folder [phone desk wide] [--only=part]`.
// It needs Playwright (PLAYWRIGHT=/path/that/has/node_modules) and a browser that can paint WebGL in software.
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'

const { chromium } = createRequire(process.env.PLAYWRIGHT ?? '/opt/')('playwright')
const args = process.argv.slice(2).filter(arg => !arg.startsWith('--'))
const only = process.argv.find(arg => arg.startsWith('--only='))?.slice(7)
const [base, out, ...asked] = args
const SIZES = {
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  desk: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  wide: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 },
  small: { viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  tablet: { viewport: { width: 768, height: 1024 }, deviceScaleFactor: 2 },
  laptop: { viewport: { width: 1024, height: 768 }, deviceScaleFactor: 1 },
  side: { viewport: { width: 844, height: 390 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  // A phone with its keyboard open, and a desk window with the page made twice as large.
  keys: { viewport: { width: 390, height: 480 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  twice: { viewport: { width: 720, height: 450 }, deviceScaleFactor: 2 },
}
mkdirSync(out, { recursive: true })
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
const want = part => !only || only.split(',').some(name => part.startsWith(name))

for (const size of asked.length ? asked : ['phone', 'desk', 'wide']) {
  const context = await browser.newContext(SIZES[size])
  const page = await context.newPage()
  const snap = name => page.screenshot({ path: `${out}/${size}-${name}.png` }).catch(error => console.log(`${size}-${name}: ${String(error).split('\n')[0]}`))
  const open = async query => { await page.goto(`${base}/?${query}`); await page.waitForFunction(() => document.documentElement.classList.contains('ready')); await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(350) }
  const to = async y => { await page.evaluate(top => scrollTo(0, top), y); await page.waitForTimeout(250) }
  const topOf = name => page.evaluate(sel => document.querySelector(sel).offsetTop, `.plate-${name}`)
  const h = SIZES[size].viewport.height

  if (want('first')) for (const sky of ['dawn', 'day', 'gold', 'dusk', 'night']) {
    await open(`live=0&sky=${sky}&hour=${{ dawn: 6.1, day: 12.5, gold: 18.4, dusk: 19.2, night: 23 }[sky]}`)
    await snap(`first-${sky}`)
  }
  if (want('plate')) {
    await open('live=0&sky=day&hour=12.5')
    for (const name of ['fog', 'day', 'gold', 'dusk']) { await to(await topOf(name)); await page.waitForTimeout(500); await snap(`plate-${name}`) }
    // The first turns of the wheel, and the way from one plate to the next.
    for (const part of [0.12, 0.3, 0.5, 0.7]) { await to(h * part); await snap(`between-${String(part).slice(2)}`) }
    const night = await topOf('night')
    await to(night - h * 0.5); await snap('into-night')
    await to(night + h * 0.1); await snap('night-1')
    await to(night + h * 0.95); await snap('night-2')
    await to(night + h * 1.8); await snap('night-3')
    await to(1e6); await snap('night-end')
  }
  if (want('story')) {
    await open('live=0&sky=day&hour=12.5')
    const fog = await topOf('fog')
    await to(fog + 2); await page.waitForTimeout(1200); await snap('story-1')
    await to(fog + h * 0.34); await page.waitForTimeout(450); await snap('story-2-arriving')
    await page.waitForTimeout(1500); await snap('story-2')
    await to(fog + h * 0.84); await page.waitForTimeout(900); await snap('story-3')
    await to(fog + h * 1.34); await page.waitForTimeout(1300); await snap('story-4-named')
    await page.waitForTimeout(2600); await snap('story-4')
  }
  if (want('code')) {
    await open('live=0&sky=day&hour=12.5')
    await snap('code-empty')
    await page.locator('#code-input').pressSequentially('k74', { delay: 30 }); await page.waitForTimeout(500); await snap('code-typing')
    await page.locator('#code-input').pressSequentially('0', { delay: 30 }); await page.waitForTimeout(300); await snap('code-wrong')
    await page.locator('#code-input').pressSequentially('m9x', { delay: 30 })
    // The code waits 260 ms and the flight takes a second: three moments of it, before the next page comes.
    // A picture of many pixels takes long enough to miss the flight, so those are taken closer together.
    const [first, then] = SIZES[size].deviceScaleFactor > 1 ? [330, 70] : [420, 280]
    await page.waitForTimeout(first); await snap('flight-1')
    await page.waitForTimeout(then); await snap('flight-2')
    await page.waitForTimeout(then); await snap('flight-3')
  }
  if (want('live')) {
    await open('live=1&sky=gold&hour=18.3&t=90')
    await page.waitForFunction(() => document.querySelector('.sky-live')?.classList.contains('on'), null, { timeout: 120_000 }).catch(() => {})
    await page.waitForTimeout(3000); await snap('live-evening')
  }
  if (want('full')) {
    const plain = await browser.newContext({ ...SIZES[size], javaScriptEnabled: false })
    const still = await plain.newPage()
    await still.goto(`${base}/`); await still.waitForTimeout(800)
    await still.screenshot({ path: `${out}/${size}-no-scripts.png`, fullPage: true })
    await plain.close()
  }
  await context.close()
}
await browser.close()
