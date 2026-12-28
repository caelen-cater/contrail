// Runs the button in real browsers against the make-believe display: `node test/browser.mjs [filter]`.
// BROWSER=firefox or webkit picks another one. `--pictures <folder>` keeps a picture of every look.
// It uses the package in dist/, under a policy as strict as a page can have.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as playwright from 'playwright'

const NAME = process.env.BROWSER ?? 'chromium'
const policy = (scripts = "'self' 'wasm-unsafe-eval'") => [
  "default-src 'none'", `script-src ${scripts}`, "style-src 'self'", "img-src 'self'", "font-src 'self'", "media-src 'self'", "connect-src 'self' https: wss: " + address(near),
  "base-uri 'none'", "form-action 'none'", "require-trusted-types-for 'script'",
].join('; ')
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.webm': 'video/webm' }
const JARGON = /relay|pairing|\bpair\b|peer|webrtc|session|undefined|null|NaN/i

const address = server => `http://127.0.0.1:${server.address().port}`
/** Something on the same network as a page from the internet. */
const near = createServer((_, response) => response.writeHead(200, { 'access-control-allow-origin': '*' }).end('{}'))

const root = fileURLToPath(new URL('..', import.meta.url))
const args = process.argv.slice(2)
const at = args.indexOf('--pictures')
const pictures = at === -1 ? null : args.splice(at, 2)[1]
if (!existsSync(join(root, 'dist/button.js'))) throw new Error('Run node scripts/build.mjs first.')

const folder = mkdtempSync(join(tmpdir(), 'contrail-button-'))
const FILM = 40
execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=10', '-t', String(FILM), '-c:v', 'libvpx', '-g', '10', '-b:v', '200k', join(folder, 'film.webm')])

