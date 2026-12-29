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

test('the box can be typed in before the page\'s script has run, and before any picture of the flight is fetched', async ({ page, base, requests }) => {
  let release = (): void => {}
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route(/\/assets\/land\.[^/]+\.js$/, async route => { await held; await route.continue() })
  await page.goto(base, { waitUntil: 'commit' })
  await field(page).waitFor()
  await field(page).click()
  await page.keyboard.type('k74m9x')
  assert.equal(await field(page).inputValue(), 'k74m9x')
  assert.equal(await page.locator('#code .code-caret').isVisible(), false, 'the stroke that waits is gone once something is typed')
  assert.ok(!requests.some(url => url.includes('/assets/flight-')), 'a picture of the flight was asked for before the page could be used')
  release()
  await arrived(page)
  assert.equal(new URL(page.url()).hash, '#code=K74M9X')
})

test('an empty box shows that it waits, and the faint shape of a code that is not in it', async ({ page, base }) => {
  await page.goto(base)
  await ready(page)
  assert.equal(await field(page).inputValue(), '')
  assert.equal((await field(page).getAttribute('placeholder'))?.trim(), '')
  assert.equal(await page.locator('#code .code-caret').isVisible(), true)
  assert.equal(await page.locator('#code .code-go').isVisible(), false)
  assert.equal(await page.getByRole('textbox', { name: 'Enter the code on your display' }).count(), 2, 'the box at the top and the one at the end')
  // The shape of a code is a picture of one, faint, and gone with the first character.
  assert.equal(await page.locator('#code .code-ghost').isVisible(), true)
  assert.equal(await page.locator('#code .code-ghost').getAttribute('aria-hidden'), 'true')
  await field(page).pressSequentially('k')
  assert.equal(await page.locator('#code .code-ghost').evaluate(el => getComputedStyle(el).opacity), '0')
})

test('a typed code goes by itself when it is complete', async ({ page, base }) => {
  await page.goto(base)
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
  await page.goto(base)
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
  await page.goto(base)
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
  await page.goto(base)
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
  await page.goto(base)
  await ready(page)
  await paste(page, `${base}/c/${ID}?a=192.168.1.5:27272#${KEY}`)
  await page.waitForURL(url => url.pathname === `/c/${ID}`)
  assert.equal(new URL(page.url()).search, '?a=192.168.1.5:27272')
  assert.equal(new URL(page.url()).hash, `#${KEY}`, 'the secret stays in the fragment')
}, CLIPBOARD)

test('a pasted link for the app opens the same display, and one to the page that sends gives up its code', async ({ page, base }) => {
  await page.goto(base)
  await ready(page)
  await paste(page, `contrail://c/${ID}?r=contrail.sh#${KEY}`)
  await page.waitForURL(url => url.pathname === `/c/${ID}`)
  await page.goto(base)
  await ready(page)
  await paste(page, 'https://contrail.sh/send#code=K74M9X')
  await arrived(page)
  assert.equal(new URL(page.url()).hash, '#code=K74M9X')
}, CLIPBOARD)

test('a pasted address that is no link of ours is refused, and the arrow is off until it is mended', async ({ page, base }) => {
  await page.goto(base)
  await ready(page)
  await paste(page, 'https://contrail.sh/apps')
  await page.waitForFunction(() => document.querySelector('#code-says')?.textContent !== '')
  assert.equal(await page.locator('#code .code-go').isDisabled(), true, 'the arrow offers to send what was refused')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(500)
  assert.equal(new URL(page.url()).pathname, '/')
  await field(page).fill('')
  await field(page).pressSequentially('k74m9x', { delay: 20 })
  assert.equal(await page.locator('#code .code-go').isDisabled(), false)
}, { ...CLIPBOARD, codeLength: null })

test('letters and figures of full width are read as the code they are', async ({ page, base }) => {
  await page.goto(base)
  await ready(page)
  await field(page).focus()
  await page.keyboard.insertText('\uff4b\uff17\uff14\uff4d\uff19\uff58')
  await arrived(page)
  assert.equal(new URL(page.url()).hash, '#code=K74M9X')
})

