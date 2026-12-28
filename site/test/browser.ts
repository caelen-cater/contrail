// The built page in a real browser, served as the hosted service serves it: `bun test/browser.ts [filter]`.
// BROWSER=firefox or BROWSER=webkit runs it in that engine (`npx playwright install --with-deps <engine>` first).
// Build first (`bun run build`). A script, a style or a request that the service's policy does not allow fails here.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, firefox, webkit, type Browser, type BrowserContextOptions, type Page } from 'playwright'
import { serve } from '../tools/serve.ts'

if (!existsSync(join(import.meta.dir, '../dist/index.html'))) throw new Error('There is no dist/. Build it: bun run build')

interface World { page: Page; base: string; requests: string[]; trouble: string[] }
const ENGINES = { chromium, firefox, webkit }
type Engine = keyof typeof ENGINES
const engine = (process.env.BROWSER ?? 'chromium') as Engine
if (!(engine in ENGINES)) throw new Error(`BROWSER is chromium, firefox or webkit, and not ${engine}`)

interface Options {
  context?: BrowserContextOptions
  codeLength?: number | null
  /** Trouble that the test makes on purpose. */
  allow?: RegExp
  /** The engines that can do what the test needs: a clipboard that a page may be given, or a keyboard that composes. */
  only?: Engine[]
}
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
  // The box is where typing goes, before any script. WebKit gives it the keyboard a moment after it is drawn.
  await page.waitForFunction(() => document.activeElement?.id === 'code-input', null, { timeout: 5000 })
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

test('a finished code stays where it is while it is on its way, and the rest of the page steps back', async ({ page, base }) => {
  await page.goto(`${base}/?live=0`)
  await ready(page)
  const at = (selector: string) => page.locator(selector).evaluate(el => { const box = el.getBoundingClientRect(); return [Math.round(box.left), Math.round(box.top)] })
  await field(page).pressSequentially('k74m9', { delay: 20 })
  const before = [await at('#code-label'), await at('#code-input'), await at('.plate-now .code-line')]
  await page.keyboard.type('x')
  await page.waitForFunction(() => document.documentElement.classList.contains('flying'))
  assert.equal(await page.locator('#code-label').innerText(), 'Finding the display')
  assert.equal(await field(page).inputValue(), 'K7 4M9X')
  assert.deepEqual([await at('#code-label'), await at('#code-input'), await at('.plate-now .code-line')], before)
  await arrived(page)
  // Back from the page that sends: the box is a box again.
  await page.goBack()
  await page.waitForFunction(() => !document.documentElement.classList.contains('flying'))
  assert.equal(await page.locator('#code-label').innerText(), 'Enter the code on your display')
  assert.equal(await field(page).evaluate((input: HTMLInputElement) => input.readOnly), false)
})