const page = ({ tag, script, style = '' }) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Harbour</title>
<link rel="stylesheet" href="/page.css?${encodeURIComponent(style)}"><main>${tag}</main><script type="module" src="/page.js?${encodeURIComponent(script)}"></script></html>`
const STYLE = `@font-face { font-family: "Mona Sans"; src: url(/mona-sans.woff2); font-weight: 200 900; font-stretch: 75% 125%; }
:root { color-scheme: light dark; } body { margin: 0; padding: 28px; background: light-dark(#eaf1f5, #0c1826); color: light-dark(#0c1826, #f2f7fa); } video { display: block; width: 320px; }`
const SCRIPT = `import { ContrailButton } from '/dist/button.js'
import { MockContrail, scenario } from '/dist/mock.js'
const query = new URLSearchParams(location.search)
const client = query.has('mock') ? new MockContrail(scenario(query.get('mock')), Number(query.get('pace') ?? 0.2)) : null
window.heard = []
for (const button of document.querySelectorAll('contrail-button')) {
  if (client) button.contrail = client
  for (const type of ['open', 'close', 'statechange', 'cast', 'status', 'end', 'failure']) button.addEventListener(type, ({ detail }) => window.heard.push({ type, detail: detail?.state ?? detail?.reason ?? detail?.media?.url }))
}
window.ready = ContrailButton
`
let served = {}
const server = createServer((request, response) => {
  const { pathname, search } = new URL(request.url, 'http://x')
  const send = (body, type, more = {}) => response.writeHead(200, { 'content-type': type, 'content-security-policy': policy(), ...more }).end(body)
  const extra = decodeURIComponent(search.slice(1))
  if (pathname === '/page.js') return send(SCRIPT + extra, TYPES['.js'])
  if (pathname === '/page.css') return send(STYLE + extra, TYPES['.css'])
  if (served[pathname]) return send(page(served[pathname]), TYPES['.html'], { 'content-security-policy': policy(served[pathname].scripts) })
  const file = pathname === '/mona-sans.woff2' ? join(root, '../../design/fonts/mona-sans.woff2') : pathname === '/film.webm' ? join(folder, 'film.webm') : pathname.startsWith('/dist/') ? join(root, pathname) : null
  if (!file || !existsSync(file)) return response.writeHead(pathname === '/favicon.ico' ? 204 : 404).end()
  const range = /bytes=(\d+)-(\d*)/.exec(request.headers.range ?? '')
  if (!range) return send(readFileSync(file), TYPES[extname(file)], { 'accept-ranges': 'bytes' })
  const { size } = statSync(file)
  const [from, to] = [Number(range[1]), range[2] ? Number(range[2]) : size - 1]
  response.writeHead(206, { 'content-type': TYPES[extname(file)], 'accept-ranges': 'bytes', 'content-range': `bytes ${from}-${to}/${size}` }).end(readFileSync(file).subarray(from, to + 1))
})

const PLAIN = '<contrail-button src="/film.webm" title="Harbour at first light"></contrail-button>'
const tests = []
const test = (name, run, options = {}) => tests.push({ name, run, options })
const opener = page => page.locator('contrail-button').first().locator('[part=button]')
const button = (page, name) => page.locator('contrail-button').getByRole('button', { name, exact: true })
const heading = page => page.locator('contrail-button [part=heading]').first().innerText().then(text => text.replaceAll('\u00a0', ' '))
const state = (page, wanted) => page.waitForSelector(`contrail-button[state="${wanted}"]`)
const heard = (page, type) => page.evaluate(type => window.heard.filter(event => event.type === type).map(({ detail }) => detail), type)
const within = page => page.evaluate(() => {
  let node = document.activeElement
  while (node?.shadowRoot?.activeElement) node = node.shadowRoot.activeElement
  return node?.getAttribute('part') ?? node?.id ?? node?.tagName
})
/** Picks the display that knows this browser, and waits until the film is on it. */
async function playing(page) {
  await opener(page).click()
  await button(page, 'Kitchen TV').click()
  await state(page, 'casting')
  await button(page, 'Pause').waitFor()
}

test('puts a film on a display from the keyboard alone, and tells the page about it', async ({ page, open }) => {
  await open(PLAIN, 'mock=number')
  await page.keyboard.press('Tab')
  assert.equal(await within(page), 'button')
  await page.keyboard.press('Enter')
  assert.equal(await within(page), 'code')
  assert.equal(await opener(page).getAttribute('aria-expanded'), 'true')
  await page.keyboard.type('k74m9x')
  await state(page, 'waiting')
  assert.equal(await heading(page), 'Type the number Kitchen TV shows')
  await page.waitForTimeout(50)
  assert.equal(await within(page), 'number')
  await page.keyboard.type('12')
  await page.getByText('That is not the number').waitFor()
  await page.keyboard.type('47')
  await state(page, 'casting')
  assert.equal(await heading(page), 'Harbour at first light')
  assert.match(await page.getByRole('status').innerText(), /Playing on Kitchen TV|Loading on Kitchen TV/)
  await button(page, 'Pause').press('Enter')
  await button(page, 'Play').waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await within(page), 'button')
  assert.match(await opener(page).innerText(), /Paused on Kitchen TV/)
  await page.keyboard.press('Enter')
  await button(page, 'Stop').press('Enter')
  await state(page, 'idle')
  assert.deepEqual(await heard(page, 'statechange'), ['connecting', 'waiting', 'connecting', 'casting', 'idle'])
  assert.deepEqual([await heard(page, 'cast'), await heard(page, 'end')], [[new URL('/film.webm', page.url()).href], ['done']])
  assert.deepEqual([(await heard(page, 'open')).length, (await heard(page, 'close')).length], [2, 1])
})

test('keeps what is typed in it from the shortcuts of the page', async ({ page, open }) => {
  // As players do it: every key counts, except in a box to type in and Space on a button.
  await open(`${PLAIN}<input id="other"><button id="next">Next</button>`, 'mock=first&pace=1', `
    window.pressed = []
    for (const type of ['keydown', 'keypress', 'keyup']) window.addEventListener(type, ({ target, key }) => {
      if (!target.closest('input') && !(key === ' ' && target.closest('button'))) window.pressed.push(type + ' ' + key)
    })`)
  const pressed = () => page.evaluate(() => window.pressed.splice(0))
  await opener(page).focus()
  await page.keyboard.press('Space')
  await page.waitForTimeout(50)
  assert.equal(await within(page), 'code')
  await page.keyboard.type('k74m9')
  await page.keyboard.press('ArrowLeft')
  assert.deepEqual(await pressed(), [])
  assert.equal(await page.locator('contrail-button [part=code]').inputValue(), 'K7 4M9')
  await page.keyboard.press('Tab')
  assert.deepEqual(await pressed(), ['keydown Tab', 'keyup Tab'])
  await page.keyboard.press('Shift+Tab')
  await pressed()
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('contrail-button [part=panel]').isVisible(), false)
  assert.deepEqual(await pressed(), ['keydown Escape', 'keyup Escape'])
  await page.keyboard.press('k')
  assert.deepEqual(await pressed(), ['keydown k', 'keypress k', 'keyup k'], 'the page has lost its shortcuts')
})

test('leaves the page as it was until something happens', async ({ page, open }) => {
  // Whoever renders pages on a server compares the two.
  await open(PLAIN, 'mock=known')
  assert.equal(await page.evaluate(() => document.querySelector('contrail-button').outerHTML), PLAIN)
  await opener(page).click()
  await page.keyboard.press('Escape')
  assert.equal(await page.evaluate(() => document.querySelector('contrail-button').outerHTML), PLAIN)
  await playing(page)
  await button(page, 'Stop').click()
  await state(page, 'idle')
})