test('a keyboard that composes is left alone until it has finished', async ({ page, base }) => {
  await page.goto(base)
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
  await page.goto(base)
  await ready(page)
  assert.equal(await page.getByRole('status').count(), 2, 'the place for the message is not there while it is empty')
  const empty = await page.locator('#code-says').evaluate(el => el.getBoundingClientRect().height)
  assert.equal(empty, 0, 'the empty message takes room')
})

test('a wrong character is refused in words, and a short code does not leave', async ({ page, base }) => {
  await page.goto(base)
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
  await page.goto(base)
  await ready(page)
  await field(page).pressSequentially('k74m9x', { delay: 20 })
  await page.waitForTimeout(700)
  assert.equal(new URL(page.url()).pathname, '/', 'six characters may be the start of a longer code')
  await page.getByRole('button', { name: 'Continue' }).click()
  await arrived(page)
  assert.equal(new URL(page.url()).hash, '#code=K74M9X')
}, { codeLength: null })

test('whoever asked for less motion is taken there at once, and reads the whole page with nothing held still', async ({ page, base }) => {
  await page.goto(base)
  await ready(page)
  assert.equal(await page.locator('#how').getAttribute('data-step'), null, 'the story is told step by step to somebody who asked for less motion')
  assert.equal(await page.evaluate(() => document.querySelectorAll('.leg.held').length > 0 && document.documentElement.classList.contains('told')), false)
  await page.evaluate(() => scrollTo(0, document.querySelector<HTMLElement>('#how')!.offsetTop))
  await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('#how .story-pin')!).opacity) === 1)
  assert.equal(await page.locator('#how .face-card').isVisible(), true)
  // The pictures stand still: no picture is ever drawn larger than the window, and one is exchanged for the next.
  const moved = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.air-stills img')].map(img => img.style.transform).filter(value => value && !/^scale\(1(\.0+)?\)$/.test(value)))
  assert.deepEqual(moved, [])
  await page.evaluate(() => scrollTo(0, 0))
  const before = Date.now()
  await field(page).pressSequentially('k74m9x')
  await arrived(page)
  assert.ok(Date.now() - before < 900, 'it waited for a flight nobody saw')
}, { context: { reducedMotion: 'reduce' } })

test('the display goes through its four moments as the page is moved, and the typed code flies to it', async ({ page, base }) => {
  await page.goto(base)
  await ready(page)
  const how = page.locator('#how')
  const top = await how.evaluate(el => (el as HTMLElement).offsetTop)
  const height = page.viewportSize()!.height
  const seen: (string | null)[] = []
  for (const past of [0.02, 0.44, 0.62, 0.9]) {
    await page.evaluate(y => scrollTo(0, y), top + past * height)
    await page.waitForFunction(step => document.querySelector('#how')?.getAttribute('data-step') === step, String(seen.length + 1))
    seen.push(await how.getAttribute('data-step'))
    if (seen.length === 2) assert.equal(await page.locator('.arrive').evaluate(el => el.classList.contains('go')), true, 'the code did not fly to the display')
  }
  assert.deepEqual(seen, ['1', '2', '3', '4'])
  // One line of the four is lit at a time.
  await page.waitForFunction(() => [...document.querySelectorAll('#how h2 span')].filter(el => getComputedStyle(el).color === 'rgb(255, 255, 255)').length === 1)
  assert.equal(await page.locator('#how h2 span').nth(3).evaluate(el => getComputedStyle(el).color), 'rgb(255, 255, 255)')
  // What plays is somebody's own screen, and the one who sends is told so.
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#how .display .shared')!).opacity === '1' && getComputedStyle(document.querySelector('.hand-on')!).opacity === '1', null, { timeout: 8000 })
  assert.match(await page.locator('#how .frame .shared').innerText(), /Lemon drizzle cake/)
  // The one who sends sees the same window, small.
  assert.equal(await page.locator('.hand-on .shared').isVisible(), true)
  assert.match(await page.locator('.hand-on .shared').innerText(), /Lemon drizzle cake/)
  assert.match(await page.locator('.hand-on').innerText(), /Your screen is on Kitchen TV/)
  // The question covered no half of a number: the face was out of the way.
  assert.equal(await page.locator('#how .face-card').evaluate(el => getComputedStyle(el).opacity), '0')
  assert.match((await page.locator('#how figcaption').textContent()) ?? '', /contrail\.sh and enter K7 4M9X/)
}, { context: { viewport: { width: 1440, height: 900 } } })

