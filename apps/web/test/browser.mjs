// Runs the page in a real browser against the mock: `node test/browser.mjs [filter]`.
// It builds the page first and serves it with the strict policy a relay should send,
// so a script or style that needs more than that fails here.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const POLICY = [
  "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self'", "font-src 'self'", "img-src 'self' https: data: blob:", "media-src 'self' blob:",
  "connect-src 'self' https: wss:", "worker-src 'self'", "manifest-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ')
const TYPES = { '.wasm': 'application/wasm', '.txt': 'text/plain', '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.webp': 'image/webp' }
const LINK = '/c/mfrggzdfmztwq2lknnwg?r=contrail.sh'
const SECRET = '#k=3q2-7wAAAAAAAAAAAAAAAA'
const AT_ONCE = 3
const JARGON = /relay|pairing|\bpair\b|peer|webrtc|session|undefined|null|NaN/i

const root = fileURLToPath(new URL('..', import.meta.url))
const built = mkdtempSync(join(tmpdir(), 'contrail-web-'))
const build = (mode, out) => execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--mode', mode, '--outDir', out, '--emptyOutDir', '--logLevel', 'warn'], { cwd: root, stdio: 'inherit' })

const serve = folder => createServer((request, response) => {
  const path = new URL(request.url, 'http://x').pathname
  const file = extname(path) ? path : '/index.html'
  try {
    const body = readFileSync(join(built, folder, file))
    response.writeHead(200, { 'content-type': TYPES[extname(file)], 'content-security-policy': POLICY }).end(body)
  } catch {
    response.writeHead(404).end()
  }
})
const server = serve('mock')
/** The page as people get it, built once. */
let real
const forPeople = () => (real ??= (build('production', join(built, 'real')), join(built, 'real')))

const tests = []
const test = (name, run, options = {}) => tests.push({ name, run, options })
const scene = (page, name) => page.waitForSelector(`main[data-scene="${name}"]`, { timeout: 10_000 })
const link = (mock, pace = 0.2) => `${LINK}&mock=${mock}&pace=${pace}${SECRET}`
const known = (mock, pace = 0.2) => `/c/mfrggzdfmztwq2lknnwg?mock=${mock}&pace=${pace}`
const heading = page => page.locator('h1').innerText().then(text => text.replaceAll('\u00a0', ' '))
const button = (page, name) => page.getByRole('button', { name, exact: true })

test('one tap leads from the link to the display', async ({ page, open }) => {
  await open(link('first'))
  await button(page, 'Share this screen').click()
  await scene(page, 'approve')
  assert.equal(await heading(page), 'Say yes on Kitchen TV')
  await scene(page, 'mirror')
  assert.equal(await heading(page), 'Your window is on Kitchen TV')
  assert.equal(await page.title(), 'Sharing to Kitchen TV')
  await page.getByRole('status').getByText('Keep this page open').waitFor()
  assert.equal(new URL(page.url()).hash, '', 'the secret is still in the address bar')
  await page.waitForFunction(() => document.querySelector('.tv video')?.videoWidth > 0)
  await button(page, 'Stop sharing').click()
  await scene(page, 'ready')
})

test('works from the keyboard alone, number and all', async ({ page, open }) => {
  await open(link('number'))
  await button(page, 'Share this screen').waitFor()
  for (let at = 0; at < 5 && await page.evaluate(() => document.activeElement?.dataset.source) !== 'screen'; at++) await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await scene(page, 'number')
  await page.keyboard.type('12')
  await page.getByText('That is not the number').waitFor()
  await page.keyboard.type('47')
  await scene(page, 'mirror')
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H1')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await button(page, 'Resume').waitFor()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Enter')
  await scene(page, 'ready')
})

test('sends a typed code by itself when it is complete', async ({ page, open }) => {
  await open('/?mock=empty&pace=0.2')
  await page.waitForTimeout(150)
  assert.equal(await page.evaluate(() => document.activeElement.id), 'code')
  await page.keyboard.type('k74m9')
  assert.equal(await page.locator('#code').inputValue(), 'K7 4M9')
  await page.waitForTimeout(400)
  await scene(page, 'code')
  await page.keyboard.type('x')
  await scene(page, 'ready')
  await page.waitForSelector('.card h1')
  assert.match(await heading(page), /^Share to /)
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H1', 'the keyboard fell off the page when the display was found')
})

test('puts the keyboard on the heading when a known display is found, and after another try', async ({ page, open }) => {
  await open('/?mock=start&pace=0.2')
  await button(page, 'Kitchen TV').click()
  await page.waitForSelector('.card h1')
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H1')
  await open(link('offline'))
  await scene(page, 'trouble')
  await button(page, 'Try again').click()
  await scene(page, 'trouble')
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H1')
})

test('answers Enter on an empty box and on half a code', async ({ page, open }) => {
  await open('/?mock=empty&pace=0.2')
  await page.waitForTimeout(150)
  await page.locator('#code').focus()
  await page.keyboard.press('Enter')
  assert.equal(await page.locator('#code-message').innerText(), 'Type the code that the display shows.')
  await page.keyboard.type('k74m')
  assert.equal(await page.locator('#code-message').innerText(), '')
  await page.keyboard.press('Enter')
  assert.equal(await page.locator('#code-message').innerText(), 'That is not the whole code yet. It has two groups, and four characters in the second.')
  assert.equal(await page.evaluate(() => document.activeElement.id), 'code')
  await page.keyboard.type('9x')
  await scene(page, 'ready')
})

