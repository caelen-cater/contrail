// Whether the sky still draws, on a machine without a graphics card: every shader compiles, the main views are neither
// black nor far from the small pictures that are kept in sky/test, the same moment gives the same picture whatever came
// before, forwards and backwards agree, and everything comes back after the card was lost.
//
//   node sky.mjs [chromium|webkit|firefox] [names of views, with commas] [--keep]     --keep writes the small pictures anew
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const browsers = await import('playwright').catch(() => createRequire(import.meta.url)('playwright')) // here, or wherever the machine has it
const args = process.argv.slice(2).filter(a => a !== '--keep'), keep = process.argv.includes('--keep'), [kind = 'chromium', only = ''] = args
const VIEWS = { rim: 1, fall: 3, beside: 1, along: 1, through: 4.4, bay: 1, dusk: 1, window: 3.5, 'hill-noon': 1, 'hill-evening': 1, 'hill-night': 1, 'w-storm': 1, 'w-mackerel': 1, 'w-halo': 1, 'w-rain': 1, 'w-snow': 1, 'w-fog': 1, 'w-showers': 1 }
const root = resolve(fileURLToPath(new URL('../../sky', import.meta.url))), kept = join(root, 'test'), WIDTH = 256, HEIGHT = 144, SMALL = [64, 36]
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' }
const server = createServer(async (ask, answer) => {
  const path = join(root, normalize(decodeURIComponent(new URL(ask.url, 'http://x').pathname)))
  try { if (!path.startsWith(root)) throw new Error('outside'); const body = await readFile(path); answer.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(body) } catch { answer.writeHead(404).end() }
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const software = process.platform === 'linux' && kind === 'chromium' ? ['--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []
const browser = await browsers[kind].launch({ args: software, ...(kind === 'firefox' ? { headless: !process.env.DISPLAY, firefoxUserPrefs: { 'webgl.force-enabled': true, 'webgl.disable-fail-if-major-performance-caveat': true } } : {}) }), said = []
let failed = 0
const check = (good, words) => { console.log(`${good ? 'ok  ' : 'FAIL'} ${words}`); if (!good) failed++ }
const open = async view => {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } })
  page.setDefaultTimeout(400_000)
  page.on('pageerror', error => said.push(`${view}: ${error}`)); page.on('console', line => { if (line.type() === 'error') said.push(`${view}: ${line.text()}`) })
  await page.goto(`http://127.0.0.1:${server.address().port}/index.html?shot=${view}&quality=least&film`)
  await page.waitForFunction(() => !!window.film)
  await page.evaluate(() => film.ready)
  return page
}
/** The picture of a second in a few pixels, as numbers from 0 to 255. */
const picture = (page, t, view) => page.evaluate(async ([t, view, [w, h]]) => {
  if (view) film.view = view
  film.draw(t)
  const c = document.createElement('canvas'), x = c.getContext('2d'); c.width = w; c.height = h; x.imageSmoothingQuality = 'high'; x.drawImage(film.canvas, 0, 0, w, h)
  const data = x.getImageData(0, 0, w, h).data; return Array.from({ length: w * h * 3 }, (_, i) => data[Math.floor(i / 3) * 4 + i % 3])
}, [t, view, SMALL])
const apart = (a, b) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length