test('the sign on the edge of the world leads down, and the way back to the code stays at hand', async ({ page, base }) => {
  await page.goto(base)
  await ready(page)
  assert.equal(await page.locator('.again').isVisible(), false)
  await page.getByRole('link', { name: 'Scroll down to learn more' }).click()
  await page.waitForFunction(() => scrollY > innerHeight && document.querySelector('#how')!.getBoundingClientRect().top < 4)
  assert.equal(new URL(page.url()).hash, '#how')
  await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('#how .story-pin')!).opacity) > 0.9)
  // The back button leads to where one was, and forward to where one went. Chromium notes where a page stood a
  // moment after it has come to rest, so the test waits as long as anybody would.
  await page.waitForTimeout(1500)
  await page.goBack()
  await page.waitForFunction(() => scrollY < innerHeight / 2 && location.hash === '')
  await page.goForward()
  await page.waitForFunction(() => scrollY > innerHeight && location.hash === '#how')
  await page.getByRole('link', { name: 'Enter a code' }).click()
  await page.waitForFunction(() => scrollY === 0 && document.activeElement?.id === 'code-input')
}, { context: { viewport: { width: 1440, height: 900 } } })

test('the six things that can be sent are buttons, and the display shows each', async ({ page, base }) => {
  await page.goto(base)
  await ready(page)
  await page.locator('#send .kinds').scrollIntoViewIfNeeded()
  const buttons = page.locator('#send .kinds button')
  assert.deepEqual(await buttons.allInnerTexts(), ['Your screen', 'A tab', 'A file', 'A link', 'A photo', 'The camera'])
  await page.getByRole('button', { name: 'A photo' }).click()
  assert.equal(await page.getByRole('button', { name: 'A photo' }).getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('.send-show').getAttribute('data-kind'), 'photo')
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.kind-photo')!).opacity === '1')
  assert.match(await page.locator('.says').innerText(), /Showing on Kitchen TV/)
  // With the keyboard too.
  await page.getByRole('button', { name: 'The camera' }).focus()
  await page.keyboard.press('Enter')
  assert.equal(await page.locator('.send-show').getAttribute('data-kind'), 'camera')
  assert.match(await page.locator('#send').innerText(), /Protected video cannot be cast/)
})

for (const [width, height] of [[390, 844], [1440, 900]] as const) {
  test(`the trail from the device to the display is drawn as the page is moved, at ${width} wide`, async ({ page, base }) => {
    await page.goto(base)
    await ready(page)
    const shown = width < 700 ? '.way-tall' : '.way-wide'
    assert.equal(await page.locator(shown).isVisible(), true)
    assert.equal(await page.locator(width < 700 ? '.way-wide' : '.way-tall').isVisible(), false)
    const cut = (): Promise<number> => page.locator(shown).evaluate(el => Number(getComputedStyle(el).getPropertyValue('--cut') || 1))
    const top = await page.evaluate(() => { let y = 0; for (let el = document.querySelector<HTMLElement>('.way'); el; el = el.offsetParent as HTMLElement | null) y += el.offsetTop; return y })
    await page.evaluate(y => scrollTo(0, y), top - height * 0.8)
    await page.waitForTimeout(200)
    const early = await cut()
    // To where the part is let go, if it is held still, and to where its drawing has nearly left the window, if it is read as a page.
    const end = await page.evaluate(() => { const leg = document.querySelector<HTMLElement>('#route')!; return leg.offsetTop + leg.offsetHeight - innerHeight * (leg.classList.contains('held') ? 1 : 0.3) })
    await page.evaluate(y => scrollTo(0, y), end)
    assert.ok(early < 0.5, `the trail was drawn before it was seen: ${early}`)
    // The page is on its way there for a moment: the trail has reached the display when it has come to rest.
    await page.waitForFunction(which => Number(getComputedStyle(document.querySelector(which)!).getPropertyValue('--cut') || 1) >= 1, shown, { timeout: 8000 }).catch(() => assert.fail('the trail did not reach the display'))
    assert.match((await page.locator('.way-wide title').textContent()) ?? '', /none of it passes through the service/)
  }, { context: { viewport: { width, height } } })
}