test('the displays this browser knows are under the code, one tap away', async ({ page, base }) => {
  await page.goto(`${base}/?live=0`)
  await ready(page)
  assert.equal(await page.locator('.plate-now .known').isVisible(), false, 'a list of displays for somebody who knows none')
  await page.evaluate(() => localStorage.setItem('contrail.displays', JSON.stringify([{ id: 'mfrggzdfmztwq2lknnwg', name: 'Kitchen TV' }])))
  await page.reload()
  await ready(page)
  const display = page.getByRole('link', { name: 'Kitchen TV' })
  assert.equal(await display.getAttribute('href'), '/c/mfrggzdfmztwq2lknnwg')
  const box = (await display.boundingBox())!
  assert.ok(box.height >= 44, `the display is ${box.height} px high under a finger`)
  await display.click()
  await page.waitForURL(url => url.pathname === '/c/mfrggzdfmztwq2lknnwg')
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

const ID = 'abcdefghij234567abcd'
const KEY = 'k=ABCDEFGHIJKLMNOPQRSTUV'
/** Puts text on the clipboard and pastes it with the keyboard, as a person does. */
async function paste(page: Page, text: string): Promise<void> {
  await page.evaluate(what => navigator.clipboard.writeText(what), text)
  await field(page).focus()
  await page.keyboard.press('ControlOrMeta+V')
}
const CLIPBOARD: Options = { context: { permissions: ['clipboard-read', 'clipboard-write'] }, only: ['chromium'] }

test('the whole link from a QR code, pasted, opens that display and makes no code of itself', async ({ page, base }) => {
  await page.goto(`${base}/?live=0`)
  await ready(page)
  await paste(page, `${base}/c/${ID}?a=192.168.1.5:27272#${KEY}`)
  await page.waitForURL(url => url.pathname === `/c/${ID}`)
  assert.equal(new URL(page.url()).search, '?a=192.168.1.5:27272')
  assert.equal(new URL(page.url()).hash, `#${KEY}`, 'the secret stays in the fragment')
}, CLIPBOARD)

test('a pasted link for the app opens the same display, and one to the page that sends gives up its code', async ({ page, base }) => {
  await page.goto(`${base}/?live=0`)
  await ready(page)
  await paste(page, `contrail://c/${ID}?r=contrail.sh#${KEY}`)
  await page.waitForURL(url => url.pathname === `/c/${ID}`)
  await page.goto(`${base}/?live=0`)
  await ready(page)
  await paste(page, 'https://contrail.sh/send#code=K74M9X')
  await arrived(page)
  assert.equal(new URL(page.url()).hash, '#code=K74M9X')
}, CLIPBOARD)

test('a pasted address that is no link of ours is refused, and the arrow is off until it is mended', async ({ page, base }) => {
  await page.goto(`${base}/?live=0`)
  await ready(page)
  await paste(page, 'https://contrail.sh/apps')
  await page.waitForFunction(() => document.querySelector('#code-says')?.textContent !== '')
  assert.equal(await page.locator('.code-go').isDisabled(), true, 'the arrow offers to send what was refused')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(500)
  assert.equal(new URL(page.url()).pathname, '/')
  await field(page).fill('')
  await field(page).pressSequentially('k74m9x', { delay: 20 })
  assert.equal(await page.locator('.code-go').isDisabled(), false)
}, { ...CLIPBOARD, codeLength: null })

test('letters and figures of full width are read as the code they are', async ({ page, base }) => {
  await page.goto(`${base}/?live=0`)
  await ready(page)
  await field(page).focus()
  await page.keyboard.insertText('\uff4b\uff17\uff14\uff4d\uff19\uff58')
  await arrived(page)
  assert.equal(new URL(page.url()).hash, '#code=K74M9X')
})

test('a keyboard that composes is left alone until it has finished', async ({ page, base }) => {
  await page.goto(`${base}/?live=0`)
  await ready(page)
  await field(page).focus()
  const keys = await page.context().newCDPSession(page)
  let text = ''
  for (const char of 'k74m9x') {
    text += char
    await keys.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
  }
  assert.equal(await field(page).inputValue(), 'k74m9x', 'the box was rewritten under the keyboard')
  await keys.send('Input.insertText', { text })
  await arrived(page)
  assert.equal(new URL(page.url()).hash, '#code=K74M9X')
}, { only: ['chromium'] })

test('what the box has to say is where a screen reader already knows it', async ({ page, base }) => {
  await page.goto(`${base}/?live=0`)
  await ready(page)
  assert.equal(await page.getByRole('status').count(), 1, 'the place for the message is not there while it is empty')
  const empty = await page.locator('#code-says').evaluate(el => el.getBoundingClientRect().height)
  assert.equal(empty, 0, 'the empty message takes room')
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
  for (const past of [0.02, 0.4, 0.9, 1.4]) {
    await page.evaluate(y => scrollTo(0, y), top + past * height)
    await page.waitForFunction(step => document.querySelector('.plate-fog')?.getAttribute('data-step') === step, String(seen.length + 1))
    seen.push(await fog.getAttribute('data-step'))
  }
  assert.deepEqual(seen, ['1', '2', '3', '4'])
  // What plays is somebody's own screen, and the one who sends is told so.
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.shared')!).opacity === '1' && getComputedStyle(document.querySelector('.sent')!).opacity === '1', null, { timeout: 8000 })
  assert.match(await page.locator('.shared').innerText(), /Lemon drizzle cake/)
  assert.equal(await page.locator('.sent').innerText(), 'Your screen is on Kitchen TV')
  // The question covered no half of a number: the face was out of the way.
  assert.equal(await page.locator('.face-card').evaluate(el => getComputedStyle(el).opacity), '0')
  assert.match((await page.locator('.display figcaption').textContent()) ?? '', /contrail\.sh and enter K7 4M9X/)
})

test('the first turn of the wheel already brings the display, and one link on the first screen leads to it', async ({ page, base }) => {
  await page.goto(`${base}/?live=0`)
  await ready(page)
  const height = page.viewportSize()!.height
  await page.evaluate(y => scrollTo(0, y), height * 0.4)
  await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('.plate-fog .words')!).opacity) > 0.5)
  await page.evaluate(() => scrollTo(0, 0))
  await page.getByRole('link', { name: 'See how it works' }).click()
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.plate-fog .words')!).opacity === '1' && scrollY > 0)
  assert.equal(await page.locator('.plate-fog').getAttribute('data-step'), '1')
  assert.equal(await page.locator('.display .screen').isVisible(), true)
}, { context: { viewport: { width: 1440, height: 900 } } })

