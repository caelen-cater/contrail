/**
 * Pictures of every state of the window, light and dark, for whoever changes how it looks.
 *
 *   bunx vite build --mode mock --outDir <folder> && node ui/test/shots.mjs <folder> <where to> [state ...]
 *
 * HEIGHT is that of the window: 616 on a laptop with 1280 by 720 points, where the taskbar takes its share.
 */
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join } from 'node:path'
import { chromium } from 'playwright'

const [folder, out, ...wanted] = process.argv.slice(2)
if (!folder || !out) throw new Error('Say which build to look at, and where to put the pictures')
const STATES = ['home', 'first', 'waiting', 'wrong', 'several', 'only', 'finding', 'ready', 'choosing', 'picking', 'approve', 'number', 'replace', 'sending',
  'mirror', 'window', 'held', 'remote', 'theirs', 'address', 'trouble', 'no_path', 'settings', 'bare', 'receive', 'receiving']
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' }

const server = createServer((request, response) => {
  const path = join(folder, new URL(request.url, 'http://x').pathname)
  const file = existsSync(path) && statSync(path).isFile() ? path : join(folder, 'index.html')
  response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
  createReadStream(file).pipe(response)
}).listen(0, '127.0.0.1')
await new Promise(resolve => server.once('listening', resolve))
const origin = `http://127.0.0.1:${server.address().port}`

/** States that take a press or two to get to. */
const STEPS = {
  only: ['home', page => page.getByText('Lobby').click()],
  address: ['ready', page => page.getByRole('button', { name: 'Play a link' }).click()],
  trouble: ['trouble&failure=no_connection'],
  no_path: ['trouble&failure=no_path'],
  settings: ['home', page => page.getByRole('button', { name: 'Settings' }).click()],
  // On a desktop without a tray, which hands out the keys itself.
  bare: ['home&bare', page => page.getByRole('button', { name: 'Settings' }).click()],
  receive: ['home', page => page.getByText('Use this computer as a display').click()],
  receiving: ['home&receiving', page => page.getByText('This computer is a display').click()],
}

mkdirSync(out, { recursive: true })
const browser = await chromium.launch()
for (const colorScheme of ['light', 'dark']) {
  const context = await browser.newContext({ viewport: { width: 420, height: Number(process.env['HEIGHT'] ?? 720) }, colorScheme })
  const page = await context.newPage()
  page.on('pageerror', error => console.error(`${error}`))
  for (const state of wanted.length ? wanted : STATES) {
    const [show, act] = STEPS[state] ?? [state]
    await page.goto(`${origin}/?show=${show}`)
    await page.evaluate(() => document.fonts.ready)
    await act?.(page)
    await page.waitForTimeout(450)
    await page.screenshot({ path: join(out, `${state}-${colorScheme}.png`) })
  }
  await context.close()
}
await browser.close()
server.close()