test('a display that waits goes through its day as the page is moved', async ({ page, base }) => {
  await page.goto(base)
  await ready(page)
  const skies = page.locator('.skies')
  assert.equal(await skies.getAttribute('data-hour'), 'dawn')
  const [top, length] = await page.evaluate(() => { const leg = document.querySelector<HTMLElement>('#sky')!; return [leg.offsetTop, leg.offsetHeight] })
  await page.evaluate(y => scrollTo(0, y), top + length - page.viewportSize()!.height)
  await page.waitForFunction(() => document.querySelector('.skies')?.getAttribute('data-hour') === 'night')
  assert.match(await page.locator('.skies .wide .face-now').innerText(), /^(11|23):00/)
}, { context: { viewport: { width: 1440, height: 900 }, locale: 'en-GB' } })

test('what works today is said once, and no app is made out to be in a store', async ({ page, base }) => {
  await page.goto(base)
  const said = await page.locator('#where').innerText()
  assert.match(said, /Any browser sends today/)
  assert.match(said, /None of them is in a store yet/)
  // The board says of every part how far it is, as platforms.json has it: one works today, the others are being tested.
  // It says so with one mark and once in words under the board. The words of each state are there for a screen reader.
  assert.deepEqual(await page.locator('#where .marks span').allInnerTexts(), ['Works today', 'In testing'])
  const states = await page.locator('#where .where li').evaluateAll(rows => rows.map(row => `${row.querySelector('.name')!.textContent}: ${row.querySelector('.state')!.textContent}`))
  assert.ok(states.length > 12, `the board has ${states.length} rows`)
  assert.deepEqual(states.filter(row => /Works today/.test(row)), ['A browser: Works today'])
  assert.ok(states.includes('Linux PC: In testing') && states.includes('Roku: In testing'), states.join(' / '))
  assert.deepEqual(await page.locator('#where .where h3').allInnerTexts().then(all => all.map(text => text.toLowerCase())), ['send from', 'show on', 'build with'])
  assert.doesNotMatch(await page.locator('body').innerText(), /app store|play store|download the app|chromecast|airplay as|\u2014/i)
  assert.equal(await page.locator('#where .band-head a').getAttribute('href'), '/apps')
  // Open, with both samples: the service in a container, and the button for a page of one's own.
  const open = await page.locator('.open').innerText()
  assert.match(open, /docker compose up -d/)
  assert.match(open, /<contrail-button src=/)
})

test('the page ends in the room, with the display on the wall and the box for the code once more', async ({ page, base }) => {
  await page.goto(base)
  await ready(page)
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight))
  await page.evaluate(() => { const end = document.querySelector<HTMLElement>('.end')!; let y = 0; for (let el: HTMLElement | null = end; el; el = el.offsetParent as HTMLElement | null) y += el.offsetTop; scrollTo(0, y + end.offsetHeight - innerHeight - 40) })
  await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('#end .leg-in')!).opacity) === 1)
  assert.equal(await page.locator('.wall .face-code').innerText().then(text => text.replace(/\s+/g, ' ')), 'K7 4M9X')
  // The display's face lies on the display in the picture.
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('roomy')), true)
  const room = await page.evaluate(() => { const img = document.querySelector<HTMLImageElement>('.air-stills img[data-station="room"]')!; return [img.currentSrc, getComputedStyle(img).opacity] })
  assert.match(room[0]!, /flight-room-wide\./)
  assert.equal(room[1], '1')
  // The display takes about half of the window, the box stands beside it, and neither covers the other.
  const display = (await page.locator('.wall .screen').boundingBox())!, box = (await page.locator('#code-again').boundingBox())!
  assert.ok(display.width > 1440 * 0.45 && display.x + display.width < 1440 - 40, `the display is ${Math.round(display.width)} wide at ${Math.round(display.x)}`)
  assert.ok(box.x + box.width < display.x - 16, 'the box for the code runs under the display')
  const again = page.locator('#code-again-input')
  await again.pressSequentially('k74m9x', { delay: 20 })
  await arrived(page)
  assert.equal(new URL(page.url()).hash, '#code=K74M9X')
}, { context: { viewport: { width: 1440, height: 900 } } })