for (const [width, height] of [[390, 844], [1024, 768], [1440, 900]] as const) {
  test(`over the last plate the top takes no click at ${width} wide, and every row of the list is one line`, async ({ page, base }) => {
    await page.goto(`${base}/?live=0`)
    await ready(page)
    const first = page.locator('.where .name').first()
    // The first row, right under where the logo and the links were.
    await page.evaluate(() => { const row = document.querySelector('.where .name')!; scrollTo(0, scrollY + row.getBoundingClientRect().top - 40) })
    await page.waitForFunction(() => document.querySelector('.top')!.classList.contains('gone'))
    assert.equal(await page.locator('.top').isVisible(), false)
    const hit = await first.evaluate(el => { const box = el.getBoundingClientRect(); return document.elementFromPoint(box.left + 8, box.top + box.height / 2) === el })
    assert.equal(hit, true, 'something unseen lies over the list')
    const under = await page.locator('.top a').evaluateAll(all => all.map(el => { const b = el.getBoundingClientRect(); return Boolean(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)?.closest('.top')) }))
    assert.ok(!under.includes(true), 'a link that cannot be seen takes clicks')
    const rows = await page.locator('.where li').evaluateAll(all => all.map(el => el.getBoundingClientRect().height))
    assert.ok(Math.max(...rows) < 44, `a row of the list is ${Math.max(...rows)} px tall`)
    await first.click()
    await page.waitForURL(url => url.pathname === '/apps')
    assert.equal(new URL(page.url()).hash, '#browser')
  }, { context: { viewport: { width, height } } })
}

for (const width of [1024, 1440, 1920]) {
  test(`every plate says its thing at one size at ${width} wide, and the list ends at the page's margin`, async ({ page, base }) => {
    await page.goto(`${base}/?live=0`)
    await ready(page)
    const sizes = await page.locator('.plate:not(.plate-night) h2').evaluateAll(all => all.map(el => getComputedStyle(el).fontSize))
    assert.equal(sizes.length, 4)
    assert.equal(new Set(sizes).size, 1, `the plates' headlines are ${sizes.join(', ')}`)
    assert.ok(parseFloat(sizes[0]!) <= 56, 'a headline is larger than anything else on the page')
    const edges = await page.evaluate(() => [[document.querySelector('.top nav')!], [...document.querySelectorAll('.where .state')]].map(all => Math.round(Math.max(...all.map(el => el.getBoundingClientRect().right)))))
    assert.equal(edges[1], edges[0], 'the list does not end where the top ends')
  }, { context: { viewport: { width, height: Math.round(width * 0.5625) } } })
}