test('opens the keyboard of a phone wherever the question is tapped', async ({ page, open }) => {
  await open(link('number'))
  await button(page, 'Play a link').or(button(page, 'Share this screen')).first().waitFor()
  await page.locator('[data-source="link"]').tap()
  await page.locator('#address').fill('https://example.org/film.mp4')
  await page.keyboard.press('Enter')
  await scene(page, 'number')
  const box = page.locator('.ask-number')
  const focused = () => page.evaluate(() => document.activeElement?.className)
  const missed = await box.evaluate(input => {
    const { left, top, width, height } = input.getBoundingClientRect()
    const points = [0.1, 0.25, 0.5, 0.75, 0.9].flatMap(x => [0.1, 0.5, 0.9].map(y => [x, y]))
    return points.filter(([x, y]) => document.elementFromPoint(left + width * x, top + height * y) !== input)
  })
  assert.deepEqual(missed, [], 'something lies over the box')
  const { x, y, width, height } = await box.boundingBox()
  for (const [at, digit] of [[0.25, '4'], [0.75, '7']]) {
    await page.touchscreen.tap(x + width * at, y + height / 2)
    assert.equal(await focused(), 'ask-number')
    if (digit === '4') {
      // On the words of the question, which is where somebody taps who does not see a box.
      await page.locator('.ask-title').tap()
      assert.equal(await focused(), 'ask-number')
    }
    await page.keyboard.type(digit)
  }
  await scene(page, 'remote')
}, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

for (const [size, viewport] of Object.entries({ 'a phone': { width: 390, height: 844 }, 'a desk': { width: 1440, height: 900 } })) {
  test(`sets the longest code no wider than the picture of the display, on ${size}`, async ({ page, open }) => {
    await open('/?mock=unsure&pace=0.2')
    await settled(page)
    await page.locator('#code').focus()
    await page.keyboard.type('k74')
    const full = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('#code')).fontSize))
    await page.keyboard.press('Control+A')
    // The widest letters there are, in a code of the greatest length.
    await page.keyboard.type('mwmwmwmw')
    const found = await page.evaluate(() => {
      const field = document.querySelector('#code')
      const over = document.querySelector('.code-shadow')
      return {
        size: parseFloat(getComputedStyle(field).fontSize),
        same: getComputedStyle(over).fontSize === getComputedStyle(field).fontSize,
        scrolls: field.scrollWidth > field.clientWidth,
        spills: over.querySelector('.code-run').getBoundingClientRect().right - over.getBoundingClientRect().right,
      }
    })
    assert.ok(found.size < full, 'it is as large as a short one')
    assert.ok(found.size > full * 0.6, `it is set in ${found.size}px, which nobody can read`)
    assert.ok(found.same, 'the trail is set in another size than the letters')
    assert.ok(!found.scrolls && found.spills < 0.5, 'it does not fit')
  }, { viewport })
}

for (const written of ['K74M9X', 'k74m9x', 'k7-4m9x', 'K7%204M9X', 'K7+4M9X']) {
  test(`takes a code from the address: ${written}`, async ({ page, open }) => {
    await open(`/send?mock=empty&pace=0.2#code=${written}`)
    assert.equal(new URL(page.url()).hash, '', 'the code is still in the address')
    await scene(page, 'ready')
    assert.match(await heading(page), /^Share to /)
    // Neither the way back nor another start tries it again.
    await page.goBack()
    await scene(page, 'code')
    assert.equal(new URL(page.url()).hash, '')
    await page.reload()
    await page.waitForTimeout(600)
    await scene(page, 'code')
    assert.equal(await page.locator('#code').inputValue(), '')
  })
}

test('shows no box for a code that came with the address, only the way to the display', async ({ page, open }) => {
  await page.addInitScript(() => {
    window.seen = []
    const look = () => {
      const main = document.querySelector('main')
      if (!main) return
      const box = document.querySelector('#code')
      const style = box && getComputedStyle(box)
      window.seen.push({
        scene: main.dataset.scene, title: document.querySelector('h1')?.textContent, code: box?.value,
        finding: Boolean(document.querySelector('.is-finding')), caret: style?.caretColor, arrow: document.querySelector('.code-go')?.disabled === false,
        waiting: Boolean(document.querySelector('.code-caret')?.checkVisibility()), focused: document.activeElement === box,
      })
    }
    new MutationObserver(look).observe(document, { childList: true, subtree: true, attributes: true, characterData: true })
  })
  await open('/send?mock=empty&pace=1#code=K74M9X')
  await scene(page, 'ready')
  const seen = await page.evaluate(() => window.seen)
  const onTheWay = seen.filter(({ scene }) => scene === 'code')
  assert.ok(onTheWay.length > 0, 'the way to the display was never shown')
  for (const moment of onTheWay) {
    assert.deepEqual(
      { title: moment.title, code: moment.code, finding: moment.finding, arrow: moment.arrow, waiting: moment.waiting, focused: moment.focused },
      { title: 'Finding the display', code: 'K7 4M9X', finding: true, arrow: false, waiting: false, focused: false },
    )
    assert.match(moment.caret, /rgba\(0, 0, 0, 0\)/, 'the box shows a caret')
  }
  assert.match(await heading(page), /^Share to /)
})

test('goes from a scanned link straight to finding the display, and then to what can be shown', async ({ page, open }) => {
  await open(link('first', 3))
  assert.equal(new URL(page.url()).hash, '', 'the link is still in the address')
  assert.equal(await heading(page), 'Finding the display')
  assert.equal(await page.locator('#code').isVisible(), false)
  assert.equal(await page.locator('.card').count(), 0)
  await button(page, 'Share this screen').waitFor()
  assert.equal(await page.locator('#code').count(), 0)
  // The tab keeps the link, so the display is still there after a reload.
  await page.reload()
  await button(page, 'Share this screen').waitFor()
  assert.equal(new URL(page.url()).hash, '')
})

test('reads letters of full width as the letters they are', async ({ page, open }) => {
  await open('/?mock=empty&pace=0.2')
  await page.locator('#code').fill('\uff2b\uff17\u3000\uff14\uff4d\uff19\uff38')
  await scene(page, 'ready')
})