for (const [width, height] of [[320, 568], [360, 640], [390, 844], [768, 1024], [1024, 768], [1440, 900], [1920, 1080], [844, 390]] as const) {
  test(`at ${width} by ${height} nothing runs out of the window, and the first screen has the code, the sentence and the way on`, async ({ page, base }) => {
    await page.goto(base)
    await ready(page)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'the page is wider than the window')
    const box = (await field(page).boundingBox())!
    assert.ok(box.y > 40 && box.y + box.height < height, 'the box for the code is not on the first screen')
    const head = (await page.locator('h1').boundingBox())!
    assert.ok(head.y + head.height < height, 'the sentence is not on the first screen')
    if (height > 520) {
      const down = (await page.locator('.down-tip').boundingBox())!
      assert.ok(down.y + down.height < height, 'the way on is under the fold')
      const words = await page.locator('.hero-in > *').evaluateAll(all => Math.max(...all.map(el => el.getBoundingClientRect().bottom)))
      assert.ok(words < down.y - 30, `the words of the first screen reach the edge of the world: ${words} and ${down.y}`)
    }
    const length = await page.evaluate(() => document.documentElement.scrollHeight / innerHeight)
    if (width >= 1024) assert.ok(length < 16, `the page is ${length.toFixed(1)} windows long`)
    for (let y = 0; y < length * height; y += height * 0.5) {
      await page.evaluate(top => scrollTo(0, top), y)
      await page.waitForTimeout(30)
    }
    const out = await page.evaluate(() => [...document.querySelectorAll('main *')].filter(el => !el.closest('pre, .air, .arrive, .down, .way-cover, .screen, .wall') && el.getBoundingClientRect().width > 0 && (el.getBoundingClientRect().right > innerWidth + 1 || el.getBoundingClientRect().left < -1)).map(el => `${el.tagName}.${el.className}`))
    assert.deepEqual(out, [])
  }, { context: { viewport: { width, height } } })
}