test('looks codes up where the relay attribute says, also when that changes', async ({ page, open, complaints }) => {
  await page.route(url => /example/.test(url.hostname), route => route.abort())
  await open(PLAIN.replace('<contrail-button', '<contrail-button relay="https://one.example.org"'), '')
  const relay = () => page.evaluate(() => document.querySelector('contrail-button').contrail.relay)
  const change = to => page.evaluate(to => { document.querySelector('contrail-button').relay = to }, to)
  assert.equal(await relay(), 'https://one.example.org')
  await opener(page).click()
  await page.locator('[part=body]').getByText('The display shows it next to one.example.org.').waitFor()
  await change('two.example.org')
  await page.locator('[part=body]').getByText('The display shows it next to two.example.org.').waitFor()
  assert.equal(await within(page), 'code')
  await page.keyboard.type('k74m9x')
  await page.keyboard.press('Enter')
  await page.getByText('No connection to two.example.org').waitFor()
  await page.keyboard.press('Escape')
  await page.route('https://down.example.org/**', route => route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '' }))
  await change('down.example.org')
  await opener(page).click()
  await page.keyboard.type('k74m9x')
  await page.keyboard.press('Enter')
  await page.getByText('down.example.org is out of order').waitFor()
  // A link names a relay of its own, and that one is asked.
  await page.route('https://closed.example.org/**', route => route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '' }))
  await page.locator('[part=code]').fill('https://closed.example.org/c/mfrggzdfmztwq2lknnwg?r=closed.example.org#k=3q2-7wAAAAAAAAAAAAAAAA')
  await page.getByText('closed.example.org is out of order').waitFor({ timeout: 5000 })
  await page.keyboard.press('Escape')
  await change('three.example.org')
  assert.equal(await relay(), 'three.example.org')
  // One that the page has made itself is the page's business.
  assert.equal(await page.evaluate(() => {
    const button = document.querySelector('contrail-button')
    button.contrail = Object.create(button.contrail, { relay: { value: 'mine' } })
    button.relay = 'four.example.org'
    return button.contrail.relay
  }), 'mine')
  complaints.length = 0
})

test('is a remote control that follows whoever else has one', async ({ page, open }) => {
  await open(PLAIN, 'mock=known')
  await playing(page)
  const seek = page.locator('contrail-button').getByRole('slider', { name: 'Position' })
  await seek.focus()
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(() => document.querySelector('contrail-button').session.position > 9000)
  assert.ok(Math.abs(Number(await seek.inputValue()) - 10) <= 1)
  await button(page, 'Forward 10 seconds').click()
  await page.waitForFunction(() => document.querySelector('contrail-button').session.position > 19_000)
  await button(page, 'Mute').click()
  await button(page, 'Switch the sound on').waitFor()
  const volume = page.locator('contrail-button').getByRole('slider', { name: 'Volume' })
  assert.equal(await volume.getAttribute('aria-valuetext'), 'Muted')
  await volume.focus()
  await page.keyboard.press('ArrowRight')
  await button(page, 'Mute').waitFor()
  // Somebody else pauses it.
  await page.evaluate(() => document.querySelector('contrail-button').session.pause())
  await button(page, 'Play').waitFor()
})

test('goes on when the panel is closed, by a click next to it or on the button', async ({ page, open }) => {
  await open(PLAIN, 'mock=first&pace=0.6')
  const panel = page.locator('contrail-button [part=panel]')
  await opener(page).click()
  await page.keyboard.type('k74m9x')
  await state(page, 'waiting')
  await page.mouse.click(700, 500)
  assert.equal(await panel.isVisible(), false)
  assert.match(await opener(page).innerText(), /Say yes on Kitchen TV/)
  await state(page, 'casting')
  await opener(page).click()
  assert.equal(await panel.isVisible(), true)
  await opener(page).click()
  assert.equal(await panel.isVisible(), false)
  assert.match(await opener(page).innerText(), /ing on Kitchen TV/)
})

const PLAYER = '<video id="film" src="/film.webm" preload="auto" controls></video><contrail-button for="film"></contrail-button>'
const video = (page, what) => page.evaluate(what => document.querySelector('video')[what], what)
const display = page => page.evaluate(() => {
  const { session } = document.querySelector('contrail-button')
  return { state: session?.status.state, at: (session?.position ?? 0) / 1000, volume: session?.status.volume }
})