test('treats a code from the address as a typed one, also when it is wrong or not whole', async ({ page, open }) => {
  await open('/send?mock=unsure&pace=0.2#code=K74M9Q')
  await page.getByText('That code did not work').waitFor()
  assert.equal(await page.locator('#code').inputValue(), 'K7 4M9Q')
  await open('/send?mock=unsure&pace=0.2#code=RRR4M9X')
  await page.getByText('contrail.sh does not know this code').waitFor()
  assert.equal(await page.locator('#code').inputValue(), 'RRR 4M9X')
  await open('/send?mock=empty&pace=0.2#code=K74')
  await page.waitForTimeout(600)
  await scene(page, 'code')
  assert.equal(await page.locator('#code').inputValue(), 'K7 4')
  await page.keyboard.type('m9x')
  await scene(page, 'ready')
})

test('takes a code that comes to a page that is open', async ({ page, open }) => {
  await open('/send?mock=empty&pace=0.2')
  await scene(page, 'code')
  await page.evaluate(() => location.hash = '#code=K74M9X')
  await scene(page, 'ready')
})

test('does not send what may be half a code', async ({ page, open }) => {
  await open('/?mock=unsure&pace=0.2')
  await page.waitForTimeout(150)
  await page.keyboard.type('k74m9x')
  await page.waitForTimeout(700)
  await scene(page, 'code')
  await page.keyboard.press('Enter')
  await scene(page, 'ready')
})

test('explains characters that no code has, and mends one in the middle', async ({ page, open }) => {
  await open('/?mock=unsure&pace=0.2')
  await page.keyboard.type('kO')
  await page.getByText('No code has an O or a 0').waitFor()
  await page.keyboard.type('74m')
  assert.equal(await page.locator('#code-message').innerText(), '')
  for (let at = 0; at < 2; at++) await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Backspace')
  await page.keyboard.type('9')
  assert.equal(await page.locator('#code').inputValue(), 'K9 4M')
  assert.equal(await page.evaluate(() => document.querySelector('#code').selectionStart), 3)
})

test('takes a pasted code and a pasted link', async ({ page, context, open }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const paste = async text => {
    await page.evaluate(text => navigator.clipboard.writeText(text), text)
    await page.locator('#code').focus()
    await page.keyboard.press('Control+V')
  }
  await open('/?mock=unsure&pace=0.2')
  await paste(' k7-4m9x\n')
  await scene(page, 'ready')
  await open('/?mock=unsure&pace=0.2')
  await paste(`https://contrail.sh${LINK}${SECRET}`)
  await scene(page, 'ready')
  assert.match(page.url(), /\/c\/mfrggzdfmztwq2lknnwg/)
})

test('keeps a wrong code selected, and offers another site for an unknown one', async ({ page, open }) => {
  await open('/?mock=empty&pace=0.2')
  await page.waitForTimeout(150)
  await page.keyboard.type('rr4m9x')
  await page.getByText('contrail.sh does not know this code').waitFor()
  await button(page, 'The display names another site').click()
  assert.equal(await page.evaluate(() => document.activeElement.id), 'site')
  await page.locator('#code').focus()
  await page.locator('#code').selectText()
  await page.keyboard.type('k7 4m9q')
  await page.keyboard.press('Enter')
  await page.getByText('That code did not work').waitFor()
  assert.equal(await page.evaluate(() => { const field = document.activeElement; return field.value.slice(field.selectionStart, field.selectionEnd) }), 'K7 4M9Q')
})

test('is a remote for two people at once', async ({ page, open }) => {
  await open(known('busy', 0.3))
  await scene(page, 'remote')
  assert.equal(await heading(page), 'Sam is showing something on Kitchen TV')
  await button(page, 'Play').waitFor({ timeout: 6000 }) // Sam paused it.
  const seek = page.getByRole('slider', { name: 'Position' })
  await seek.focus()
  const before = Number(await seek.inputValue())
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(400)
  assert.equal(Number(await seek.inputValue()), before + 10)
  await button(page, 'Mute').click()
  await button(page, 'Switch the sound on').waitFor()
  await button(page, 'Pause').waitFor({ timeout: 6000 }) // Sam plays it on.
})

test('calls a screen a screen, whoever shares it', async ({ page, open }) => {
  await open(known('busy-screen', 0.3))
  await scene(page, 'remote')
  assert.equal(await page.locator('.tv-caption').innerText(), 'Sam’s screen')
  // It can be stopped from here, but only Sam can hold it.
  await button(page, 'Stop what Sam is showing').waitFor()
  assert.equal(await page.getByRole('button', { name: /^(Play|Pause)$/ }).count(), 0)
})

test('offers no app that nobody can install, unless there is no other way', async ({ page, open }) => {
  await open(link('first'))
  await page.waitForSelector('.card')
  await button(page, 'Change').waitFor()
  assert.equal(await page.getByText('Open in the app').isVisible(), false)
  await open(link('needs_app'))
  await scene(page, 'trouble')
  await button(page, 'Open in the app').waitFor()
})

