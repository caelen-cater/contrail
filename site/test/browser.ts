// The built page in a real browser, served as the hosted service serves it: `bun test/browser.ts [filter]`.
// Build first (`bun run build`). A script, a style or a request that the service's policy does not allow fails here.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright'
import { serve } from '../tools/serve.ts'

if (!existsSync(join(import.meta.dir, '../dist/index.html'))) throw new Error('There is no dist/. Build it: bun run build')

interface World { page: Page; base: string; requests: string[]; trouble: string[] }
interface Options { context?: BrowserContextOptions; codeLength?: number | null }
const tests: { name: string; run: (world: World) => Promise<void>; options: Options }[] = []
const test = (name: string, run: (world: World) => Promise<void>, options: Options = {}): void => { tests.push({ name, run, options }) }

const field = (page: Page) => page.locator('#code-input')
const arrived = (page: Page) => page.waitForURL(url => url.pathname === '/send', { timeout: 10_000 })
const ready = (page: Page) => page.waitForFunction(() => document.documentElement.classList.contains('ready'))

test('the box can be typed in before the page\'s script has run, and before the scene is fetched', async ({ page, base, requests }) => {
  let release = (): void => {}
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route(/\/assets\/main\.[^/]+\.js$/, async route => { await held; await route.continue() })
  await page.goto(base, { waitUntil: 'commit' })
  await field(page).waitFor()
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'code-input', 'the box is where typing goes')
  await page.keyboard.type('k74m9x')
  assert.equal(await field(page).inputValue(), 'k74m9x')
  assert.equal(await page.locator('.code-caret').isVisible(), false, 'the stroke that waits is gone once something is typed')
  assert.ok(!requests.some(url => url.includes('/assets/sky.')), 'the scene was asked for before the page could be used')
  release()
  await arrived(page)
  assert.equal(new URL(page.url()).hash, '#code=K74M9X')
})

test('an empty box shows that it waits, and no example that could be taken for a code', async ({ page, base }) => {
  await page.goto(base)
  await ready(page)
  assert.equal(await field(page).inputValue(), '')
  assert.equal((await field(page).getAttribute('placeholder'))?.trim(), '')
  assert.equal(await page.locator('.code-caret').isVisible(), true)
  assert.equal(await page.locator('.code-go').isVisible(), false)
  assert.equal(await page.getByRole('textbox', { name: 'Enter the code on your display' }).count(), 1)
})

test('a typed code goes by itself when it is complete', async ({ page, base }) => {
  await page.goto(`${base}/?live=0`)
  await ready(page)
  await field(page).pressSequentially('k74m9', { delay: 20 })
  assert.equal(await field(page).inputValue(), 'K7 4M9')
  assert.equal(new URL(page.url()).pathname, '/')
  await page.keyboard.type('x')
  await arrived(page)
  assert.equal(new URL(page.url()).hash, '#code=K74M9X')
  assert.equal(new URL(page.url()).search, '', 'the code is in the fragment, which no server is sent')
})

test('a pasted code goes by itself', async ({ page, base }) => {
  await page.goto(`${base}/?live=0`)
  await ready(page)
  await field(page).focus()
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('#code-input')!
    const data = new DataTransfer()
    data.setData('text/plain', ' k7-4m9x\n')
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    // No browser pastes for a made-up event, so the text is put in as a paste would put it in.
    input.value = ' k7-4m9x\n'.trim()
    input.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true }))
  })
  await arrived(page)
  assert.equal(new URL(page.url()).hash, '#code=K74M9X')
})