test('takes over from a player at the same place, and the two stay together', async ({ page, open }) => {
  await open(PLAYER, 'mock=known')
  await page.evaluate(async () => {
    const film = document.querySelector('video')
    film.volume = 0.8
    film.muted = true
    await film.play()
    film.muted = false
    film.currentTime = 12
  })
  await page.waitForFunction(() => document.querySelector('video').currentTime > 12.2)
  await playing(page)
  assert.ok((await display(page)).at >= 12, `the display starts at ${(await display(page)).at}`)
  assert.equal(await video(page, 'muted'), true)
  await page.waitForFunction(() => !document.querySelector('video').paused)

  // The page's player controls the display.
  await page.evaluate(() => document.querySelector('video').pause())
  await page.waitForFunction(() => document.querySelector('contrail-button').session.status.state === 'paused')
  await page.evaluate(() => { document.querySelector('video').currentTime = 30 })
  await page.waitForFunction(() => Math.abs(document.querySelector('contrail-button').session.position - 30_000) < 500)
  await page.evaluate(() => document.querySelector('video').play())
  await page.waitForFunction(() => document.querySelector('contrail-button').session.status.state === 'playing')
  await page.evaluate(() => Object.assign(document.querySelector('video'), { muted: false, volume: 0.25 }))
  await page.waitForFunction(() => document.querySelector('contrail-button').session.status.volume.level === 25)
  assert.equal(await video(page, 'muted'), true, 'the page makes a noise')

  // And it follows what somebody else does on the display.
  await page.evaluate(() => document.querySelector('contrail-button').session.seek(5000))
  await page.waitForFunction(() => Math.abs(document.querySelector('video').currentTime - 5.5) < 2)
  await page.evaluate(() => document.querySelector('contrail-button').session.pause())
  await page.waitForFunction(() => document.querySelector('video').paused)
  await page.waitForTimeout(1200)
  assert.equal((await display(page)).state, 'paused')
  assert.ok((await display(page)).at < 9, 'the page has moved the film back')

  await button(page, 'Stop').click()
  await state(page, 'idle')
  assert.deepEqual([await video(page, 'muted'), await video(page, 'paused')], [false, true])
  assert.ok(Math.abs(await video(page, 'currentTime') - 5.5) < 3)
}, { needs: 'webm' })

test('says why a video cannot leave the page', async ({ page, open }) => {
  await open('<contrail-button></contrail-button>', 'mock=known')
  await opener(page).click()
  await page.getByText('There is nothing to send here').waitFor()
  await open('<video id="film"></video><contrail-button for="film"></contrail-button>', 'mock=known', `Object.defineProperty(document.querySelector('video'), 'mediaKeys', { value: {} })`)
  await opener(page).click()
  await page.getByText('This video is protected').waitFor()
  assert.deepEqual(await heard(page, 'failure'), ['protected'])
  await page.keyboard.press('Escape')
  await state(page, 'idle')
})

test('asks before it replaces what someone else shows', async ({ page, open }) => {
  await open(PLAIN, 'mock=busy')
  await opener(page).click()
  await button(page, 'Kitchen TV').click()
  await state(page, 'waiting')
  assert.equal(await heading(page), 'Sam is showing something on Kitchen TV. Replace it?')
  await button(page, 'Replace it').click()
  await state(page, 'casting')
})

test('explains a wrong code next to it, and leaves it to be mended', async ({ page, open }) => {
  await open(PLAIN, 'mock=empty')
  await opener(page).click()
  await page.keyboard.type('kO')
  await page.getByText('No code has an O or a 0').waitFor()
  await page.keyboard.type('74m')
  await page.keyboard.press('Enter')
  await page.getByText('That is not the whole code yet').waitFor()
  await page.keyboard.type('9q')
  await page.getByText('That code did not work').waitFor()
  assert.deepEqual([await heard(page, 'failure'), await heard(page, 'statechange')], [['bad_code'], []])
  await page.keyboard.type('k7')
  assert.equal(await page.locator('contrail-button [part=code]').inputValue(), 'K7')
  await page.keyboard.type('4m9x')
  await state(page, 'waiting')
})

test('loads nothing but itself before the first click, and says so when the rest does not come', async ({ page, open, requests, complaints }) => {
  await page.route(/client\.js|\.wasm/, route => route.abort())
  await open(PLAIN, '')
  await page.waitForTimeout(300)
  const files = () => requests.map(url => new URL(url).pathname).filter(path => path.startsWith('/dist/')).sort()
  assert.deepEqual(files(), ['/dist/button.js', '/dist/contrail.js', '/dist/mock.js'].concat(files().filter(path => /position|wait/.test(path))).sort())
  await opener(page).click()
  await page.keyboard.type('k74m9x')
  await page.keyboard.press('Enter')
  await page.getByText('Part of this page did not load').waitFor()
  assert.ok(files().includes('/dist/client.js'))
  assert.ok(complaints.some(text => text.startsWith('Contrail: the rest of the library did not load')), complaints.join('; '))
  complaints.length = 0
})

