// Films a page that draws a sky, on whatever graphics card this machine has, and measures what its frames cost.
//
//   node film.mjs <folder> <out> [chromium|webkit] [names of shots, with commas]
//
// The folder is served as it is and holds shots.json: a list of
//   { "name": "ground-noon", "page": "index.html?shot=ground-noon", "width": 1920, "height": 1080,
//     "from": 0, "seconds": 4, "fps": 30, "stills": [0, 2], "measure": true }
// The page sets window.film = { ready, draw(t), canvas } where `ready` is a promise, `draw` draws the picture of the
// scene's second t, complete, in the calling task (it may return a promise), and is called with evenly rising times.
// `measure` draws the same seconds again as fast as they come, waits for the card after every frame and notes how long
// each took. out/<name>/0000.jpg ... are the frames, out/<name>-<t>.png the stills, out/report.json the numbers.
import { chromium, webkit } from 'playwright'
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { extname, join, normalize, resolve } from 'node:path'

const [folder, out, kind = 'chromium', only = ''] = process.argv.slice(2)
if (!folder || !out) throw new Error('node film.mjs <folder> <out> [chromium|webkit] [shots]')
const root = resolve(folder)
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }
const server = createServer(async (ask, answer) => {
  const path = join(root, normalize(decodeURIComponent(new URL(ask.url, 'http://x').pathname)))
  try {
    if (!path.startsWith(root)) throw new Error('outside')
    const body = await readFile(path)
    answer.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(body)
  } catch { answer.writeHead(404).end() }
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${server.address().port}/`

const shots = JSON.parse(await readFile(join(root, 'shots.json'), 'utf8')).filter(shot => !only || only.split(',').includes(shot.name))
const mac = process.platform === 'darwin'
const software = process.platform === 'linux'
const browser = kind === 'webkit' ? await webkit.launch() : await chromium.launch({
  args: ['--ignore-gpu-blocklist', '--enable-gpu', ...(mac ? ['--use-angle=metal'] : []), ...(software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [])],
})
await mkdir(out, { recursive: true })
const report = []
let failed = false
for (const shot of shots) {
  const { name, page: address, width = 1920, height = 1080, from = 0, seconds = 0, fps = 30, stills = [], measure = false } = shot
  const page = await browser.newPage({ viewport: { width, height } })
  const said = []
  page.on('pageerror', error => said.push(String(error)))
  page.on('console', line => { if (['error', 'warning'].includes(line.type())) said.push(line.text()) })
  const note = { name, width, height }
  try {
    await page.goto(new URL(address, base).href)
    await page.waitForFunction(() => !!window.film, null, { timeout: 60_000 })
    note.ready = await page.evaluate(async () => { const at = performance.now(); await Promise.race([window.film.ready, new Promise((_, no) => setTimeout(no, 180_000, new Error('not ready after three minutes')))]); return Math.round(performance.now() - at) })
    note.card = await page.evaluate(() => {
      const { canvas } = window.film, gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
      const names = gl?.getExtension('WEBGL_debug_renderer_info')
      return gl ? gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER) : 'none'
    })
    const picture = (t, type, quality) => page.evaluate(async ([t, type, quality]) => {
      await window.film.draw(t)
      return window.film.canvas.toDataURL(type, quality)
    }, [t, type, quality])
    const bytes = url => Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')
    if (seconds) {
      await mkdir(join(out, name), { recursive: true })
      for (let i = 0; i < seconds * fps; i++) await writeFile(join(out, name, `${String(i).padStart(4, '0')}.jpg`), bytes(await picture(from + i / fps, 'image/jpeg', 0.92)))
    }
    for (const t of stills) await writeFile(join(out, `${name}-${t}.png`), bytes(await picture(t, 'image/png')))
    if (measure) {
      const took = await page.evaluate(async ([from, fps]) => {
        const { canvas, draw } = window.film, gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl'), pixel = new Uint8Array(4), took = []
        const start = performance.now()
        for (let i = 0; i < 180 && performance.now() - start < 15_000; i++) {
          const at = performance.now()
          await draw(from + i / fps)
          gl.bindFramebuffer(gl.FRAMEBUFFER, null)
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
          took.push(performance.now() - at)
        }
        return took
      }, [from, fps])
      const sorted = took.slice(8).sort((a, b) => a - b), at = share => Math.round((sorted[Math.floor((sorted.length - 1) * share)] ?? 0) * 10) / 10
      note.frame = { middle: at(0.5), slow: at(0.95), slowest: at(1), frames: sorted.length }
    }
  } catch (error) { note.failed = String(error).split('\n')[0]; failed = true }
  if (said.length) note.said = [...new Set(said)].slice(0, 12)
  report.push(note)
  console.log(JSON.stringify(note))
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2)) // after each, in case the time runs out
  await page.close()
}
await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2))
await browser.close()
server.close()
if (failed) process.exitCode = 1
