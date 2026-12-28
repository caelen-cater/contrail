// Runs the popup in a page against the make-believe display: `node test/looks.mjs [filter]`. `--pictures <folder>` keeps
// a picture of every scene, light and dark. BROWSER=firefox picks another browser.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as playwright from 'playwright'
import { rolldown } from 'rolldown'
import { build } from '../scripts/build.mjs'

const NAME = process.env.BROWSER ?? 'chromium'
const args = process.argv.slice(2)
const at = args.indexOf('--pictures')
const pictures = at === -1 ? null : args.splice(at, 2)[1]
const JARGON = /relay|pairing|\bpair\b|peer|webrtc|\bsession|undefined|null|NaN|\bpage\b.*\breload/i
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png' }

const folder = mkdtempSync(join(tmpdir(), 'contrail-looks-'))
const root = await build('chrome', join(folder, 'app'))
const bundle = await rolldown({ input: { test: fileURLToPath(new URL('stand-in.ts', import.meta.url)) }, platform: 'browser', logLevel: 'silent' })
await bundle.write({ dir: join(root, 'test'), format: 'esm', entryFileNames: '[name].js', chunkFileNames: '[name].js' })
const page = readFileSync(join(root, 'popup.html'), 'utf8').replace(/<script.*<\/script>/, '<script src="/browser.js"></script><script type="module" src="/test/test.js"></script>')
const server = createServer((request, response) => {
  const { pathname } = new URL(request.url, 'http://x')
  const send = (body, type) => response.writeHead(200, { 'content-type': type, 'content-security-policy': "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" }).end(body)
  if (pathname === '/') return send(page, TYPES['.html'])
  if (pathname === '/browser.js') return send('globalThis.chrome = { storage: { local: {}, onChanged: { addListener() {} } }, runtime: {} }', TYPES['.js'])
  try {
    send(readFileSync(join(root, pathname)), TYPES[extname(pathname)] ?? 'application/octet-stream')
  } catch {
    response.writeHead(404).end()
  }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`
if (pictures) mkdirSync(pictures, { recursive: true })

const VIDEO = { url: 'https://example.org/film.mp4', title: 'Big Buck Bunny', how: 'address', frameId: 0 }
const button = name => page => page.getByRole('button', { name, exact: true }).click()
const what = name => page => page.getByRole('radio', { name }).click()
const type = (text = 'K74M9X') => page => page.keyboard.type(text)
const reads = text => page => page.getByRole('heading', { level: 1, name: text }).waitFor({ timeout: 8000 })
const note = text => page => page.locator('.note, .card-problem, .problem').getByText(text).waitFor({ timeout: 8000 })
const pick = button('Kitchen TV')

/** Name, address, and what to do before the picture is taken. The last step usually waits for what has to be there. */
const LOOKS = [
  ['displays', { mock: 'start' }, reads('Send this tab to')],
  ['one-display', { mock: 'known', here: { video: VIDEO } }, reads('Send this tab to')],
  ['long-names', { mock: 'long-names' }],
  ['screen', { mock: 'start' }, what('Screen'), reads('Send your screen to')],
  ['video', { mock: 'start', here: { video: VIDEO } }, what('Video'), reads('Send this video to')],
  ['video-in-pieces', { mock: 'start', here: { video: { ...VIDEO, how: 'pieces' } } }, what('Video'), reads('This video only plays here')],
  ['video-protected', { mock: 'start', here: { video: { ...VIDEO, how: 'protected' } } }, what('Video'), reads('This video is protected')],
  ['tab-with-a-protected-video', { mock: 'start', here: { video: { ...VIDEO, how: 'protected' } } }],
  ['link', { mock: 'start', here: { wish: { kind: 'media', from: 'link', url: 'https://example.org/a.mp4', title: 'Harbour at night' } } }, reads('Send this link to')],
  ['asks-once', { mock: 'start', here: { tabs: 'ask' } }, reads('Your browser asks once')],
  ['not-this-tab', { mock: 'start', here: { tab: { id: 1, title: 'New tab', can: false }, picture: null } }, what('This tab'), reads('This tab cannot be sent')],
  ['code', { mock: 'first' }, reads('Enter the code on your display')],
  ['code-for-a-video', { mock: 'first', here: { video: VIDEO } }, what('Video'), page => page.getByText('“Big Buck Bunny” comes up right after.', { exact: false }).first().waitFor()],
  ['code-for-a-long-video', { mock: 'first', here: { video: { ...VIDEO, title: 'The whole of last night’s council meeting, with the questions from the public at the end' } } }, what('Video')],
  ['typed', { mock: 'unsure' }, type('K74M9'), page => page.waitForTimeout(500)],
  ['wrong', { mock: 'first' }, type('K74M9Q'), note('That code did not work')],
  ['another', { mock: 'start' }, button('Another display'), reads('Enter the code on your display')],
  ['connecting', { mock: 'known', pace: 5 }, pick, reads('Finding Kitchen TV')],
  ['approve', { mock: 'first', pace: 0.6 }, type(), reads('Say yes on Kitchen TV'), page => page.waitForTimeout(400)],
  ['number', { mock: 'number' }, type(), reads('Type the number Kitchen TV shows'), page => page.keyboard.type('4')],
  ['number-wrong', { mock: 'number' }, type(), reads('Type the number Kitchen TV shows'), page => page.keyboard.type('12'), note('That is not the number')],
  ['queue', { mock: 'queue' }, type(), reads('Waiting for Kitchen TV')],
  ['choosing', { mock: 'known', picker: 5000 }, what('Screen'), pick, reads('Choose what to share')],
  ['choose', { mock: 'known', needsClick: true, here: { tabs: 'never', tab: null } }, pick, reads('Now choose what goes on Kitchen TV')],
  ['replace', { mock: 'busy' }, pick, reads(/Sam is showing something/)],
  ['mirror', { mock: 'known' }, pick, reads('Your tab is on Kitchen TV'), page => page.waitForFunction(() => document.querySelector('.tv-picture')?.src.startsWith('data:'))],
  ['mirror-from-another-tab', { mock: 'known' }, pick, reads('Your tab is on Kitchen TV'), page => page.waitForTimeout(1200)],
  ['held', { mock: 'known' }, pick, reads('Your tab is on Kitchen TV'), button('Pause'), reads('Paused on Kitchen TV')],
  ['film', { mock: 'known', here: { video: VIDEO } }, what('Video'), pick, reads('Playing on Kitchen TV')],
  ['film-and-another-link', { mock: 'known', here: { video: VIDEO } }, what('Video'), pick, reads('Playing on Kitchen TV'),
    page => page.evaluate(() => window.view.update({ wish: { kind: 'media', from: 'link', url: 'https://example.org/a.mp4', title: 'Harbour at night' } })), button('Send this link instead'),
    page => page.locator('.tv').getByText('Harbour at night').waitFor(), reads('Playing on Kitchen TV')],
  ['dropped', { mock: 'drop', here: { video: VIDEO } }, what('Video'), type(), note('Getting it back')],
  ['stopped', { mock: 'receiver' }, type(), reads('Your tab is on Kitchen TV'), note('Someone stopped it')],
  ['trouble', { mock: 'offline' }, type(), reads('The display is not online')],
  ['trouble-declined', { mock: 'declined' }, type(), reads('Someone said no on Kitchen TV')],
  ['settings', { mock: 'start' }, button('Settings'), reads('Settings')],
]

const browser = await playwright[NAME].launch()
let failures = 0
const wanted = args[0]?.toLowerCase()
for (const [name, { here, needsClick, ...query }, ...steps] of LOOKS) {
  if (wanted && !name.includes(wanted)) continue
  for (const scheme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width: 360, height: 600 }, colorScheme: scheme, deviceScaleFactor: 2 })
    const page = await context.newPage()
    const problems = []
    page.on('pageerror', error => problems.push(error.message))
    page.on('console', message => message.type() === 'error' && problems.push(message.text()))
    try {
      await page.goto(`${origin}/?${new URLSearchParams({ ...query, at: JSON.stringify({ here, needsClick }) })}`)
      await page.getByRole('heading', { level: 1 }).waitFor()
      for (const step of steps) await step(page)
      // Out of the way, or whatever is under it looks chosen.
      await page.mouse.move(180, 599)
      await page.waitForTimeout(450)
      const text = await page.evaluate(() => document.body.innerText)
      assert.doesNotMatch(text, JARGON, 'words that nobody should have to know')
      const size = await page.evaluate(() => ({ wide: document.documentElement.scrollWidth, high: document.getElementById('app').offsetHeight }))
      assert(size.wide <= 360, `it is ${size.wide} wide`)
      assert.deepEqual(problems, [])
      console.log(`ok    ${name} ${scheme} (${size.high} high)`)
    } catch (error) {
      failures++
      console.log(`FAIL  ${name} ${scheme}\n      ${error.message.split('\n').slice(0, 6).join('\n      ')}\n      ${problems.join('\n      ')}`)
    }
    if (pictures) await page.screenshot({ path: join(pictures, `${name}-${scheme}.png`), fullPage: true })
    await context.close()
  }
}
await browser.close()
server.close()
rmSync(folder, { recursive: true })
process.exit(failures ? 1 : 0)