test('tells whoever made the page that its policy is in the way, and does not send visitors to their router', async ({ page, open, complaints }) => {
  await open(PLAIN, '', '', '', "'self'")
  await opener(page).click()
  await page.keyboard.type('k74m9x')
  await page.keyboard.press('Enter')
  const problem = page.locator('contrail-button [part=problem]')
  await problem.getByText('This page is not set up to send anything').waitFor()
  assert.doesNotMatch(await problem.innerText(), /internet|again\.$/)
  assert.deepEqual([await heard(page, 'failure'), await page.evaluate(() => document.querySelector('contrail-button').state)], [['page_broken'], 'idle'])
  assert.equal(complaints.filter(text => text.startsWith("Contrail: the Content Security Policy of this page needs 'wasm-unsafe-eval' in script-src")).length, 1, complaints.join('; '))
  complaints.length = 0
})

test('takes the address of a relay as a browser shows it, and does not blame the code for one that is none', async ({ page, open, complaints }) => {
  const asked = []
  await page.route('https://one.example.org/**', route => {
    asked.push(new URL(route.request().url()).pathname)
    return route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '' })
  })
  await open(PLAIN.replace('<contrail-button', '<contrail-button relay="https://one.example.org/"'), '')
  await opener(page).click()
  await page.locator('[part=body]').getByText('The display shows it next to one.example.org.').waitFor()
  await page.keyboard.type('k74m9x')
  await page.keyboard.press('Enter')
  await page.getByText('one.example.org is out of order').waitFor()
  assert.ok(asked.some(path => path.startsWith('/v1/')), asked.join())
  complaints.length = 0

  await open(PLAIN.replace('<contrail-button', '<contrail-button relay="wss://one.example.org/v1"'), '')
  await opener(page).click()
  await page.waitForFunction(() => document.querySelector('contrail-button').state === 'failed')
  assert.equal(await heading(page), 'This page is not set up to send anything')
  assert.deepEqual(await heard(page, 'failure'), ['unexpected'])
  assert.deepEqual(complaints.map(text => text.trim()), ['Contrail: "wss://one.example.org/v1" is not a relay. Name its host, such as contrail.sh, or its address, such as https://contrail.sh'])
  complaints.length = 0
})

test('needs no WebRTC for an address, and does not call a browser without WebAssembly old', async ({ page, open, complaints }) => {
  await page.route(url => url.hostname === 'contrail.sh', route => route.abort())
  await page.addInitScript(() => { delete window.RTCPeerConnection })
  const attempt = async text => {
    await open(PLAIN, '')
    await opener(page).click()
    await page.keyboard.type('k74m9x')
    await page.keyboard.press('Enter')
    await page.locator('contrail-button').getByText(text).waitFor()
  }
  await attempt('No connection to contrail.sh')
  await page.addInitScript(() => { delete window.WebAssembly })
  await attempt('It is too old, or one of its privacy settings is in the way.')
  assert.deepEqual(await heard(page, 'failure'), ['browser_too_old'])
  complaints.length = 0
})

test('runs the real engine under the strict policy, and says when it cannot get through', async ({ page, open, complaints }) => {
  await page.route(url => url.hostname === 'contrail.sh', route => route.abort())
  await open(PLAIN, '')
  await opener(page).click()
  await page.keyboard.type('k74m9x')
  await page.keyboard.press('Enter')
  await page.getByText('No connection to contrail.sh').waitFor()
  assert.match(await page.evaluate(() => document.querySelector('contrail-button').contrail.id), /^[a-z2-7]{20}$/)
  complaints.length = 0
})

test('says so when the browser keeps the page off the local network', async ({ page, context, open, complaints }) => {
  // The page counts as one from the internet. Whatever is not granted here is refused.
  await context.grantPermissions(['geolocation'])
  await open(PLAIN.replace('<contrail-button', `<contrail-button relay="${address(near)}"`), '')
  await opener(page).click()
  await page.keyboard.type('k74m9x')
  await page.keyboard.press('Enter')
  await page.getByText('This browser may not reach the display').waitFor()
  complaints.length = 0
}, { needs: 'the local network permission' })

test('lets go of the display when it is taken out of the page, and not when it is moved', async ({ page, open }) => {
  await open(`${PLAIN}<div id="other"></div>`, 'mock=known')
  await playing(page)
  await page.keyboard.press('Escape')
  await page.evaluate(() => document.querySelector('#other').append(document.querySelector('contrail-button')))
  await page.waitForTimeout(100)
  assert.equal(await page.evaluate(() => document.querySelector('contrail-button').state), 'casting')
  assert.deepEqual(await page.evaluate(async () => {
    const button = document.querySelector('contrail-button')
    const { session } = button
    button.remove()
    await new Promise(resolve => setTimeout(resolve, 50))
    return [button.session, session.status.session !== undefined, button.state, window.heard.filter(({ type }) => type === 'statechange').at(-1).detail]
  }), [null, true, 'idle', 'idle'])
})

