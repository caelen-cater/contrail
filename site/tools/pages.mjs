// Pictures of the pages for reading: the top of each as a visitor first sees it, and the whole page.
//
//   node tools/pages.mjs http://127.0.0.1:4400 OUT [phone|desk|wide ...] [--dark] [--only=apps,status] [--parts] [--states]
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'

const { chromium } = createRequire(process.env.PLAYWRIGHT ?? '/opt/')('playwright')
const args = process.argv.slice(2)
const [base, out] = args
const flags = args.filter(arg => arg.startsWith('--'))
const asked = args.slice(2).filter(arg => !arg.startsWith('--'))
const SIZES = { phone: [390, 844, 3], small: [360, 640, 2], tablet: [768, 1024, 1], desk: [1440, 900, 1], wide: [1920, 1080, 1] }
const only = flags.find(flag => flag.startsWith('--only='))?.slice(7).split(',')
const pages = (only ?? ['apps', 'self-host', 'developers', 'privacy', 'status', 'nothing-here']).map(name => `/${name}`)
const dark = flags.includes('--dark')

mkdirSync(out, { recursive: true })
const browser = await chromium.launch()
for (const size of asked.length ? asked : ['phone', 'desk']) {
  const [width, height, deviceScaleFactor] = SIZES[size]
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor, colorScheme: dark ? 'dark' : 'light', permissions: ['clipboard-write'] })
  const page = await context.newPage()
  for (const path of pages) {
    await page.goto(base + path)
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(500)
    const name = `${out}/${size}${dark ? '-dark' : ''}-${path === '/nothing-here' ? '404' : path.slice(1)}`
    await page.screenshot({ path: `${name}.png` })
    if (flags.includes('--parts')) {
      // Each part of the page as it stands in the window, for looking at closely.
      const tops = await page.evaluate(() => [...document.querySelectorAll('main section')].map(section => section.getBoundingClientRect().top + scrollY))
      for (const [index, top] of tops.entries()) {
        await page.evaluate(y => scrollTo(0, y - 40), top)
        await page.waitForTimeout(100)
        await page.screenshot({ path: `${name}-part-${index + 1}.png` })
      }
      await page.evaluate(() => scrollTo(0, 0))
    }
    if (flags.includes('--states') && path === '/apps') {
      await page.locator('#extension summary').click()
      await page.locator('#extension').scrollIntoViewIfNeeded()
      await page.evaluate(() => scrollBy(0, -60))
      await page.screenshot({ path: `${name}-how-open.png` })
    }
    if (flags.includes('--states') && path === '/developers') {
      const first = page.locator('figure.code').first()
      await first.scrollIntoViewIfNeeded()
      await first.hover()
      await first.locator('button').click()
      await page.waitForTimeout(200)
      await page.screenshot({ path: `${name}-copied.png` })
    }
    if (flags.includes('--states') && path === '/status') {
      for (const [state, answer] of [['off', route => route.fulfill({ status: 503, body: '' })], ['silent', route => route.abort('connectionrefused')]]) {
        await page.route('**/.well-known/contrail', answer)
        await page.getByRole('button', { name: 'Ask again' }).click()
        await page.waitForTimeout(600)
        await page.screenshot({ path: `${name}-${state}.png` })
        await page.unroute('**/.well-known/contrail')
      }
    }
    // The whole page, at a size that a picture viewer can still open.
    const whole = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: Math.min(deviceScaleFactor, size === 'phone' ? 2 : 1), colorScheme: dark ? 'dark' : 'light' })
    const long = await whole.newPage()
    await long.goto(base + path)
    await long.evaluate(() => document.fonts.ready)
    await long.waitForTimeout(500)
    await long.screenshot({ path: `${name}-whole.jpg`, fullPage: true, quality: 82 })
    await whole.close()
  }
  await context.close()
}
await browser.close()