test('every link and button of the page can be reached with the keyboard, in the order of the page', async ({ page, base }) => {
  await page.goto(base)
  await ready(page)
  const order: string[] = []
  for (let i = 0; i < 90; i++) {
    await page.keyboard.press('Tab')
    const now = await page.evaluate(() => { const el = document.activeElement as HTMLElement | null; return el && el !== document.body ? `${el.tagName} ${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40)}|${Math.round(el.getBoundingClientRect().top)}` : '' })
    if (!now) break
    order.push(now)
  }
  const names = order.map(entry => entry.split('|')[0]!)
  const at = (name: string): number => names.findIndex(entry => entry.includes(name))
  for (const name of ['Scroll down to learn more', 'Your screen', 'The camera', 'What is known, and by whom', 'A browser', 'With Docker', 'Licence']) assert.ok(at(name) >= 0, `the keyboard never reaches "${name}": ${names.join(' / ')}`)
  assert.ok(at('Scroll down') < at('Your screen') && at('The camera') < at('What is known') && at('What is known') < at('A browser') && at('A browser') < at('With Docker') && at('With Docker') < at('Licence'))
  // Whatever has the keyboard is in the window, and can be seen.
  for (const entry of order) { const top = Number(entry.split('|')[1]); assert.ok(top > -2 && top < 900, `${entry} has the keyboard and is not in the window`) }
  const seen = await page.evaluate(() => { let el = document.activeElement as HTMLElement | null, opacity = 1; for (; el; el = el.parentElement) opacity *= Number(getComputedStyle(el).opacity); return opacity })
  assert.ok(seen > 0.9, 'the last link has the keyboard and cannot be seen')
  // Less motion, so that the page is where the keyboard is at once and not on its way there.
}, { context: { viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' } })

test('the whole page under the policy of the service: every picture of the flight, and nothing from anywhere else', async ({ page, base, requests }) => {
  await page.goto(base)
  await ready(page)
  const length = await page.evaluate(() => document.documentElement.scrollHeight)
  for (let y = 0; y < length; y += 300) {
    await page.evaluate(top => scrollTo(0, top), y)
    await page.waitForTimeout(40)
  }
  await page.waitForLoadState('networkidle')
  for (const station of ['dawn', 'tops', 'cloud', 'coast', 'gold', 'rose', 'house', 'room']) assert.ok(requests.some(url => url.includes(`/assets/flight-${station}-tall.`)), `the picture of ${station} was never asked for`)
  assert.ok(!requests.some(url => /flight-\w+-wide\./.test(url)), 'a phone was sent the wide pictures')
  assert.ok(!requests.some(url => url.includes('/assets/sky.')), 'the old scene was asked for')
  assert.ok(requests.some(url => url.includes('home-night')), 'the last sky of the display that waits was never asked for')
  for (const href of await page.locator('a[href]').evaluateAll(links => links.map(link => link.getAttribute('href')!))) {
    assert.match(href, /^(\/|#|https:\/\/github\.com\/caelen-cater\/contrail(\/|$))/, `a link leads somewhere unexpected: ${href}`)
  }
  const ids = await page.locator('[id]').evaluateAll(all => all.map(el => el.id))
  assert.equal(new Set(ids).size, ids.length, 'two things on the page have the same name')
  assert.doesNotMatch(await page.evaluate(() => { const copy = document.body.cloneNode(true) as HTMLElement; for (const pre of copy.querySelectorAll('pre, code')) pre.remove(); return copy.textContent ?? '' }), /\brelay|\bpeer|pairing|\bsession|chromecast|\u2014/i)
})

test('where the living sky is asked for it flies under the policy of the service, and the display\'s face lies on the display in it', async ({ page, base, requests, trouble }) => {
  // A machine that tests has no graphics card, and the page would keep to its stills there: ?sky=least asks for the plainest living sky all the same.
  await page.goto(`${base}/?sky=least`)
  await ready(page)
  assert.ok(!requests.some(url => url.includes('/assets/living.')) || await page.evaluate(() => document.readyState === 'complete'), 'the sky was fetched before the page had loaded')
  await page.waitForFunction(() => (window as unknown as { flight: { stage: { live: boolean; said: string } } }).flight.stage.live, null, { timeout: 280_000 })
  assert.ok(requests.some(url => /\/assets\/living\.[^/]+\/sky\/index\.js$/.test(url)) && requests.some(url => url.endsWith('/sky/make/worker.js')), 'the sky and the maker of its land are two files of this site')
  // The first screen stays the page's own drawing: the sky is under it, unseen, and comes out of the dark on the way down.
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.air-sky')!).opacity), '0')
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.air-rim')!).visibility), 'visible')
  await page.evaluate(() => scrollTo(0, innerHeight * 0.8))
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.air-sky')!).opacity === '1')
  // The still of the place lies under the sky while it comes in, and is gone a moment later.
  await page.waitForFunction(() => ![...document.querySelectorAll<HTMLElement>('.air-stills img')].some(img => getComputedStyle(img).visibility === 'visible'), null, { timeout: 20_000 })
  // It draws on while nobody scrolls, so that wind, water and aircraft go on.
  const frames = (): Promise<number> => page.evaluate(() => (window as unknown as { flight: { stage: { frames: number } } }).flight.stage.frames)
  await page.waitForTimeout(600)
  const before = await frames()
  await page.waitForFunction(count => (window as unknown as { flight: { stage: { frames: number } } }).flight.stage.frames >= count + 3, before, { timeout: 60_000 })
  // In the room the face of the display is where the sky has drawn the display.
  await page.evaluate(() => { const end = document.querySelector<HTMLElement>('.end')!; let y = 0; for (let el: HTMLElement | null = end; el; el = el.offsetParent as HTMLElement | null) y += el.offsetTop; scrollTo(0, y + end.offsetHeight - innerHeight - 40) })
  await page.waitForFunction(() => document.documentElement.classList.contains('roomy'), null, { timeout: 150_000 })
  await page.waitForTimeout(800)
  const display = (await page.locator('.wall .screen').boundingBox())!, size = page.viewportSize()!
  assert.ok(display.width > size.width * 0.44 && display.width < size.width * 0.52 && display.x > size.width * 0.3 && display.x + display.width < size.width - 20, `the display is ${Math.round(display.width)} wide at ${Math.round(display.x)}`)
  assert.ok(Math.abs(display.width / display.height - 16 / 9) < 0.03, 'the display is no longer a display')
  assert.deepEqual(trouble, [])
  // The browser takes the graphics card away: the stills are the page at once, and the sky comes back when the card does.
  type Lose = { loseContext(): void; restoreContext(): void }
  await page.evaluate(() => { const gl = document.querySelector<HTMLCanvasElement>('.air-sky')!.getContext('webgl2')!; (window as unknown as { lose: Lose }).lose = gl.getExtension('WEBGL_lose_context') as Lose; (window as unknown as { lose: Lose }).lose.loseContext() })
  await page.waitForFunction(() => !(window as unknown as { flight: { stage: { live: boolean } } }).flight.stage.live && !document.documentElement.classList.contains('living') && [...document.querySelectorAll<HTMLElement>('.air-stills img')].some(img => getComputedStyle(img).visibility === 'visible' && Number(getComputedStyle(img).opacity) > 0.9), null, { timeout: 5000 })
  await page.evaluate(() => (window as unknown as { lose: Lose }).lose.restoreContext())
  await page.waitForFunction(() => (window as unknown as { flight: { stage: { live: boolean } } }).flight.stage.live, null, { timeout: 280_000 })
}, { context: { viewport: { width: 480, height: 270 } }, only: ['chromium'], allow: /context|WebGL/i })

test('the sky does not begin while a code is being typed', async ({ page, base, requests }) => {
  await page.goto(`${base}/?sky=least`)
  await ready(page)
  await field(page).click()
  for (const key of 'K74') { await page.keyboard.type(key); await page.waitForTimeout(700) }
  await page.waitForTimeout(3500)
  assert.ok(!requests.some(url => url.includes('/assets/living.')), 'the sky was fetched while the box held the beginning of a code')
  for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace')
  await page.waitForFunction(() => /fetching|starting|living/.test((window as unknown as { flight: { stage: { said: string } } }).flight.stage.said), null, { timeout: 15_000 })
}, { context: { viewport: { width: 480, height: 270 } }, only: ['chromium'] })

test('whoever asks for no living sky is given none, and nothing of it is fetched', async ({ page, base, requests }) => {
  await page.goto(`${base}/?sky=off`)
  await ready(page)
  await page.evaluate(() => scrollTo(0, innerHeight))
  await page.waitForLoadState('networkidle')
  await page.waitForTimeout(400)
  assert.equal(await page.evaluate(() => (window as unknown as { flight: { stage: { said: string } } }).flight.stage.said), 'waiting')
  assert.ok(!requests.some(url => url.includes('/assets/living.')))
  assert.equal(await page.locator('.air-sky').count(), 0)
})

test('nothing of the lower parts is fetched before the flight is near it', async ({ page, base, requests }) => {
  await page.goto(base)
  await ready(page)
  await page.waitForLoadState('networkidle')
  assert.ok(!requests.some(url => /flight-(coast|gold|rose|house|room)-/.test(url)), `pictures of the lower parts were fetched on the first screen: ${requests.filter(url => url.includes('flight-')).join(' ')}`)
  assert.ok(!requests.some(url => /home-(night|dusk|dawn)-/.test(url)), 'the skies of the display that waits were fetched on the first screen')
  assert.ok(!requests.some(url => url.includes('/assets/living.')), 'this computer draws in software, and the living sky was fetched all the same')
}, { context: { viewport: { width: 1440, height: 900 } } })

test('without scripts the page reads the same, and says how to go on', async ({ page, base, requests }) => {
  await page.goto(base)
  assert.equal(await field(page).isVisible(), true)
  assert.equal(await page.locator('noscript a[href="/send"]').count(), 1)
  assert.equal(await page.locator('#how .face-card').isVisible(), true)
  assert.equal(await page.locator('#how').isVisible(), true)
  assert.equal(await page.locator('.way-tall').isVisible(), true)
  assert.match((await page.locator('main').innerText()).replace(/\s+/g, ' '), /Only the two ends can see it\..*A display that waits shows the sky\..*Any browser sends today\..*Open, and yours to run\..*Somewhere a display is showing its code\./)
  assert.ok(requests.some(url => url.includes('home-evening')), 'the pictures are there without scripts')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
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
    await page.goto(`${base}/${slug}`)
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