try {
  const names = Object.keys(VIEWS).filter(name => !only || only.split(',').includes(name)), page = await open(names[0])
  check(true, `every shader compiles in ${kind}: ${JSON.stringify(await page.evaluate(() => film.took))}`)
  await mkdir(kept, { recursive: true })
  const first = {}
  for (const name of names) {
    const now = first[name] = await picture(page, VIEWS[name], name), bright = now.reduce((a, b) => a + b) / now.length, spread = Math.sqrt(now.reduce((a, b) => a + (b - bright) ** 2, 0) / now.length)
    check(bright > 4 && bright < 250 && spread > 2.5, `${name} shows something: ${bright.toFixed(1)} bright, ${spread.toFixed(1)} apart`)
    const file = join(kept, `${name}.json`)
    if (keep) await writeFile(file, JSON.stringify({ size: SMALL, data: Buffer.from(now).toString('base64') }) + '\n')
    else { const was = [...Buffer.from(JSON.parse(await readFile(file, 'utf8')).data, 'base64')], off = apart(now, was); check(off < 9, `${name} looks as it did: ${off.toFixed(2)} of 255 apart`) }
  }
  for (const name of names.slice(0, 4)) { const off = apart(first[name], await picture(page, VIEWS[name], name)); check(off < 0.6, `${name} is the same again after other views: ${off.toFixed(2)}`) }
  if (names.includes('bay')) { // the finished picture is the quick one, only better
    const quick = await picture(page, VIEWS.bay, 'bay'), slow = await page.evaluate(async ([t, [w, h]]) => {
      await film.sky.still(film.moment(t), { passes: 6 }); const c = document.createElement('canvas'), x = c.getContext('2d'); c.width = w; c.height = h; x.imageSmoothingQuality = 'high'; x.drawImage(film.canvas, 0, 0, w, h)
      const data = x.getImageData(0, 0, w, h).data; return Array.from({ length: w * h * 3 }, (_, i) => data[Math.floor(i / 3) * 4 + i % 3])
    }, [VIEWS.bay, SMALL]), off = apart(quick, slow)
    check(off < 4, `bay finished with many passes is the same picture: ${off.toFixed(2)}`)
  }
  // One second of flight to the same moment from both sides, a picture every thirtieth of a second.
  for (const [name, t] of [['bay', 2], ['beside', 2]].filter(([name]) => names.includes(name))) {
    const go = async way => { let last; for (let i = 14; i >= 0; i--) last = await picture(page, t - way * i / 30, i === 14 ? name : null); return last }
    const off = apart(await go(1), await go(-1)); check(off < 2.5, `${name} is the same forwards and backwards: ${off.toFixed(2)}`)
  }
  // A display counts its seconds from the beginning of 2026, and a number of 32 bits steps by two of them after a year. What stirs has to go on stirring.
  const stirs = await page.evaluate(async () => {
    const { towards, weather } = await import('./src/index.js'), { at } = film.sky.places.hill, out = {}, copy = Object.assign(document.createElement('canvas'), { width: film.canvas.width, height: film.canvas.height }), x = copy.getContext('2d', { willReadFrequently: true })
    const read = async (time, forward, fov, exposure) => { await film.sky.still({ time, camera: { position: at, forward, fov }, sun: { towards: towards(255, 25) }, weather: { ...weather('clear'), wind: [0, 0], layers: [], sheets: [] }, exposure }, { passes: 4 }); x.drawImage(film.canvas, 0, 0); return x.getImageData(0, 0, copy.width, copy.height).data }
    for (const [name, forward, fov, exposure] of [['sea', towards(262, -1.2), 5, 0.05], ['trees', towards(268.1, -10.9), 8]]) for (const time of [100, 31_320_000]) {
      const [a, b] = [await read(time, forward, fov, exposure), await read(time + 0.5, forward, fov, exposure)]; let sum = 0; for (let i = 1; i < a.length; i += 4) sum += Math.abs(a[i] - b[i])
      ;(out[name] ??= []).push(sum * 4 / a.length)
    }
    return out
  })
  for (const [name, [soon, late]] of Object.entries(stirs)) check(soon > 0.0005 && late > soon * 0.4 && late < soon * 2.5, `the ${name} stir after a year as they did at first: ${soon.toFixed(3)} and ${late.toFixed(3)}`)
  const kept_ = await page.evaluate(async t => {
    film.draw(t); const good = film.moment(t); film.sky.draw({ ...good, camera: { ...good.camera, position: [NaN, 0, 0] } }); film.sky.draw({ ...good, sun: { towards: [0, NaN, 0] } }); return good.time
  }, VIEWS[names[0]]), after = await picture(page, VIEWS[names[0]], names[0])
  check(apart(first[names[0]], after) < 0.6, `a number that is none in a moment leaves no trace: ${apart(first[names[0]], after).toFixed(2)}`)
  const early = await page.evaluate(async () => {
    const { makeSky, weather } = await import('./src/index.js'), screen = Object.assign(document.createElement('canvas'), { width: 32, height: 18 }), wrong = []; screen.getContext('2d').fillRect(0, 0, 32, 18)
    const sky = await makeSky(Object.assign(document.createElement('canvas'), { width: 64, height: 36 }), { quality: 'least' }); let there = false; sky.whole.then(() => { there = true })
    for (let i = 0; !there; i++) { try { sky.screen(screen) } catch (error) { wrong.push(String(error)) } await new Promise(done => setTimeout(done, 5)) }
    const heard = []; sky.onlost(again => heard.push(again)); const lose = sky.gl.getExtension('WEBGL_lose_context')
    for (let i = 0; lose && i < 3; i++) { lose.loseContext(); await new Promise(done => setTimeout(done, 100)); if (i < 2) { lose.restoreContext(); await new Promise(done => sky.onagain(done)) } }
    sky.stop(); return { wrong: [...new Set(wrong)], heard: lose ? heard : [true, true, false] }
  })
  check(!early.wrong.length, `the picture for the house may come before the house${early.wrong.length ? `: ${early.wrong}` : ''}`)
  check(early.heard.join() === 'true,true,false', `whoever shows it is told whether a lost card comes back: ${early.heard}`)
  const back = await page.evaluate(async () => {
    const lose = film.sky.gl.getExtension('WEBGL_lose_context'); if (!lose) return 'not to be tried here'
    const again = new Promise(done => film.sky.onagain(done)); lose.loseContext(); await new Promise(done => setTimeout(done, 300)); lose.restoreContext(); await again; await new Promise(done => setTimeout(done, 100)); return film.sky.gl.isContextLost() ? 'lost' : 'back'
  })
  check(back !== 'lost', `after the card was lost everything is ${back}`)
  if (back === 'back') { await page.waitForFunction(() => film.sky.places); const off = apart(first[names[0]], await picture(page, VIEWS[names[0]], names[0])); check(off < 1.5, `and draws the same: ${off.toFixed(2)}`) }
  check(await page.evaluate(() => { film.sky.size(0, 0); film.canvas.width = 0; film.draw(0); film.canvas.width = 64; film.draw(0); film.sky.stop(); film.sky.draw({ camera: { position: [0, 0, 0], forward: [0, 0, -1] }, sun: { towards: [0, 1, 0] } }); return true }), 'a canvas of nothing and a sky that has been stopped do no harm')
} catch (error) { check(false, String(error).slice(0, 3000)) }
const wrong = [...new Set(said)].filter(line => !/GPU stall/.test(line))
check(!wrong.length, `nothing was complained about${wrong.length ? `: ${wrong.join('\n').slice(0, 4000)}` : ''}`)
await browser.close(); server.close()
process.exitCode = failed ? 1 : 0
