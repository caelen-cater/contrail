// Takes the pictures of the sky that the channel shows, from the sky of the receiver for Linux
// (apps/receiver-linux/ui/screens/sky), which a Roku cannot draw. The aircraft are left out: the channel moves
// its own. Run it when that sky changes, look at every picture, and commit them:
//
//   node tools/sky.mjs            all of them
//   node tools/sky.mjs 18.3 21    only these hours
//
// It needs Playwright with Chromium, and Pillow for the JPEG files.
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import skies from './skies.json' with { type: 'json' }

const ui = fileURLToPath(new URL('../../receiver-linux/ui/', import.meta.url))
const out = fileURLToPath(new URL('../channel/images/sky/', import.meta.url))
const { chromium } = createRequire(process.env.PLAYWRIGHT ?? import.meta.url)('playwright')

/** An aircraft that stands still for an hour would look broken. The trails of those that have left stay. */
const withoutAircraft = (source) =>
  `${source.replace('export function trafficAt', 'function everything')}
export function trafficAt(t, sky, aspect) {
  const { trails, craft } = everything(t, sky, aspect)
  return { trails: trails.filter((trail) => !craft.some((one) => one.id === trail.id)), craft: [] }
}`

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2' }
const server = createServer((request, response) => {
  const path = join(ui, normalize(new URL(request.url, 'http://x').pathname))
  try {
    const body = path.endsWith('traffic.js') ? withoutAircraft(readFileSync(path, 'utf8')) : readFileSync(path)
    response.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(body)
  } catch {
    response.writeHead(404).end()
  }
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

const wanted = process.argv.slice(2).map(Number)
const scratch = mkdtempSync(join(tmpdir(), 'contrail-sky-'))
mkdirSync(out, { recursive: true })
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
page.on('pageerror', (e) => console.error(e.message))
for (const { name, hour, weather, t } of skies) {
  if (wanted.length && !wanted.includes(hour)) continue
  await page.goto(`http://127.0.0.1:${server.address().port}/preview.html?screen=sky&face=none&hour=${hour}&weather=${weather}&t=${t}&tools=0`)
  // With its clock held, the sky says "frozen" once the picture is whole. Then the black in front of it goes.
  await page.waitForFunction(() => document.querySelector('.sky-scene-box')?.dataset.mode === 'frozen' && document.querySelector('.sky-black')?.style.opacity === '0', null, { timeout: 180_000 })
  await page.waitForTimeout(1500)
  const png = join(scratch, `${name}.png`)
  await page.screenshot({ path: png })
  const made = spawnSync('python3', ['-c', `
import sys
from PIL import Image
Image.open(sys.argv[1]).convert('RGB').save(sys.argv[2], quality=84, optimize=True, progressive=False, subsampling=0)
`, png, join(out, `${name}.jpg`)], { stdio: 'inherit' })
  if (made.status !== 0) process.exit(1)
  console.log(name, hour, weather)
}
await browser.close()
server.close()
rmSync(scratch, { recursive: true })