test('offers the app on a phone where its links do not open it by themselves', async ({ page, open }) => {
  await open(link('open'))
  await page.waitForSelector('.card')
  assert.equal(await page.getByRole('link', { name: 'Open in the app' }).count(), 0)
  await open(`${LINK}&mock=open&pace=0.2&site=tv.example.org${SECRET}`)
  const inApp = page.getByRole('link', { name: 'Open in the app' })
  await inApp.waitFor()
  assert.match(await inApp.getAttribute('href'), /^contrail:\/\/c\/mfrggzdfmztwq2lknnwg\?r=contrail\.sh\b.*#k=/)
}, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

test('can be left while a display is looked for, once that takes a while', async ({ page, open }) => {
  await open(`${LINK}&mock=first&pace=8${SECRET}`)
  const cancel = page.locator('.leave')
  assert.equal(await cancel.evaluate(node => getComputedStyle(node).visibility), 'hidden')
  await page.waitForTimeout(1500)
  assert.equal(await cancel.evaluate(node => getComputedStyle(node).visibility), 'visible')
  await button(page, 'Cancel').click()
  await scene(page, 'code')
  assert.equal(new URL(page.url()).pathname, '/')
  assert.equal(await cancel.isVisible(), false)
  await page.waitForTimeout(4000)
  await scene(page, 'code')
})

test('lets go of a display that is gone for good', async ({ page, open }) => {
  await open(known('known-off', 0.2))
  await page.waitForFunction(() => /^Finding Kitchen.TV$/.test(document.querySelector('h1').textContent))
  assert.equal(await page.locator('footer').isVisible(), false)
  await scene(page, 'trouble')
  assert.equal(await heading(page), 'Kitchen TV is not online')
  await button(page, 'Try again').waitFor()
  await button(page, 'Use another display').waitFor()
  assert.equal(await page.getByText('Displays call this browser', { exact: false }).first().isVisible(), false)
  await button(page, 'Forget Kitchen TV').click()
  await scene(page, 'code')
  assert.equal(await page.locator('.known li').count(), 0)
})

test('says each thing once and whole to a screen reader, and nothing that is not so', async ({ page, open }) => {
  const heard = () => page.evaluate(() => window.heard.splice(0))
  await page.addInitScript(() => {
    window.heard = []
    addEventListener('focusin', ({ target }) => target.matches('h1') && window.heard.push(`# ${target.textContent.replaceAll('\u00a0', ' ')}`))
    new MutationObserver(changes => {
      for (const { target } of changes) if (target instanceof Element && target.matches('[role=status]')) window.heard.push(target.textContent.replaceAll('\u00a0', ' '))
    }).observe(document, { childList: true, subtree: true })
  })
  await open(link('number', 0.1))
  await button(page, 'Link: play a link').click()
  await page.keyboard.type('example.org/Harbour.mp4')
  await page.waitForTimeout(400)
  await heard()
  await page.keyboard.press('Enter')
  await scene(page, 'number')
  await page.waitForTimeout(400)
  // The focus goes to the box for the number, which has a name of its own.
  assert.deepEqual(await heard(), ['# Asking the display', 'Type the number Kitchen TV shows. Two digits, for Chrome on Mac. Your link comes up right after.'])

  await open(link('receiver', 0.3))
  await button(page, 'Link: play a link').click()
  await page.keyboard.type('example.org/Harbour.mp4')
  await page.keyboard.press('Enter')
  await scene(page, 'remote')
  await page.waitForTimeout(700)
  await heard()
  await scene(page, 'ready')
  await page.waitForTimeout(400)
  assert.deepEqual(await heard(), ['Someone stopped it on Kitchen TV. Share to Kitchen TV. Nothing is shown until you choose something.'])
})

test('needs no more than the cut of the typeface for a remote', async ({ page, open }) => {
  const fonts = []
  page.on('request', request => { if (request.url().endsWith('.woff2')) fonts.push(new URL(request.url()).pathname) })
  await open(known('playing'))
  await scene(page, 'remote')
  await button(page, 'Back 10 seconds').waitFor()
  await settled(page)
  await page.waitForLoadState('networkidle')
  assert.ok(fonts.length > 0 && fonts.every(path => /contrail-sans/.test(path)), `asked for ${fonts.join(', ')}`)
})

for (const [size, viewport, letters] of [['a phone with letters twice as large', { width: 390, height: 844 }, 200], ['a narrow phone with large letters', { width: 320, height: 568 }, 150], ['a small phone', { width: 360, height: 640 }, 100]]) {
  test(`keeps Stop and Pause on a line each and inside the card, on ${size}`, async ({ page, open }) => {
    await open(link('open'))
    await page.evaluate(letters => (document.documentElement.style.fontSize = `${letters}%`), letters)
    await page.locator('[data-source=camera]').click()
    await scene(page, 'mirror')
    await settled(page)
    const found = await page.evaluate(() => {
      const card = document.querySelector('.card').getBoundingClientRect()
      const line = parseFloat(getComputedStyle(document.querySelector('.pair button')).fontSize) * 1.2
      return {
        wide: document.documentElement.scrollWidth - innerWidth,
        buttons: [...document.querySelectorAll('.pair button')].map(node => {
          const box = node.getBoundingClientRect()
          return { name: node.textContent, out: Math.max(card.left - box.left, box.right - card.right), lines: Math.round(node.querySelector('span').getBoundingClientRect().height / line) }
        }),
      }
    })
    assert.ok(found.wide <= 0, `the page is ${found.wide} px too wide`)
    assert.deepEqual(found.buttons.map(({ name }) => name), ['Stop camera', 'Pause'])
    for (const { name, out, lines } of found.buttons) assert.ok(out <= 0 && lines === 1, `${name}: ${out} px out of the card, ${lines} lines`)
  }, { viewport, hasTouch: true, isMobile: true })
}

test('leaves a slider alone while a finger is on it', async ({ page, open }) => {
  await open(known('busy', 0.3))
  await scene(page, 'remote')
  const seek = page.getByRole('slider', { name: 'Position' })
  await button(page, 'Pause').waitFor()
  const box = await seek.boundingBox()
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2)
  await page.mouse.down()
  const held = Number(await seek.inputValue())
  await button(page, 'Play').waitFor({ timeout: 6000 }) // Sam's change comes in meanwhile.
  assert.equal(Number(await seek.inputValue()), held)
  assert.ok(held > 300 && held < 420)
  await page.mouse.up()
  await page.waitForTimeout(400)
  assert.equal(Number(await seek.inputValue()), held)
})

test('asks before the page closes only while it is the source', async ({ page, open }) => {
  const asked = []
  page.on('dialog', dialog => { asked.push(dialog.type()); void dialog.accept() })
  await open(link('open'))
  await button(page, 'Share this screen').click()
  await scene(page, 'mirror')
  await page.reload()
  assert.deepEqual(asked, ['beforeunload'])
  await open(known('playing'))
  await scene(page, 'remote')
  await page.mouse.click(5, 5)
  await page.reload()
  assert.deepEqual(asked, ['beforeunload'])
})

test('asks before the back button ends a share', async ({ page, open }) => {
  await open('/?mock=start&pace=0.2')
  await button(page, 'Kitchen TV').click()
  await scene(page, 'ready')
  await button(page, 'Share this screen').click()
  await scene(page, 'mirror')
  page.once('dialog', dialog => dialog.dismiss())
  await page.goBack()
  await page.waitForTimeout(200)
  await scene(page, 'mirror')
  page.once('dialog', dialog => dialog.accept())
  await page.goBack()
  await scene(page, 'code')
})

test('offers what a phone can do, and says why the screen is missing', async ({ page, open }) => {
  await open(link('phone'))
  await page.getByText('This browser does not let a page share the screen').waitFor()
  assert.equal(await button(page, 'Share this screen').count(), 0)
  const chooser = page.waitForEvent('filechooser')
  await button(page, 'Show a photo or video').click()
  await (await chooser).setFiles({ name: 'Harbour.mp4', mimeType: 'video/mp4', buffer: Buffer.from('x') })
  await scene(page, 'remote')
  assert.equal(await page.locator('.tv-caption').innerText(), 'Harbour')
  await page.getByText('Keep this page open').first().waitFor()
}, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

test('plays a link', async ({ page, open }) => {
  await open(known('known'))
  await button(page, 'Link: play a link').click()
  await page.keyboard.type('not an address')
  await page.keyboard.press('Enter')
  await page.getByText('That is not a web address').waitFor()
  await page.locator('#address').fill('example.org/Harbour_day.mp4')
  await page.keyboard.press('Enter')
  await scene(page, 'remote')
  assert.equal(await page.locator('.tv-caption').innerText(), 'Harbour day')
  await page.getByText('Playing on Kitchen TV').first().waitFor()
})

test('shows no flight to people who asked for less motion', async ({ page, open }) => {
  await page.addInitScript(() => new MutationObserver(() => { if (document.querySelector('.flight')) window.flew = true }).observe(document, { childList: true, subtree: true }))
  await open(link('open'))
  await button(page, 'Share this screen').click()
  await scene(page, 'mirror')
  await page.waitForTimeout(200)
  assert.equal(await page.evaluate(() => window.flew), undefined)
}, { reducedMotion: 'reduce' })

test('keeps links out of search engines, and the start page in', async ({ page, open }) => {
  await open(link('first'))
  assert.equal(await page.locator('meta[name=robots]').getAttribute('content'), 'noindex')
  await open('/?mock=empty')
  assert.equal(await page.locator('meta[name=robots]').count(), 0)
})

const LOOKS = [
  ['/?mock=empty', []], ['/?mock=start', []], [link('first'), []], [link('phone'), []], [link('http'), []], [known('links-only'), []],
  [known('busy'), ['remote']], [known('playing'), ['remote']], [link('offline'), ['trouble']], [link('number'), ['tap', 'number']], [link('first', 1), ['tap', 'approve']],
  [link('busy-late'), ['tap', 'replace']], [link('open'), ['tap', 'mirror']], [link('gone'), ['tap', 'mirror', 'dropped']], [link('gone'), ['play', 'away']], [known('known-off', 0.05), ['trouble']], [known('busy-screen'), ['remote']], [link('no_path'), ['tap', 'trouble']], [known('known'), ['link', 'address']],
  ['/?mock=long-names', []], [known('long-names'), ['remote']],
]
for (const [size, viewport] of Object.entries({ phone: { width: 390, height: 844 }, 'a small phone': { width: 320, height: 568 }, 'a laptop at 200%': { width: 640, height: 400 }, desk: { width: 1440, height: 900 } })) {
  for (const colorScheme of ['light', 'dark']) {
    test(`is readable, reachable and in plain words on ${size}, ${colorScheme}`, async ({ page, open }) => {
      for (const [address, steps] of LOOKS) {
        await open(address)
        await settled(page)
        for (const step of steps) {
          if (step === 'tap') await page.locator('[data-source=screen]').click()
          else if (step === 'link') await page.locator('[data-source=link]').click()
          else if (step === 'dropped') await page.getByText('The connection to Kitchen TV dropped').first().waitFor()
          else if (step === 'play') {
            await page.locator('[data-source=link]').click()
            await page.locator('#address').fill('example.org/film.mp4')
            await page.keyboard.press('Enter')
          }
          else await scene(page, step)
        }
        await settled(page)
        const found = await page.evaluate(inspect)
        assert.deepEqual(found.problems, [], address)
        assert.doesNotMatch(found.text, JARGON, address)
      }
    }, { viewport, colorScheme })
  }
}

// What stands on the sky has no plain ground under it, so it is measured on pictures: one with the letters and one
// without, and where the first is ink, the second says what is behind it. WCAG asks 4.5 of text and 3 of large text.
const ON_THE_SKY = '.stage :is(h1, h2, p, label, .text-button, .code-input)'

/** Every text on the sky that is in the window: what it says, and how it stands to what is behind its letters. */
async function onTheSky(page, bench, viewport) {
  const texts = await page.evaluate(selector => [...document.querySelectorAll(selector)]
    .filter(node => node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && (node.value ?? node.textContent).trim() && !node.closest('.known, .code-shadow'))
    .map((node, at) => {
      node.dataset.measured = String(at)
      const style = getComputedStyle(node)
      // The letters' own place and not the whole line's: further along a line, a white trail in the sky would count as ink.
      const letters = document.createRange()
      letters.selectNodeContents(node)
      const box = node.matches('input') ? node.getBoundingClientRect() : letters.getBoundingClientRect()
      const px = parseFloat(style.fontSize)
      return {
        at, text: (node.value ?? node.textContent).trim().slice(0, 30), ink: style.color.match(/[\d.]+/g).slice(0, 3).map(Number),
        large: px >= 24 || (px >= 18.66 && Number(style.fontWeight) >= 700),
        clip: { x: Math.max(0, Math.floor(box.x)), y: Math.max(0, Math.floor(box.y)), width: Math.ceil(Math.min(box.width, innerWidth - box.x)), height: Math.ceil(box.height) },
      }
    }), ON_THE_SKY)
  const found = []
  for (const text of texts) {
    if (text.clip.y + text.clip.height > viewport.height || text.clip.width < 2) continue
    const hide = on => page.evaluate(([at, on]) => {
      const node = document.querySelector(`[data-measured="${at}"]`)
      node.style.webkitTextFillColor = on ? 'transparent' : ''
      // The box for the code has its trail in a layer of its own, and the two go together.
      if (node.matches('input')) for (const part of [node, document.querySelector('.code-shadow')]) part.style.visibility = on ? 'hidden' : ''
      node.style.textDecorationColor = on ? 'transparent' : ''
    }, [text.at, on])
    const withInk = await page.screenshot({ clip: text.clip })
    await hide(true)
    const without = await page.screenshot({ clip: text.clip })
    await hide(false)
    const stands = await bench.evaluate(compare, [withInk.toString('base64'), without.toString('base64'), text.ink])
    if (stands) found.push({ ...text, ...stands })
  }
  return found
}

const SIZES_OF_THE_SKY = {
  phone: { width: 390, height: 844 }, desk: { width: 1440, height: 900 }, 'small phone': { width: 320, height: 568 },
  'phone on its side': { width: 844, height: 390 }, 'laptop at 200%': { width: 640, height: 400 },
}
for (const [size, viewport] of Object.entries(SIZES_OF_THE_SKY)) {
  test(`can be read on every sky, on a ${size}`, async ({ page, open, bench }) => {
    for (const sky of ['dawn', 'day', 'gold', 'dusk', 'night']) {
      const unknown = async () => {
        await page.waitForTimeout(150)
        await page.locator('#code').fill('RR4M9X')
        await page.getByText('does not know this code').waitFor()
      }
      const places = [
        [`/send?mock=start&sky=${sky}`, async () => { await page.locator('#code').fill('K74M') }],
        [`/send?mock=empty&pace=0.2&sky=${sky}`, unknown],
        [`/send?mock=empty&pace=0.2&sky=${sky}`, async () => {
          await unknown()
          await button(page, 'The display names another site').click()
          await page.locator('#site').blur()
        }],
        [`/send?mock=empty&pace=40&sky=${sky}#code=K74M9X`, () => page.waitForSelector('.is-finding')],
      ]
      for (const [address, arrive] of places) {
        await open(address)
        await arrive()
        await settled(page)
        await page.waitForFunction(() => document.documentElement.classList.contains('has-sky'))
        await page.waitForLoadState('networkidle')
        const texts = await onTheSky(page, bench, viewport)
        assert.ok(texts.length >= 3, `${address} has nothing on the sky`)
        for (const { text, large, low } of texts) assert.ok(low >= (large ? 3 : 4.5), `${sky}, ${address}: "${text}" stands at ${low.toFixed(2)} to its sky`)
      }
    }
  }, { viewport })
}

// The live sky comes over the still one where a graphics card can paint it, with clouds that the pictures do not
// have. Its hours are those of the clock, so the clock is set: the turns of the day, and the middle of each sky.
// A cloud may drift under a word, so the middle of each text has to stand at 4.5 and its faintest twentieth at 3.
// The processor draws it here, which takes a minute for a sky: so its own clock is held, and one is drawn for each hour.
const HOURS_OF_THE_LIVE_SKY = { dawn: [7.75], gold: [9.7, 15.3], day: [12.25], dusk: [16.25], night: [22] }
for (const [size, viewport] of Object.entries({ phone: { width: 390, height: 844 }, desk: { width: 1280, height: 800 } })) {
  for (const [sky, hours] of Object.entries(HOURS_OF_THE_LIVE_SKY)) {
    test(`can be read on the live sky of the ${sky}, on a ${size}`, async ({ page, origin, bench }) => {
      for (const hour of hours) {
        await page.clock.setSystemTime(new Date(Date.UTC(2026, 11, 28) + hour * 3_600_000))
        await page.goto('about:blank')
        await page.goto(`${origin}/send?mock=start&live=1&t=40`)
        await page.waitForSelector('.sky-live.on', { timeout: 400_000 })
        await settled(page)
        // The live sky fades in over the picture.
        await page.waitForTimeout(1800)
        assert.equal(await page.evaluate(() => document.documentElement.dataset.sky), sky, `at ${hour}`)
        const texts = await onTheSky(page, bench, viewport)
        assert.ok(texts.length >= 4, `at ${hour} there is nothing on the sky`)
        for (const { text, large, low, middle } of texts) {
          assert.ok(middle >= (large ? 3 : 4.5) && low >= 3, `${sky} at ${hour}: "${text}" stands at ${middle.toFixed(2)} to its sky, and its faintest part at ${low.toFixed(2)}`)
        }
      }
    }, { viewport, timezoneId: 'Europe/London' })
  }
}

test('changes the sky and its ink with the hours, on a page that stays open', async ({ page, origin }) => {
  const at = async (hour, minute) => {
    await page.clock.setSystemTime(new Date(Date.UTC(2026, 11, 28, hour, minute)))
    // The page looks at the clock once a minute.
    await page.clock.runFor(61_000)
    return page.evaluate(() => ({ ...document.documentElement.dataset, top: document.querySelector('meta[name="theme-color"]').content }))
  }
  await page.clock.install({ time: new Date(Date.UTC(2026, 11, 28, 15, 10)) })
  await page.goto(`${origin}/send?mock=start&live=0`)
  await scene(page, 'code')
  assert.deepEqual(await at(15, 10), { sky: 'gold', code: 'dark', foot: 'dark', top: '#3f70a9' })
  assert.deepEqual(await at(19, 30), { sky: 'night', code: 'light', foot: 'light', top: '#0b1022' })
  assert.deepEqual(await at(6, 0), { sky: 'night', code: 'light', foot: 'light', top: '#0b1022' })
  assert.deepEqual(await at(11, 30), { sky: 'day', code: 'light', foot: 'dark', top: '#2161b8' })
  assert.match(await page.evaluate(() => getComputedStyle(document.querySelector('.sky')).backgroundImage), /sky-day-/)
}, { timezoneId: 'Europe/London' })

test('sets known displays off from the night sky in the dark scheme', async ({ page, open, bench }) => {
  await open('/send?mock=start&sky=night')
  await settled(page)
  await page.waitForFunction(() => document.documentElement.classList.contains('has-sky'))
  await page.waitForLoadState('networkidle')
  const slips = await page.evaluate(() => [...document.querySelectorAll('.known button')].map(node => {
    const box = node.getBoundingClientRect()
    return { x: Math.round(box.x + box.width / 2 - 20), top: box.y, bottom: box.bottom, ink: getComputedStyle(node).color.match(/[\d.]+/g).slice(0, 3).map(Number) }
  }))
  assert.equal(slips.length, 3)
  for (const { x, top, bottom, ink } of slips) {
    // A strip from above the slip to its middle: the sky, the edge, the fill.
    const strip = await page.screenshot({ clip: { x, y: Math.floor(top) - 6, width: 40, height: Math.ceil((bottom - top) / 2) + 6 } })
    const { sky, edge, fill, text } = await bench.evaluate(async ([data, ink]) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')
      context.drawImage(bitmap, 0, 0)
      const light = (...rgb) => rgb.map(c => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).reduce((sum, c, at) => sum + c * [0.2126, 0.7152, 0.0722][at], 0)
      const row = y => { const d = context.getImageData(0, y, bitmap.width, 1).data; let sum = 0; for (let p = 0; p < d.length; p += 4) sum += light(d[p], d[p + 1], d[p + 2]); return sum / bitmap.width }
      const rows = Array.from({ length: bitmap.height }, (_, y) => row(y))
      const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
      return { sky: rows[1], edge: Math.max(...rows.slice(4, 9)), fill: rows[13], text: ratio(light(...ink), rows[13]) }
    }, [strip.toString('base64'), slips[0].ink])
    const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
    assert.ok(ratio(edge, sky) >= 1.5, `the edge of a slip stands at ${ratio(edge, sky).toFixed(2)} to the night sky`)
    assert.ok(ratio(fill, sky) >= 1.15, `the fill of a slip stands at ${ratio(fill, sky).toFixed(2)} to the night sky`)
    assert.ok(text >= 7, `the name on a slip stands at ${text.toFixed(2)} to it`)
  }
}, { viewport: { width: 390, height: 844 }, colorScheme: 'dark' })

for (const colorScheme of ['light', 'dark']) {
  test(`says at the top of the page that it needs scripts, in the ${colorScheme} scheme`, async ({ page, origin }) => {
    await page.goto(`${origin}/send`)
    const found = await page.evaluate(() => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d')
      const light = colour => {
        canvas.fillStyle = colour
        canvas.fillRect(0, 0, 1, 1)
        return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3).map(c => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).reduce((sum, c, at) => sum + c * [0.2126, 0.7152, 0.0722][at], 0)
      }
      const sentence = document.querySelector('noscript')
      const [ink, ground] = [light(getComputedStyle(sentence).color), light(getComputedStyle(document.documentElement).backgroundColor)]
      return { text: sentence.innerText, bottom: sentence.getBoundingClientRect().bottom, ratio: (Math.max(ink, ground) + 0.05) / (Math.min(ink, ground) + 0.05) }
    })
    assert.match(found.text, /needs JavaScript/)
    assert.ok(found.bottom > 0 && found.bottom < 400, `the sentence ends at ${found.bottom}`)
    assert.ok(found.ratio >= 4.5, `the sentence stands at ${found.ratio.toFixed(2)} to the page`)
  }, { javaScriptEnabled: false, colorScheme })
}