test('the hours of the day are written as the visitor writes the time', async ({ page, base }) => {
  await page.goto(`${base}/?live=0&hour=18.4`)
  await ready(page)
  assert.deepEqual(await page.locator('.clock time').allTextContents(), ['6:24', '12:30', '6:24', '7:12'])
  assert.equal(await page.locator('.face-now').innerText().then(text => text.replace(/\s+/g, ' ').trim()), '7:18 am 9°')
}, { context: { locale: 'en-US', viewport: { width: 1440, height: 900 } } })

test('where the day has 24 hours, so have the clocks, and the display has no half of the day', async ({ page, base }) => {
  await page.goto(`${base}/?live=0&hour=18.4`)
  await ready(page)
  assert.deepEqual(await page.locator('.clock time').allTextContents(), ['18:24', '12:30', '18:24', '19:12'])
  assert.equal(await page.locator('.face-half').isVisible(), false)
  // Engines differ on whether a German clock writes a nought before the seven.
  assert.match((await page.locator('.face-time').textContent()) ?? '', /^0?7:18$/)
}, { context: { locale: 'de-DE', viewport: { width: 1440, height: 900 } } })

test('the sky of the first screen and its ink go with the hours while the page stays open', async ({ page, base }) => {
  const at = async (hour: number, minute: number): Promise<Record<string, string | undefined>> => {
    await page.clock.setSystemTime(new Date(Date.UTC(2026, 11, 28, hour, minute)))
    // The page looks at the clock once a minute.
    await page.clock.runFor(61_000)
    return page.evaluate(() => ({ ...document.documentElement.dataset, top: document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content }))
  }
  await page.clock.install({ time: new Date(Date.UTC(2026, 11, 28, 15, 10)) })
  await page.goto(`${base}/?live=0`)
  await ready(page)
  assert.deepEqual(await at(15, 10), { sky: 'gold', code: 'dark', foot: 'dark', ink: 'light', top: '#3f70a9' })
  assert.deepEqual(await at(19, 30), { sky: 'night', code: 'light', foot: 'light', ink: 'light', top: '#0b1022' })
  assert.deepEqual(await at(9, 15), { sky: 'gold', code: 'dark', foot: 'dark', ink: 'light', top: '#3f70a9' })
  assert.deepEqual(await at(11, 30), { sky: 'day', code: 'light', foot: 'dark', ink: 'light', top: '#2161b8' })
  assert.match(await page.evaluate(() => getComputedStyle(document.querySelector('.plate-now .sky')!).backgroundImage), /sky-day-/)
}, { context: { timezoneId: 'Europe/London', viewport: { width: 1440, height: 900 } } })

