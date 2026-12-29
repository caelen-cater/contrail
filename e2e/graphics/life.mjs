// What happens to a sky in a long life: the card is taken away while it begins, there are two of them, the window changes
// its shape all the time, days go by with all their weathers, and in the end everything is given back.
//
//   node life.mjs [chromium|webkit|firefox] [days]       days: how many go by, in leaps of some hours (3 if left out)
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [kind = 'chromium', days = '3'] = process.argv.slice(2), browsers = await import('playwright').catch(() => createRequire(import.meta.url)('playwright'))
const root = resolve(fileURLToPath(new URL('../../sky', import.meta.url))), TYPES = { '.html': 'text/html', '.js': 'text/javascript' }
const server = createServer(async (ask, answer) => {
  const path = join(root, normalize(decodeURIComponent(new URL(ask.url, 'http://x').pathname)))
  if (path.endsWith('life.html')) return answer.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>A long life</title>')
  try { if (!path.startsWith(root)) throw new Error('outside'); const body = await readFile(path); answer.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(body) } catch { answer.writeHead(404).end() }
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const software = process.platform === 'linux' && kind === 'chromium' ? ['--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-precise-memory-info', '--js-flags=--expose-gc'] : []
const browser = await browsers[kind].launch({ args: software, ...(kind === 'firefox' ? { headless: !process.env.DISPLAY, firefoxUserPrefs: { 'webgl.force-enabled': true, 'webgl.disable-fail-if-major-performance-caveat': true } } : {}) }), said = []
let failed = 0
const check = (good, words) => { console.log(`${good ? 'ok  ' : 'FAIL'} ${words}`); if (!good) failed++ }
const page = await browser.newPage({ viewport: { width: 400, height: 300 } }); page.setDefaultTimeout(400_000)
page.on('pageerror', error => said.push(String(error))); page.on('console', line => { if (line.type() === 'error') said.push(line.text()) })
await page.goto(`http://127.0.0.1:${server.address().port}/life.html`)
await page.evaluate(async () => {
  // What is made on any card and what is given back.
  const P = WebGL2RenderingContext.prototype; window.alive = new Map()
  for (const what of ['Texture', 'Buffer', 'Framebuffer', 'Renderbuffer', 'Program', 'Shader', 'VertexArray']) {
    const make = P['create' + what], drop = P['delete' + what], all = new Set(); alive.set(what, all)
    P['create' + what] = function (...words) { const it = make.apply(this, words); if (it) all.add(it); return it }; P['delete' + what] = function (it) { all.delete(it); return drop.call(this, it) }
  }
  window.S = await import('./src/index.js')
  window.canvasOf = (w = 192, h = 108) => { const c = document.createElement('canvas'); c.width = w; c.height = h; document.body.append(c); return c }
  window.momentAt = (time, sky, weather = 'fair', sun = [140, 40]) => ({ time, camera: { position: sky.places.hill.at, forward: S.towards(320, 22), up: [0, 1, 0], fov: 60 }, sun: { towards: S.towards(...sun) }, weather: S.weather(weather), flights: [] })
  window.brightOf = canvas => { const c = document.createElement('canvas'), x = c.getContext('2d'); c.width = 32; c.height = 18; x.drawImage(canvas, 0, 0, 32, 18); const d = x.getImageData(0, 0, 32, 18).data; let sum = 0; for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2]; return sum / (32 * 18 * 3) }
})
const go = async (words, what, how) => { const from = Date.now(); try { const it = await page.evaluate(what, how); check(it === true || it?.good, `${words}${it?.told ? `: ${it.told}` : ''} (${Math.round((Date.now() - from) / 1000)} s)`) } catch (error) { check(false, `${words}: ${String(error).slice(0, 1500)}`) } }

if (kind === 'chromium') {
  await go('the card may be taken away while the sky begins', async () => {
    let times = 0; const canvas = canvasOf(), sky = await S.makeSky(canvas, { quality: 'least', first: own => momentAt(0, own), lap: name => { if (name === 'patterns' && times++ === 0) { const lose = canvas.getContext('webgl2').getExtension('WEBGL_lose_context'); lose.loseContext(); setTimeout(() => lose.restoreContext(), 200) } } })
    sky.draw(momentAt(0, sky)); const bright = brightOf(canvas); sky.stop(); canvas.remove(); return { good: times === 2 && bright > 40, told: `begun ${times} times, ${bright.toFixed(0)} bright` }
  })
  await go('a card that never comes back is refused, and the page hears why', async () => {
    const canvas = canvasOf(); for (const all of alive.values()) all.clear() /* what a lost card had is gone with it */
    try { await S.makeSky(canvas, { quality: 'least', lap: name => { if (name === 'asked') canvas.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext() } }); return false } catch (error) { canvas.remove(); for (const all of alive.values()) all.clear(); return { good: error.why === 'lost', told: error.why } }
  })
}
await go('a sky that is stopped gives everything back', async () => {
  const before = Object.fromEntries([...alive].map(([k, v]) => [k, v.size])), canvas = canvasOf(), sky = await S.makeSky(canvas, { quality: 'least' }); await sky.whole
  for (const [i, kind] of ['fair', 'storm', 'snow', 'fog'].entries()) sky.draw(momentAt(i * 100, sky, kind)); const most = Object.fromEntries([...alive].map(([k, v]) => [k, v.size - before[k]]))
  sky.stop(); canvas.remove(); const left = [...alive].filter(([k, v]) => v.size > before[k]).map(([k, v]) => `${v.size - before[k]} ${k}`); return { good: !left.length, told: left.length ? `left are ${left.join(', ')}` : `${most.Texture} textures, ${most.Program} programs` }
})
await go('and one that is stopped while it begins', async () => {
  const before = Object.fromEntries([...alive].map(([k, v]) => [k, v.size])), canvas = canvasOf(), controller = new AbortController(); const wait = S.makeSky(canvas, { quality: 'least', signal: controller.signal }); setTimeout(() => controller.abort(), 400)
  let why = 'not refused'; try { await wait } catch (error) { why = error.why } canvas.remove(); await new Promise(done => setTimeout(done, 500))
  const left = [...alive].filter(([k, v]) => v.size > before[k]).map(([k, v]) => `${v.size - before[k]} ${k}`); return { good: why === 'stopped' && !left.length, told: `${why}${left.length ? `, left are ${left.join(', ')}` : ''}` }
})
await go('two skies on one page do not know of each other', async () => {
  const a = canvasOf(), b = canvasOf(108, 192), [one, two] = await Promise.all([S.makeSky(a, { quality: 'least' }), S.makeSky(b, { quality: 'low' })]); await Promise.all([one.whole, two.whole])
  one.draw(momentAt(0, one)); two.draw(momentAt(0, two, 'fair', [250, -14])); const day = brightOf(a), night = brightOf(b); one.stop(); two.draw(momentAt(1, two, 'fair', [250, -14])); const still = brightOf(b); window.kept = two; window.keptCanvas = b
  return { good: day > night + 20 && Math.abs(still - night) < 12, told: `${day.toFixed(0)}, ${night.toFixed(0)} and ${still.toFixed(0)} bright` }
})
await go('the window may change its shape all the time', async () => {
  const sky = kept, { gl } = sky; sky.size(160, 90); sky.draw(momentAt(2, sky)); const bytes = sky.bytes, shapes = [[90, 160], [320, 90], [161, 91], [64, 300], [1, 1], [480, 270], [90, 160]]; let wrong = 0
  for (let i = 0; i < 35; i++) { sky.size(...shapes[i % shapes.length]); sky.draw(momentAt(2 + i / 30, sky)); wrong ||= gl.getError() } sky.size(160, 90); sky.draw(momentAt(4, sky)); const bright = brightOf(keptCanvas)
  return { good: !wrong && sky.bytes === bytes && bright > 40, told: `${(bytes / 1048576).toFixed(0)} MB before, ${(sky.bytes / 1048576).toFixed(0)} after, WebGL says ${wrong}, ${bright.toFixed(0)} bright` }
})
await go(`${days} days go by`, async days => {
  const sky = kept, codes = [0, 2, 3, 45, 61, 65, 71, 80, 95, 1], start = Date.UTC(2026, 5, 1), steps = Math.max(12, Math.round(days * 24 / 5.5)), said = []; let wrong = 0, dark = 0; sky.size(192, 108)
  const heap = () => { globalThis.gc?.(); return Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1048576) }
  for (let i = 0; i < steps; i++) {
    const at = i * 5.5 * 3600, date = new Date(start + at * 1000), all = S.almanac(date, 48, 11), now = S.weather({ code: codes[i % codes.length], cloud: 60, wind: { speed: 5 + i % 40, from: i * 37 % 360 }, temp: 12 }), next = S.weather({ code: codes[(i + 1) % codes.length], cloud: 60, wind: { speed: 12, from: 200 }, temp: 12 })
    for (let k = 0; k < 14; k++) sky.draw({ ...momentAt(at + k / 25, sky), ...all, weather: S.change(now, next, k / 14), flights: S.traffic?.(at + k / 25, { seed: 3, at: sky.places.hill.at, bearing: 320, view: 60, wind: [5, 1], damp: 0.4 }) ?? [] })
    wrong ||= gl_(sky); if (brightOf(keptCanvas) < 2) dark++; if (i % Math.ceil(steps / 8) === 0 || i === steps - 1) said.push([heap(), Math.round(sky.bytes / 1048576)]); await new Promise(done => setTimeout(done, 0))
  }
  function gl_({ gl }) { return gl.getError() }
  const half = said.length >> 1, mean = list => list.reduce((a, b) => a + b, 0) / list.length, grown = mean(said.slice(half).map(v => v[0])) - mean(said.slice(1, half + 1).map(v => v[0]))
  return { good: !wrong && dark < steps / 4 && grown < 8, told: `heap and card in MB: ${said.map(v => v.join('/')).join(' ')}; WebGL says ${wrong}` }
}, Number(days))
await go('and at last everything is given back', async () => { kept.stop(); keptCanvas.remove(); const left = [...alive].filter(([, v]) => v.size).map(([k, v]) => `${v.size} ${k}`); return { good: !left.length, told: left.join(', ') } })
const wrong = [...new Set(said)].filter(line => !/GPU stall|context (was )?lost/i.test(line)); check(!wrong.length, `nothing was complained about${wrong.length ? `: ${wrong.join('\n').slice(0, 3000)}` : ''}`)
await browser.close(); server.close(); process.exitCode = failed ? 1 : 0
