// Takes the finished pictures of the sky, as the home screen itself draws it. Slow: without a graphics card a picture takes
// minutes, so .github/workflows/stills.yml shares them among several machines.
//
//   node shoot.mjs <out> [--part 1/6] [--only ground-fair,above] [--size 1920x1080] [--quality best] [--list <module>]
//
// Writes <out>/<name>.png, and <out>/<name>.json with what the face has to know of it. It needs Playwright with Chromium.
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const { chromium } = createRequire(process.env.PLAYWRIGHT ?? import.meta.url)('playwright')
const [out, ...rest] = process.argv.slice(2), option = (name, or) => (rest.includes(`--${name}`) ? rest[rest.indexOf(`--${name}`) + 1] : or)
const [part, parts] = option('part', '1/1').split('/').map(Number), only = option('only', '').split(',').filter(Boolean), [width, height] = option('size', '1920x1080').split('x').map(Number)
// Another list says which size each of its pictures has, and what is asked of the home screen: apps/web/tools/skies.mjs is one, and docs/home-screens/pictures.mjs, whose pictures have the face on them.
const { STILLS } = await import(rest.includes('--list') ? pathToFileURL(resolve(option('list'))) : './stills.mjs')
const wanted = STILLS.filter(({ file }) => !only.length || only.some(word => file.startsWith(word))).filter((_, i) => i % parts === part - 1)

const ui = process.env.UI ?? fileURLToPath(new URL('../ui/', import.meta.url))
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.webp': 'image/webp' }
const server = createServer(async (ask, answer) => {
  const path = join(ui, normalize(decodeURIComponent(new URL(ask.url, 'http://x').pathname)))
  try { const body = await readFile(path); answer.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(body) } catch { if (extname(path) && !path.endsWith('.ico')) console.log(`  not there: ${path.slice(ui.length)}`); answer.writeHead(404).end() }
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const mac = process.platform === 'darwin', named = process.env.CHROMIUM_WEBGL_RENDERER
const browser = await chromium.launch({ args: ['--ignore-gpu-blocklist', ...(mac ? ['--use-angle=metal'] : named ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])] })
await mkdir(out, { recursive: true })
let failed = 0
for (const still of wanted) {
  const name = still.file.replace('.webp', ''), began = Date.now(), page = await browser.newPage({ viewport: { width: still.size?.[0] ?? width, height: still.size?.[1] ?? height } })
  page.on('pageerror', error => console.log(`  ${error}`)); page.on('console', line => { if (line.type() === 'error') console.log(`  ${line.text().slice(0, 600)}`) })
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/preview.html?screen=sky&${still.face ? '' : 'face=none&craft=0&'}tools=0&motion=full&quality=${option('quality', 'best')}&${still.ask}`)
    await page.waitForFunction(() => { const box = document.querySelector('.sky-scene-box'); return box?.dataset.ended || (box?.dataset.mode === 'frozen' && document.querySelector('.sky-black')?.style.opacity === '0') }, null, { timeout: 1_500_000 })
    const ended = await page.evaluate(() => document.querySelector('.sky-scene-box').dataset.ended)
    if (ended) throw new Error(`the sky has ${ended}`)
    await page.waitForTimeout(1200)
    const png = await page.screenshot({ path: join(out, `${name}.png`), timeout: 600_000 })
    const look = await page.evaluate(async data => {
      const { readLook } = await import('./screens/sky/scene/look.js'), image = await createImageBitmap(await (await fetch(data)).blob())
      const copy = Object.assign(document.createElement('canvas'), { width: 64, height: Math.round(64 * image.height / image.width) }), pen = copy.getContext('2d')
      pen.imageSmoothingQuality = 'high'; pen.translate(0, copy.height); pen.scale(1, -1); pen.drawImage(image, 0, 0, copy.width, copy.height)
      return readLook(pen.getImageData(0, 0, copy.width, copy.height))
    }, `data:image/png;base64,${png.toString('base64')}`)
    const { ask, size, ...known } = still
    await writeFile(join(out, `${name}.json`), JSON.stringify({ ...known, look }, (_, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v)))
    console.log(`${name}: ${Math.round((Date.now() - began) / 1000)} s`)
  } catch (error) { failed++; console.log(`${name}: ${String(error).split('\n')[0]}`) }
  await page.close()
}
await browser.close(); server.close()
if (failed) process.exitCode = 1