test('the whole page under the policy of the service: the live sky, every plate, and nothing from anywhere else', async ({ page, base, requests }) => {
  // `live=1` takes a graphics card that draws in software too, which is all a machine for tests has.
  await page.goto(`${base}/?live=1`)
  await ready(page)
  if (engine === 'chromium') await page.waitForFunction(() => document.querySelector('.sky-live canvas') !== null, null, { timeout: 30_000 })
  else await page.waitForTimeout(1500)
  const length = await page.evaluate(() => document.documentElement.scrollHeight)
  for (let y = 0; y < length; y += 300) {
    await page.evaluate(top => scrollTo(0, top), y)
    await page.waitForTimeout(40)
  }
  await page.waitForLoadState('networkidle')
  if (engine === 'chromium') assert.ok(requests.some(url => url.includes('/assets/sky.')), 'the scene was never asked for')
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
  assert.equal(await page.getByRole('link', { name: 'The first page' }).getAttribute('href'), '/')
  await field(page).pressSequentially('k74m9x', { delay: 20 })
  await arrived(page)
  assert.equal(new URL(page.url()).hash, '#code=K74M9X')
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

const READING = ['apps', 'self-host', 'developers', 'privacy', 'status']
const EVERY = ['', ...READING]

for (const slug of READING) {
  test(`/${slug} reads well on a phone, and says where it is`, async ({ page, base }) => {
    const answer = await page.goto(`${base}/${slug}`)
    assert.equal(answer?.status(), 200)
    assert.equal(await page.locator('h1').count(), 1)
    const ids = await page.locator('[id]').evaluateAll(all => all.map(el => el.id))
    assert.equal(new Set(ids).size, ids.length, 'two things on the page have the same name')
    assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'), `https://contrail.sh/${slug}`)
    assert.equal(await page.locator('meta[property="og:url"]').getAttribute('content'), `https://contrail.sh/${slug}`)
    assert.equal(await page.locator('meta[property="og:image"]').getAttribute('content'), 'https://contrail.sh/contrail-sky.jpg')
    assert.match(await page.title(), /\. Contrail$/)
    assert.equal(await page.locator('nav a[aria-current="page"]').count() >= 1, true, 'no link says that this is the page one is on')
    await page.evaluate(() => document.fonts.ready)
    await page.locator('details').evaluateAll(all => { for (const one of all) (one as HTMLDetailsElement).open = true })
    for (const width of [390, 360, 320]) {
      await page.setViewportSize({ width, height: 700 })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `the page is wider than a window of ${width}`)
    }
    // Nothing but a sample of code may run out of its column, and a sample can be moved sideways.
    const out = await page.evaluate(() => [...document.querySelectorAll('main *')].filter(el => !el.closest('pre') && el.getBoundingClientRect().right > innerWidth + 1).map(el => el.tagName + '.' + el.className))
    assert.deepEqual(out, [])
    const said = await page.locator('body').innerText()
    assert.doesNotMatch(said, /chromecast|\u2014|lorem/i)
    if (!['self-host', 'developers'].includes(slug)) assert.doesNotMatch(await page.evaluate(() => { const copy = document.body.cloneNode(true) as HTMLElement; for (const pre of copy.querySelectorAll('pre, code')) pre.remove(); return copy.textContent ?? '' }), /\brelay|\bpeer|pairing|\bsession/i)
  })
}

test('every link on every page leads to a page that is there, and to a place on it that is there', async ({ page, base }) => {
  const places = new Map<string, Set<string>>()
  const links: [string, string][] = []
  for (const slug of EVERY) {
    await page.goto(`${base}/${slug}${slug ? '' : '?live=0'}`)
    places.set(`/${slug}`, new Set(await page.locator('[id]').evaluateAll(all => all.map(el => el.id))))
    for (const href of await page.locator('a[href]').evaluateAll(all => all.map(link => link.getAttribute('href')!))) links.push([`/${slug}`, href])
  }
  assert.ok(links.length > 100)
  for (const [from, href] of links) {
    if (href.startsWith('https://')) {
      assert.match(href, /^https:\/\/github\.com\/caelen-cater\/contrail(\/(tree|blob)\/main\/[\w./-]+(#[\w-]+)?|\/issues)?$/, `${from} links to ${href}`)
      continue
    }
    const [path = '', place] = href.split('#')
    const target = path === '' ? from : path
    if (target === '/send' || target === '/.well-known/contrail') continue
    assert.ok(places.has(target), `${from} links to ${href}, and there is no such page`)
    if (place) assert.ok(places.get(target)!.has(place), `${from} links to ${href}, and nothing there has that name`)
  }
  for (const slug of READING) assert.ok(links.some(([from, href]) => from === '/' && href.split('#')[0] === `/${slug}`), `the first page has no link to /${slug}`)
})

test('a sample of code can be copied, whole and as it is', async ({ page, base }) => {
  await page.goto(`${base}/developers`)
  const first = page.locator('figure.code').first()
  await first.hover()
  await first.getByRole('button', { name: 'Copy' }).click()
  await first.getByRole('button', { name: 'Copied' }).waitFor()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  assert.equal(copied, '<script type="module" src="/contrail/button.js"></script>\n\n<contrail-button src="https://example.org/film.mp4" title="Film"></contrail-button>')
  assert.equal(await page.locator('figure.code button').count(), await page.locator('figure.code').count())
  assert.ok(await page.locator('figure.code .s').count() > 5, 'the samples are not coloured')
}, { context: { permissions: ['clipboard-read', 'clipboard-write'] }, only: ['chromium'] })

test('/apps has every part with its state, and how to build it is folded away', async ({ page, base }) => {
  await page.goto(`${base}/apps`)
  assert.ok(await page.locator('.apps > li').count() >= 15)
  assert.equal(await page.locator('.apps > li[data-state="today"]').count(), 1)
  assert.equal(await page.locator('#browser a[href="/send"]').count(), 1)
  const how = page.locator('#extension details')
  assert.equal(await how.locator('pre').isVisible(), false)
  await how.locator('summary').click()
  assert.match(await how.locator('pre').innerText(), /node apps\/extension\/scripts\/build\.mjs/)
  await page.locator('#linux-display').getByRole('link', { name: 'How to set one up' }).click()
  assert.equal(new URL(page.url()).hash, '#on-a-linux-pc')
  assert.match(await page.locator('#on-a-raspberry-pi').innerText(), /has not run on a real Raspberry Pi yet/)
})

test('/status says that the service answers, and how quickly', async ({ page, base }) => {
  await page.goto(`${base}/status`)
  await page.getByText('The service answers.').waitFor()
  assert.match(await page.locator('.asked .facts').innerText(), /It answered in\s+\d+ ms/)
  assert.match(await page.locator('.asked .facts').innerText(), /6 characters/)
  assert.equal(await page.locator('.asked .light').getAttribute('data-state'), 'today')
})

test('/status says so when the service is switched off, and can ask again', async ({ page, base }) => {
  let off = true
  await page.route('**/.well-known/contrail', route => (off ? route.fulfill({ status: 503, body: '' }) : route.continue()))
  await page.goto(`${base}/status`)
  await page.getByText('The service is switched off for now.').waitFor()
  assert.equal(await page.locator('.asked .light').getAttribute('data-state'), 'bad')
  off = false
  await page.getByRole('button', { name: 'Ask again' }).click()
  await page.getByText('The service answers.').waitFor()
}, { allow: /503|well-known/ })

test('/status says so when nothing answers', async ({ page, base }) => {
  await page.route('**/.well-known/contrail', route => route.abort('connectionrefused'))
  await page.goto(`${base}/status`)
  await page.getByText('No answer from here.').waitFor()
  assert.match(await page.locator('.asked .more').innerText(), /Casts that are running go on/)
}, { allow: /well-known|ERR_CONNECTION_REFUSED/ })

test('without scripts the pages for reading say everything, and /status says how to ask by hand', async ({ page, base }) => {
  await page.goto(`${base}/status`)
  assert.equal(await page.locator('.asked').isVisible(), false)
  assert.equal(await page.locator('noscript a[href="/.well-known/contrail"]').count(), 1)
  await page.goto(`${base}/developers`)
  assert.equal(await page.locator('figure.code button').count(), 0, 'a button that does nothing without scripts')
  assert.ok(await page.locator('figure.code pre').first().isVisible())
  await page.goto(`${base}/apps`)
  await page.locator('#roku summary').click()
  assert.ok(await page.locator('#roku pre').isVisible())
}, { context: { javaScriptEnabled: false } })

test('in the dark the pages for reading are the night\'s ink', async ({ page, base }) => {
  await page.goto(`${base}/privacy`)
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), 'rgb(12, 24, 38)')
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).color), 'rgb(242, 247, 250)')
}, { context: { colorScheme: 'dark' } })

test('the sitemap has every page', async ({ page, base }) => {
  const map = await (await page.request.get(`${base}/sitemap.xml`)).text()
  for (const slug of EVERY) assert.ok(map.includes(`<loc>https://contrail.sh/${slug}</loc>`), `the sitemap has no /${slug}`)
})

const only = process.argv[2]
let browser: Browser | undefined
let failed = 0
try {
  browser = await ENGINES[engine].launch(engine === 'chromium' ? { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] } : {})
  for (const { name, run, options } of tests) {
    if (only && !name.includes(only)) continue
    if (options.only && !options.only.includes(engine)) { console.log(`skip  ${name} (not in ${engine})`); continue }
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
      assert.deepEqual(trouble.filter(line => !(name.includes('nothing at it') && line.includes('404')) && !options.allow?.test(line)), [])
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