test('stays open when the page moves it, with what has been typed', async ({ page, open }) => {
  await open(`${PLAIN}<div id="other"></div>`, 'mock=first')
  await opener(page).click()
  await page.keyboard.type('k74')
  await page.evaluate(() => document.querySelector('#other').append(document.querySelector('contrail-button')))
  const panel = page.locator('contrail-button [part=panel]')
  assert.deepEqual([await panel.isVisible(), await within(page), await page.locator('[part=code]').inputValue()], [true, 'code', 'K7 4'])
  const { x, y } = await panel.boundingBox()
  assert.ok(x >= 0 && y >= 0, `the panel is at ${x}, ${y}`)
  await opener(page).click()
  assert.equal(await panel.isVisible(), false)
  await opener(page).click()
  assert.equal(await panel.isVisible(), true)
})

test('has nothing to send once a framework has taken the address away', async ({ page, open }) => {
  await open(PLAIN, 'mock=known')
  assert.deepEqual(await page.evaluate(() => {
    const button = document.querySelector('contrail-button')
    Object.assign(button, { src: undefined, poster: null, type: undefined, relay: null })
    return button.getAttributeNames().sort()
  }), ['title'])
  await opener(page).click()
  await page.getByText('There is nothing to send here').first().waitFor()
})

test('finds the films of two buttons again after the page was loaded once more', async ({ page, open }) => {
  const two = ['one', 'two'].map(name => `<contrail-button src="/${name}.webm" title="Film ${name}"></contrail-button>`).join('')
  await open(two, 'mock=known', "document.querySelectorAll('contrail-button')[1].contrail = new MockContrail(scenario('known'), 0.2)")
  for (const at of [0, 1]) {
    const which = page.locator('contrail-button').nth(at)
    await which.locator('[part=button]').click()
    await which.getByRole('button', { name: 'Kitchen TV' }).click()
    await page.waitForFunction(at => document.querySelectorAll('contrail-button')[at].state === 'casting', at)
    await page.keyboard.press('Escape')
  }
  // The display that the page finds next has the first film on it, under this name.
  await page.evaluate(() => {
    const kept = JSON.parse(sessionStorage.getItem('contrail.cast'))
    if (Object.keys(kept).length !== 2) throw new Error(`it has kept ${JSON.stringify(kept)}`)
    sessionStorage.setItem('contrail.cast', JSON.stringify({ ...kept, [`${location.origin}/one.webm`]: 'already-on-1' }))
  })
  await open(two, 'mock=playing')
  await opener(page).click()
  await page.locator('contrail-button').first().getByRole('button', { name: 'Kitchen TV' }).click()
  await state(page, 'casting')
  assert.deepEqual([await heading(page), await heard(page, 'cast')], ['Big Buck Bunny', []])
})

test('stays above the keyboard of a phone', async ({ page, open }) => {
  await page.addInitScript(() => {
    // As when a keyboard of 260 pixels is up: the window keeps its size, and less of it can be seen.
    const seen = Object.assign(new EventTarget(), { scale: 1, offsetTop: 0, height: innerHeight })
    Object.defineProperty(window, 'visualViewport', { value: seen })
    window.type = () => { seen.height = innerHeight - 260; seen.dispatchEvent(new Event('resize')) }
  })
  await open(PLAIN, 'mock=first')
  await opener(page).click()
  await page.evaluate(() => window.type())
  await settled(page)
  const { y, height } = await button(page, 'Connect').boundingBox()
  assert.ok(y + height < 640 - 260, `the button ends at ${y + height}`)
}, { viewport: { width: 360, height: 640 } })

test('works without the Popover API', async ({ page, open }) => {
  await page.addInitScript(() => { delete HTMLElement.prototype.showPopover; delete HTMLElement.prototype.hidePopover })
  await open(PLAIN.replace('<contrail', '<p>Before</p><contrail'), 'mock=known')
  const panel = page.locator('contrail-button [part=panel]')
  assert.equal(await panel.isVisible(), false)
  await page.evaluate(() => document.querySelector('contrail-button').shadowRoot.querySelector('.panel').removeAttribute('popover'))
  await playing(page)
  assert.equal(await panel.isVisible(), true)
})

test('takes on another look', async ({ page, open }) => {
  await open(PLAIN, 'mock=known', '', RESTYLED)
  const seen = await page.evaluate(() => {
    const { shadowRoot } = document.querySelector('contrail-button')
    const style = getComputedStyle(shadowRoot.querySelector('.button'))
    return [style.backgroundColor, style.borderRadius, style.textTransform]
  })
  assert.deepEqual(seen, ['rgb(31, 26, 23)', '999px', 'uppercase'])
})
const RESTYLED = `body { background: #f6efe4; color-scheme: light; }
contrail-button { font-family: Georgia, "DejaVu Serif", serif; --contrail-accent: #b4381f; --contrail-on-accent: #fff; --contrail-paper: #fffaf1; --contrail-text: #1f1a17; --contrail-soft: #6d6158; --contrail-line: #e2d5c2; --contrail-radius: 4px; --contrail-corner: 999px;
  --contrail-button-background: #1f1a17; --contrail-button-text: #fffaf1; --contrail-button-line: transparent; --contrail-button-accent: #f0a48f; }
contrail-button::part(button) { text-transform: uppercase; letter-spacing: .08em; font-size: .8125em; border-radius: 999px; }`