/** Runs in a page of its own. How the letters' pixels stand to what is behind them: all but the faintest twentieth, and the middle. */
async function compare([withInk, without, ink]) {
  const read = async data => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')
    context.drawImage(bitmap, 0, 0)
    return context.getImageData(0, 0, bitmap.width, bitmap.height).data
  }
  const light = (...rgb) => rgb.map(c => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).reduce((sum, c, at) => sum + c * [0.2126, 0.7152, 0.0722][at], 0)
  const [one, two] = [await read(withInk), await read(without)]
  const ratios = []
  for (let p = 0; p < one.length; p += 4) {
    if (Math.abs(one[p] - ink[0]) + Math.abs(one[p + 1] - ink[1]) + Math.abs(one[p + 2] - ink[2]) >= 24) continue
    const [a, b] = [light(...ink), light(two[p], two[p + 1], two[p + 2])]
    ratios.push((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05))
  }
  ratios.sort((x, y) => x - y)
  return ratios.length ? { low: ratios[Math.floor(ratios.length * 0.05)], middle: ratios[ratios.length >> 1] } : null
}

/** Waits until fonts are there and everything that moves for a moment has arrived. */
const settled = page => page.evaluate(async () => {
  // The page names its typeface only once the part that connects is in.
  while (!document.documentElement.classList.contains('has-type')) await new Promise(resolve => setTimeout(resolve, 20))
  await document.fonts.ready
  await new Promise(resolve => setTimeout(resolve, 120))
  const brief = document.getAnimations().filter(({ effect }) => effect.getComputedTiming().endTime < 2000)
  await Promise.allSettled(brief.map(({ finished }) => finished))
})