test('a wrong character is refused in words, and a short code does not leave', async ({ page, base }) => {
  await page.goto(`${base}/?live=0`)
  await ready(page)
  await field(page).pressSequentially('k0', { delay: 20 })
  assert.equal(await field(page).inputValue(), 'K')
  assert.match(await page.locator('#code-says').innerText(), /No code has an O or a 0/)
  assert.equal(await field(page).getAttribute('aria-invalid'), 'true')
  assert.equal(await page.locator('#code-hint').isVisible(), false)
  await page.keyboard.type('7')
  assert.equal(await page.locator('#code-says').innerText(), '')
  assert.equal(await field(page).getAttribute('aria-invalid'), 'false')
  await page.keyboard.type('!')
  assert.match(await page.locator('#code-says').innerText(), /only have letters and numbers/)
  await page.keyboard.press('Enter')
  assert.match(await page.locator('#code-says').innerText(), /too short/)
  await page.waitForTimeout(600)
  assert.equal(new URL(page.url()).pathname, '/')
})

test('where the service does not say how long its codes are, six characters wait for the button', async ({ page, base }) => {
  await page.goto(`${base}/?live=0`)
  await ready(page)
  await field(page).pressSequentially('k74m9x', { delay: 20 })
  await page.waitForTimeout(700)
  assert.equal(new URL(page.url()).pathname, '/', 'six characters may be the start of a longer code')
  await page.getByRole('button', { name: 'Continue' }).click()
  await arrived(page)
  assert.equal(new URL(page.url()).hash, '#code=K74M9X')
}, { codeLength: null })

test('whoever asked for less motion is taken there at once, and sees the display as one still picture', async ({ page, base }) => {
  await page.goto(`${base}/?live=0`)
  await ready(page)
  await page.evaluate(() => scrollTo(0, document.querySelector<HTMLElement>('.plate-fog')!.offsetTop + innerHeight))
  await page.waitForTimeout(300)
  assert.equal(await page.locator('.plate-fog').getAttribute('data-step'), null)
  assert.equal(await page.locator('.face-card').isVisible(), true)
  await page.evaluate(() => scrollTo(0, 0))
  const before = Date.now()
  await field(page).pressSequentially('k74m9x')
  await arrived(page)
  assert.ok(Date.now() - before < 900, 'it waited for a flight nobody saw')
}, { context: { reducedMotion: 'reduce' } })

test('the display goes through its four moments as the page is moved', async ({ page, base }) => {
  await page.goto(`${base}/?live=0`)
  await ready(page)
  const fog = page.locator('.plate-fog')
  const top = await fog.evaluate(el => (el as HTMLElement).offsetTop)
  const height = page.viewportSize()!.height
  const seen: (string | null)[] = []
  for (const past of [0.02, 0.7, 1.3, 1.9]) {
    await page.evaluate(y => scrollTo(0, y), top + past * height)
    await page.waitForFunction(step => document.querySelector('.plate-fog')?.getAttribute('data-step') === step, String(seen.length + 1))
    seen.push(await fog.getAttribute('data-step'))
  }
  assert.deepEqual(seen, ['1', '2', '3', '4'])
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.playing')!).opacity === '1')
  assert.match((await page.locator('.display figcaption').textContent()) ?? '', /contrail\.sh and enter K7 4M9X/)
})

