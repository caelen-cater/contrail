/**
 * The page that draws the living sky for the Android apps, by itself in a browser, with a program in the place of the app:
 * that it says hello, says no to a processor that draws, and, when it is told to draw all the same, shows a sky, says what
 * that looks like, stands still when it is told to and gives its memory back.
 *
 *   bun apps/android/e2e/page.ts [<folder for a picture>]
 *
 * On a computer with a graphics card it also says how the first look at the card (sample.js) compares with what the sky
 * costs there: SAMPLE=1 bun apps/android/e2e/page.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { chromium, type Page } from 'playwright'

const ROOT = join(import.meta.dir, '../../..')
const HOME = join(ROOT, 'apps/receiver-linux/ui/screens/sky')
/** What the build puts into the assets of the apps (apps/android/shared/build.gradle.kts), from where it lies in the repository. */
const PLACES: [string, string][] = [['engine/', join(ROOT, 'sky/src')], ['scene/', join(HOME, 'scene')], ['stills/', join(HOME, 'stills')], ['', join(ROOT, 'apps/android/shared/src/main/assets/sky')]]
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.webp': 'image/webp' }
const server = Bun.serve({
  port: 0, hostname: '127.0.0.1',
  async fetch(request) {
    const path = normalize(decodeURIComponent(new URL(request.url).pathname)).slice(1), [at, folder] = PLACES.find(([start]) => path.startsWith(start))!
    const file = Bun.file(join(folder, path.slice(at.length)))
    return path.includes('..') || !await file.exists() ? new Response(null, { status: 404 }) : new Response(file, { headers: { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' } })
  },
})
const [folder] = process.argv.slice(2)
const mac = process.platform === 'darwin'
const browser = await chromium.launch({ args: ['--ignore-gpu-blocklist', ...(mac ? ['--use-angle=metal'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])] })

interface Said { what: string; why?: string; card?: string; cost?: number; mode?: string; step?: string; look?: { light: number; ground: number[]; corners: Record<string, { min: number; max: number }> } }
const WORLD = { hour: 14.2, view: 'ground', place: { lat: 48.85, lon: 2.35 }, weather: { code: 2, cloud: 42, temp: 18, unit: 'C', wind: { speed: 14, from: 240 } } }

/** Opens the page as the app does, and keeps what it says. */
async function open(size: { width: number; height: number }): Promise<{ page: Page; said: () => Promise<Said[]>; tell: (what: object) => Promise<void> }> {
  const page = await browser.newPage({ viewport: size })
  page.on('pageerror', error => console.log(`      ${error}`))
  page.on('console', line => { if (line.type() === 'error') console.log(`      ${line.text().slice(0, 400)}`) })
  await page.goto(`http://127.0.0.1:${server.port}/index.html`)
  await page.evaluate(() => {
    const { port1, port2 } = new MessageChannel(), said: unknown[] = []
    port1.onmessage = ({ data }) => said.push(JSON.parse(data as string))
    Object.assign(window, { app: { said, tell: (what: object) => port1.postMessage(JSON.stringify(what)) } })
    window.postMessage('', '*', [port2])
  })
  type App = { app: { said: Said[]; tell(what: object): void } }
  return { page, said: () => page.evaluate(() => (window as unknown as App).app.said), tell: what => page.evaluate(what => (window as unknown as App).app.tell(what), what) }
}
async function until(what: string, test: () => Promise<boolean>, seconds: number): Promise<void> {
  for (const end = Date.now() + seconds * 1000; !await test(); await Bun.sleep(100)) if (Date.now() > end) throw new Error(`waited ${seconds} s for ${what}`)
}
function expect(right: unknown, what: string): asserts right { if (!right) throw new Error(what) }
const frames = (page: Page): Promise<number> => page.evaluate(() => new Promise<number>(done => {
  const { drawArrays } = WebGL2RenderingContext.prototype
  let drawn = 0
  WebGL2RenderingContext.prototype.drawArrays = function (...how) { drawn++; drawArrays.apply(this, how) }
  setTimeout(() => { WebGL2RenderingContext.prototype.drawArrays = drawArrays; done(drawn) }, 3000)
}))

const tests: Record<string, () => Promise<string | void>> = {
  async 'a processor that draws is told apart, at once'() {
    if (mac) return 'not here: this computer has a graphics card'
    const { page, said, tell } = await open({ width: 960, height: 540 })
    await tell({ do: 'begin', world: WORLD, panes: [], width: 960 })
    await until('an answer', async () => (await said()).some(({ what }) => what === 'gone'), 10)
    const all = await said()
    expect(all.at(-1)!.why === 'software', `it says ${JSON.stringify(all)}`)
    expect(await page.evaluate(() => !performance.getEntriesByType('resource').some(({ name }) => name.includes('/engine/'))), 'the engine was loaded for nothing')
    await page.close()
  },

  async 'told to, it draws, says what that looks like, and stands still'() {
    const { page, said, tell } = await open(mac ? { width: 1920, height: 1080 } : { width: 320, height: 180 })
    await tell({ do: 'run', on: true })
    await tell({ do: 'begin', world: { ...WORLD, motion: 'full', quality: mac ? 'good' : 'least' }, panes: [{ x: 230, y: 90, width: 70, height: 80, radius: 6, opacity: 1 }], forced: true, width: 320 })
    const began = Date.now()
    await until('the sky', async () => (await said()).some(({ what, why }) => { if (why) throw new Error(`it is gone: ${why}`); return what === 'shown' }), 240)
    const took = Date.now() - began
    await until('what it looks like', async () => (await said()).some(({ what }) => what === 'look'), 10)
    const { look } = (await said()).findLast(({ what }) => what === 'look')!
    expect(look!.light > 0.2 && look!.light < 1 && look!.ground.length === 3 && look!.corners['name']!.max > 0, `it looks like ${JSON.stringify(look)}`)
    if (folder) { mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, 'page.png'), await page.screenshot()) }
    expect(await frames(page) > 0, 'nothing moves')
    await tell({ do: 'run', on: false })
    await Bun.sleep(1000)
    const after = await frames(page)
    expect(after === 0, `it goes on drawing after it was stopped: ${after} times in three seconds`)
    await page.close()
    return `there after ${(took / 1000).toFixed(1)} s`
  },

  async 'the first look at a card, against what the sky costs on it'() {
    if (!process.env['SAMPLE']) return 'only with SAMPLE=1'
    const { page, said, tell } = await open({ width: 1920, height: 1080 })
    const looks = await page.evaluate(async () => {
      const { sample } = await import(`${location.origin}/sample.js`) as { sample(gl: unknown): Promise<number> }, all: number[] = []
      for (let i = 0; i < 8; i++) {
        const gl = document.createElement('canvas').getContext('webgl2')!
        gl.getExtension('EXT_color_buffer_float')
        all.push(await sample(gl))
      }
      return all.map(v => Math.round(v * 100) / 100)
    })
    // What a frame of the display's own view takes at each step: twelve in one go, less what two take
    const costs = await page.evaluate(async () => {
      const { makeSky, towards, weather } = await import(`${location.origin}/engine/index.js`), all: Record<string, number> = {}
      for (const quality of ['least', 'low', 'good']) {
        const canvas = document.createElement('canvas')
        canvas.width = 1920; canvas.height = 1080
        const sky = await makeSky(canvas, { quality, fade: 0 }), { gl } = sky
        await sky.whole
        const { at, bearing } = sky.places.hill, fair = weather('fair', { seed: 3 })
        let time = 100
        const draw = async (many: number): Promise<number> => {
          const from = performance.now()
          for (let i = 0; i < many; i++) sky.draw({ time: time += 1 / 30, camera: { position: at, forward: towards(bearing - 12, 24), up: [0, 1, 0], fov: 58 }, sun: { towards: towards(bearing - 60, 40) }, weather: fair })
          const done = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush()
          while (gl.clientWaitSync(done, 0, 0) === gl.TIMEOUT_EXPIRED) await new Promise(rest => setTimeout(rest, 1))
          return performance.now() - from
        }
        for (let i = 0; i < 10; i++) await draw(6)
        const [two, twelve] = [[], []] as [number[], number[]]
        for (let i = 0; i < 15; i++) { two.push(await draw(2)); twelve.push(await draw(12)) }
        const middle = (of: number[]): number => of.sort((a, b) => a - b)[of.length >> 1]!
        all[quality] = Math.round((middle(twelve) - middle(two)) * 10) / 100
        sky.stop()
      }
      return all
    })
    await tell({ do: 'run', on: true })
    await tell({ do: 'begin', world: { ...WORLD, motion: null, quality: null }, panes: [], width: 1920 })
    await until('the sky', async () => (await said()).some(({ what }) => what === 'shown' || what === 'gone'), 90)
    await Bun.sleep(12_000)
    const all = await said()
    return `it says ${looks.join(', ')} ms for a frame of the step low, and frames take ${JSON.stringify(costs)} ms; ${JSON.stringify(all.filter(({ what }) => what !== 'look'))}`
  },
}

let failed = 0
for (const [name, test] of Object.entries(tests)) {
  try { const more = await test(); console.log(`ok    ${name}${more ? ` (${more})` : ''}`) } catch (error) { failed++; console.log(`FAIL  ${name}\n      ${(error as Error).message}`) }
}
await browser.close(); server.stop(true)
process.exit(failed ? 1 : 0)