/** Runs in the page. */
function inspect() {
  const problems = []
  const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })
  const rgba = colour => {
    canvas.clearRect(0, 0, 1, 1)
    canvas.fillStyle = colour
    canvas.fillRect(0, 0, 1, 1)
    return [...canvas.getImageData(0, 0, 1, 1).data]
  }
  const light = ([r, g, b]) => [r, g, b].map(c => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).reduce((sum, c, at) => sum + c * [0.2126, 0.7152, 0.0722][at], 0)
  const behind = node => {
    for (let at = node; at && at !== document.body; at = at.parentElement) {
      const colour = rgba(getComputedStyle(at).backgroundColor)
      if (colour[3] > 250) return colour
      // A tint over the paper: what is seen is the two together.
      if (colour[3] > 0 && at.closest('.card') && at !== at.closest('.card')) {
        const paper = rgba(getComputedStyle(at.closest('.card')).backgroundColor)
        return colour.slice(0, 3).map((c, i) => Math.round(c * colour[3] / 255 + paper[i] * (1 - colour[3] / 255)))
      }
    }
    // On the sky. What can be read there is measured on pictures of it, in the test of every sky.
    return null
  }
  const seen = node => node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !node.closest('.for-screen-readers')
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode.parentElement
    if (!walker.currentNode.textContent.trim() || !seen(node) || node.closest('noscript')) continue
    const style = getComputedStyle(node)
    const ground = behind(node)
    if (!ground) continue
    const [a, b] = [light(rgba(style.color)), light(ground)]
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
    const large = parseFloat(style.fontSize) >= 24 || (parseFloat(style.fontSize) >= 18.66 && Number(style.fontWeight) >= 700)
    if (ratio < (large ? 3 : 4.5)) problems.push(`contrast ${ratio.toFixed(2)}: ${node.textContent}`)
  }
  for (const node of document.querySelectorAll('button, a, input')) {
    if (!seen(node)) continue
    const box = node.getBoundingClientRect()
    if (box.height < 43.5 || box.width < 43.5) problems.push(`target ${Math.round(box.width)}x${Math.round(box.height)}: ${node.outerHTML.slice(0, 80)}`)
    if (box.left < -0.5 || box.right > innerWidth + 0.5) problems.push(`off the side: ${node.outerHTML.slice(0, 80)}`)
    const name = node.getAttribute('aria-label') || document.getElementById(node.getAttribute('aria-labelledby'))?.textContent.trim() || node.textContent.trim() || [...(node.labels ?? [])].map(label => label.textContent).join('')
    if (!name) problems.push(`no name: ${node.outerHTML.slice(0, 80)}`)
  }
  if (document.documentElement.scrollWidth > innerWidth) problems.push(`scrolls sideways by ${document.documentElement.scrollWidth - innerWidth}`)
  if (document.querySelectorAll('h1').length !== 1) problems.push('needs one h1')
  return { problems, text: document.body.innerText + document.title }
}