test('the whole page under the policy of the service: the live sky, every plate, and nothing from anywhere else', async ({ page, base, requests }) => {
  await page.goto(base)
  await ready(page)
  await page.waitForFunction(() => document.querySelector('.sky-live canvas') !== null, null, { timeout: 30_000 })
  const length = await page.evaluate(() => document.documentElement.scrollHeight)
  for (let y = 0; y < length; y += 300) {
    await page.evaluate(top => scrollTo(0, top), y)
    await page.waitForTimeout(40)
  }
  await page.waitForLoadState('networkidle')
  assert.ok(requests.some(url => url.includes('/assets/sky.')), 'the scene was never asked for')
  assert.ok(requests.some(url => url.includes('sky-night')), 'the last sky was never asked for')
  const where = await page.locator('.where li').count()
  assert.ok(where >= 10, 'the list of what exists is on the page')
  for (const href of await page.locator('a[href]').evaluateAll(links => links.map(link => link.getAttribute('href')!))) {
    assert.match(href, /^(\/|#|https:\/\/github\.com\/caelen-cater\/contrail(\/|$))/, `a link leads somewhere unexpected: ${href}`)
  }
})

test('without scripts the page reads the same, and says how to go on', async ({ page, base, requests }) => {
  await page.goto(base)
  assert.equal(await field(page).isVisible(), true)
  assert.equal(await page.locator('noscript a[href="/send"]').count(), 1)
  assert.equal(await page.locator('.face-card').isVisible(), true)
  assert.equal(await page.locator('#how').isVisible(), true)
  assert.ok(requests.some(url => url.includes('sky-fog')), 'the pictures are there without scripts')
}, { context: { javaScriptEnabled: false } })

test('an address with nothing at it says so, with a way back', async ({ page, base }) => {
  const answer = await page.goto(`${base}/nothing/here`)
  assert.equal(answer?.status(), 404)
  assert.match(await page.locator('h1').innerText(), /nothing at this address/)
  await page.getByRole('link', { name: 'Enter a code' }).click()
  await field(page).waitFor()
})

test('what other sites read about the page is there, with whole addresses', async ({ page, base }) => {
  await page.goto(base)
  const meta = (name: string) => page.locator(`meta[property="${name}"], meta[name="${name}"]`).getAttribute('content')
  assert.equal(await meta('og:image'), 'https://contrail.sh/contrail-sky.jpg')
  assert.ok((await meta('description'))!.length > 50)
  assert.equal((await page.request.get(`${base}/contrail-sky.jpg`)).status(), 200)
  assert.match(await (await page.request.get(`${base}/robots.txt`)).text(), /Sitemap: https:\/\/contrail\.sh\/sitemap\.xml/)
  assert.match(await (await page.request.get(`${base}/sitemap.xml`)).text(), /<loc>https:\/\/contrail\.sh\/<\/loc>/)
  assert.equal((await page.request.get(`${base}/icon.svg`)).status(), 200)
})

const only = process.argv[2]
let browser: Browser | undefined
let failed = 0
try {
  browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  for (const { name, run, options } of tests) {
    if (only && !name.includes(only)) continue
    const served = serve(0, options.codeLength === undefined ? 6 : options.codeLength)
    const base = `http://127.0.0.1:${served.port}`
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, ...options.context })
    const page = await context.newPage()
    const requests: string[] = []
    const trouble: string[] = []
    page.on('request', request => { requests.push(request.url()) })
    page.on('pageerror', error => { trouble.push(`page error: ${error.message}`) })
    page.on('console', message => { if (message.type() === 'error') trouble.push(`console: ${message.text()}`) })
    page.on('requestfailed', request => { if (!request.failure()?.errorText.includes('ERR_ABORTED')) trouble.push(`failed: ${request.url()} ${request.failure()?.errorText}`) })
    page.on('response', response => { if (response.status() >= 400 && !options.context && !name.includes('nothing at it')) trouble.push(`${response.status()}: ${response.url()}`) })
    await context.exposeBinding('__violation', (_, what: string) => { trouble.push(`against the policy: ${what}`) })
    await context.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', event => { void (window as unknown as { __violation(what: string): Promise<void> }).__violation(`${event.violatedDirective} ${event.blockedURI}`) })
    })
    try {
      await run({ page, base, requests, trouble })
      const elsewhere = requests.filter(url => !url.startsWith(base) && !url.startsWith('data:') && !url.startsWith('blob:'))
      assert.deepEqual(elsewhere, [], 'the page asked another host for something')
      assert.deepEqual(trouble.filter(line => !(name.includes('nothing at it') && line.includes('404'))), [])
      console.log(`ok    ${name}`)
    } catch (error) {
      failed++
      console.log(`FAIL  ${name}\n      ${String((error as Error).stack ?? error).replaceAll('\n', '\n      ')}`)
    } finally {
      await context.close()
      served.stop()
    }
  }
} finally {
  await browser?.close()
}
if (failed) process.exit(1)