// ------------------------------------------------------------------ every look

const type = (text = 'k74m9x') => async page => {
  await opener(page).click()
  await page.keyboard.type(text)
}
const pickKitchen = async page => {
  await opener(page).click()
  await button(page, 'Kitchen TV').click()
}
const LOOKS = {
  closed: ['first', async () => {}],
  code: ['first', async page => opener(page).click()],
  typed: ['unsure', type()],
  wrong: ['first', async page => {
    await type('rr4m9x')(page)
    await page.getByText('does not know this code').waitFor()
  }],
  displays: ['start', async page => opener(page).click()],
  'long names': ['long-names', async page => opener(page).click()],
  connecting: ['known&pace=6', pickKitchen],
  approve: ['first&pace=1', async page => {
    await type()(page)
    await state(page, 'waiting')
  }],
  number: ['number', async page => {
    await type()(page)
    await state(page, 'waiting')
    await page.waitForTimeout(80)
    await page.keyboard.type('4')
  }],
  replace: ['busy', async page => {
    await pickKitchen(page)
    await state(page, 'waiting')
  }],
  controlling: ['known', async page => {
    await pickKitchen(page)
    await button(page, 'Pause').waitFor()
    await page.waitForTimeout(400)
    await page.evaluate(() => document.querySelector('contrail-button').session.seek(214_000))
    await page.waitForTimeout(400)
  }],
  'closed while it plays': ['known', async page => {
    await pickKitchen(page)
    await state(page, 'casting')
    await page.waitForTimeout(400)
    await page.mouse.click(5, 5)
  }],
  failed: ['no_answer', async page => {
    await type()(page)
    await state(page, 'failed')
  }],
  'failed and worth another try': ['load_failed', async page => {
    await type()(page)
    await state(page, 'failed')
  }],
  ended: ['stopped', async page => {
    await type()(page)
    await page.locator('contrail-button').getByText('Someone else stopped it.').waitFor()
  }],
}
for (const [size, viewport] of Object.entries({ narrow: { width: 320, height: 568 }, desk: { width: 560, height: 480 } })) {
  for (const colorScheme of ['light', 'dark', 'restyled']) {
    if (colorScheme === 'restyled' && size === 'narrow') continue
    test(`is readable, reachable and in plain words: ${size}, ${colorScheme}`, async ({ page, open }) => {
      for (const [name, [mock, steps]] of Object.entries(LOOKS)) {
        await open(PLAIN, `mock=${mock}`, '', colorScheme === 'restyled' ? RESTYLED : '')
        await steps(page)
        await settled(page)
        if (pictures) await page.screenshot({ path: join(pictures, `${size}-${colorScheme}-${name.replaceAll(' ', '-')}.png`) })
        const { problems, text } = await page.evaluate(inspect)
        assert.deepEqual(problems, [], name)
        assert.doesNotMatch(text, JARGON, name)
      }
    }, { viewport, colorScheme: colorScheme === 'dark' ? 'dark' : 'light', deviceScaleFactor: pictures ? 2 : 1 })
  }
}

/** Waits until fonts are there and everything that moves for a moment has arrived. */
const settled = page => page.evaluate(async () => {
  await document.fonts.ready
  await new Promise(resolve => setTimeout(resolve, 80))
  const { shadowRoot } = document.querySelector('contrail-button')
  const brief = (shadowRoot.getAnimations?.() ?? []).filter(({ effect }) => effect.getComputedTiming().endTime < 2000)
  await Promise.allSettled(brief.map(({ finished }) => finished))
})