test('asks again for the part that connects when it did not come', async ({ page }) => {
  forPeople()
  const people = serve('real')
  await new Promise(resolve => people.listen(0, '127.0.0.1', resolve))
  try {
    let asked = 0
    let comes = false
    await page.route('**/assets/client-*.js', route => {
      asked++
      return comes ? route.continue() : route.abort()
    })
    await page.goto(`http://127.0.0.1:${people.address().port}/send`)
    await scene(page, 'code')
    await page.locator('#code').fill('K74M9X')
    await page.keyboard.press('Enter')
    await page.getByText('Part of this page did not load').waitFor()
    comes = true
    await page.locator('#code').focus()
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => !/did not load/.test(document.querySelector('#code-message').textContent))
    assert.ok(asked >= 2, `the file was asked for ${asked} time`)
  } finally {
    people.close()
  }
}, { complains: true })

test('leaves the mock out of the build for people', () => {
  const out = forPeople()
  const scripts = readdirSync(join(out, 'assets')).filter(name => name.endsWith('.js'))
  for (const name of scripts) assert.doesNotMatch(readFileSync(join(out, 'assets', name), 'utf8'), /Big Buck Bunny|createMock/)
  const html = readFileSync(join(out, 'index.html'), 'utf8')
  assert.doesNotMatch(html, /(?:src|href)="(?!\/|https)/, 'every address has to be absolute')
  assert.doesNotMatch(html, /<style|<script(?![^>]*src=)/, 'nothing may be inline')
})

let failed = 0
let bench
const filter = new RegExp(process.argv[2] ?? '.', 'i')
try {
  build('mock', join(built, 'mock'))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const browser = await chromium.launch()
  bench = await browser.newPage()
  const waiting = tests.filter(({ name }) => filter.test(name))
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let next; (next = waiting.shift());) await attempt(browser, origin, next)
  }))
  await browser.close()
} finally {
  server.close()
  rmSync(built, { recursive: true, force: true })
}
process.exitCode = failed ? 1 : 0

async function attempt(browser, origin, { name, run, options }) {
  const { complains, ...asked } = options
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...asked })
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  const complaints = []
  page.on('pageerror', error => complaints.push(error.message))
  page.on('console', message => message.type() === 'error' && complaints.push(message.text()))
  const open = async path => {
    await page.goto('about:blank')
    await page.goto(origin + path)
    await page.waitForSelector('main[data-scene]')
  }
  const started = performance.now()
  try {
    await run({ page, context, open, bench, origin })
    if (!options.complains) assert.deepEqual(complaints, [])
    console.log(`ok    ${name} (${Math.round(performance.now() - started)} ms)`)
  } catch (error) {
    failed++
    console.log(`FAIL  ${name}\n${String(error.stack).split('\n').slice(0, 14).join('\n')}`)
  }
  await context.close()
}