/** Runs in the page. */
function inspect() {
  const problems = []
  const { shadowRoot } = document.querySelector('contrail-button')
  const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })
  const rgba = colour => {
    canvas.clearRect(0, 0, 1, 1)
    canvas.fillStyle = colour
    canvas.fillRect(0, 0, 1, 1)
    return [...canvas.getImageData(0, 0, 1, 1).data]
  }
  const light = ([r, g, b]) => [r, g, b].map(c => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).reduce((sum, c, at) => sum + c * [0.2126, 0.7152, 0.0722][at], 0)
  const behind = node => {
    for (let at = node; at; at = at.parentElement) {
      const colour = rgba(getComputedStyle(at).backgroundColor)
      if (colour[3] > 250) return colour
    }
    return rgba(getComputedStyle(document.body).backgroundColor)
  }
  const seen = node => node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !node.closest('.unseen')
  const walker = document.createTreeWalker(shadowRoot, NodeFilter.SHOW_TEXT)
  let text = ''
  while (walker.nextNode()) {
    const node = walker.currentNode.parentElement
    if (!walker.currentNode.textContent.trim() || !seen(node)) continue
    text += `${node.textContent}\n`
    const style = getComputedStyle(node)
    const [a, b] = [light(rgba(style.color)), light(behind(node))]
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
    if (ratio < (parseFloat(style.fontSize) >= 24 ? 3 : 4.5)) problems.push(`contrast ${ratio.toFixed(2)}: ${node.textContent}`)
    const box = node.getBoundingClientRect()
    if (box.right > innerWidth + 0.5 || box.left < -0.5) problems.push(`off the side: ${node.textContent}`)
  }
  for (const node of shadowRoot.querySelectorAll('button, input')) {
    if (!seen(node)) continue
    const box = node.getBoundingClientRect()
    const small = node.type === 'range' ? 24 : getComputedStyle(node).fontSize.startsWith('13') ? 35 : 43.5
    if (box.height < small || box.width < small) problems.push(`target ${Math.round(box.width)}x${Math.round(box.height)}: ${node.outerHTML.slice(0, 80)}`)
    if (box.left < -0.5 || box.right > innerWidth + 0.5 || box.top < -0.5 || box.bottom > innerHeight + 0.5) problems.push(`out of the window: ${node.outerHTML.slice(0, 80)}`)
    const name = node.getAttribute('aria-label') || node.textContent.trim() || [...(node.labels ?? [])].map(label => label.textContent).join('')
    if (!name) problems.push(`no name: ${node.outerHTML.slice(0, 80)}`)
  }
  if (document.documentElement.scrollWidth > innerWidth) problems.push('the page scrolls sideways')
  return { problems, text }
}

test('can be imported where there is no page', async () => {
  for (const file of ['index.js', 'button.js', 'mock.js']) await import(join(root, 'dist', file))
})

let failed = 0
const filter = new RegExp(args[0] ?? '.', 'i')
try {
  if (pictures) mkdirSync(pictures, { recursive: true })
  for (const one of [server, near]) await new Promise(resolve => one.listen(0, '127.0.0.1', resolve))
  const origin = address(server)
  const browser = await playwright[NAME].launch(NAME === 'chromium' ? { args: ['--no-proxy-server', `--ip-address-space-overrides=127.0.0.1:${server.address().port}=public`] } : {})
  const has = await browser.newPage().then(async page => {
    served['/empty'] = { tag: '', script: '' }
    await page.goto(`${origin}/empty`)
    const found = await page.evaluate(async () => ({
      webm: document.createElement('video').canPlayType('video/webm; codecs=vp8') !== '',
      'the local network permission': await navigator.permissions?.query({ name: 'local-network-access' }).then(() => true, () => false),
    }))
    await page.close()
    return found
  })
  for (const { name, run, options } of tests.filter(({ name }) => filter.test(name))) {
    if (options.needs && !has[options.needs]) console.log(`skip  ${name}: this browser does not have ${options.needs}`)
    else await attempt(browser, origin, name, run, options)
  }
  await browser.close()
} finally {
  server.close()
  near.close()
  rmSync(folder, { recursive: true, force: true })
}
process.exitCode = failed ? 1 : 0

async function attempt(browser, origin, name, run, { needs, ...options }) {
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 }, ...options })
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  const complaints = []
  const requests = []
  page.on('pageerror', error => complaints.push(error.message))
  // Playwright puts a style of its own into the page for a picture. WebKit says that the policy forbids it.
  const byPlaywright = text => pictures && NAME === 'webkit' && text.startsWith('Refused to apply a stylesheet')
  page.on('console', message => message.type() === 'error' && !byPlaywright(message.text()) && complaints.push(message.text()))
  page.on('request', request => requests.push(request.url()))
  let pages = 0
  const open = async (tag, query, script = '', style = '', scripts = undefined) => {
    const path = `/${name.length}-${++pages}`
    served[path] = { tag, script, style, scripts }
    await page.goto(`${origin}${path}?${query}`)
    await page.waitForFunction(() => window.ready)
  }
  const started = performance.now()
  try {
    await run({ page, context, open, requests, complaints })
    assert.deepEqual(complaints, [])
    console.log(`ok    ${name} (${Math.round(performance.now() - started)} ms)`)
  } catch (error) {
    failed++
    console.log(`FAIL  ${name}\n${String(error.stack).split('\n').slice(0, 14).join('\n')}${complaints.length ? `\nThe page said: ${complaints.join('; ')}` : ''}`)
  }
  await context.close()
}
