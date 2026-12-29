/**
 * The sky home screen of a display, by itself in a browser: that it is there at once and can be read under every weather
 * and at every hour, that a computer without a graphics card is given finished pictures and no work, and that the living
 * sky gives way to a cast, survives the loss of its graphics card, sleep and another resolution, and comes back.
 *
 *   bun src/home.ts            everything, or only the tests with some word in their name
 *   SHOTS=<folder> bun src/home.ts     keeps a picture of every sky that was read
 *
 * There is no graphics card on the machines that run this. The living sky is drawn by the processor, very small.
 */
import { mkdirSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { type Browser, chromium, type Page } from 'playwright'

const UI = join(import.meta.dir, '../../apps/receiver-linux/ui')
const SHOTS = process.env['SHOTS']
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webp': 'image/webp' }

const asked: string[] = []
const server = Bun.serve({
  port: 0, hostname: '127.0.0.1',
  async fetch(request) {
    const path = normalize(decodeURIComponent(new URL(request.url).pathname)), file = Bun.file(join(UI, path))
    asked.push(path)
    if (path.includes('..') || !await file.exists()) return new Response(null, { status: 404 })
    return new Response(file, { headers: { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' } })
  },
})
const address = (query: string): string => `http://127.0.0.1:${server.port}/preview.html?screen=sky&tools=0&${query}`

/** What the scene says of itself. */
const box = (page: Page): Promise<Record<string, string | undefined>> => page.evaluate(() => ({ ...document.querySelector<HTMLElement>('.sky-scene-box')?.dataset }))
async function until(what: string, test: () => Promise<boolean>, seconds = 60): Promise<void> {
  const began = Date.now()
  while (!await test()) {
    if (Date.now() - began > seconds * 1000) throw new Error(`waited ${seconds} s for ${what}`)
    await Bun.sleep(100)
  }
}
function expect(right: boolean, what: string): void { if (!right) throw new Error(what) }

/** Opens the page, and hears of everything that goes wrong on it. */
async function open(browser: Browser, query: string, viewport = { width: 1280, height: 720 }): Promise<{ page: Page; wrong: string[] }> {
  const page = await browser.newPage({ viewport }), wrong: string[] = []
  page.on('pageerror', error => wrong.push(String(error)))
  page.on('console', line => { if (line.type() === 'error') wrong.push(line.text()) })
  await page.goto(address(query))
  return { page, wrong }
}
const lifted = (page: Page) => (): Promise<boolean> => page.evaluate(() => document.querySelector<HTMLElement>('.sky-black')?.style.opacity === '0')

/** Every piece of text that the face shows, and how it stands to what is behind it: the middle of its letters, and all but the faintest twentieth. */
async function read(page: Page, bench: Page): Promise<{ text: string; large: boolean; low: number; middle: number }[]> {
  const texts = await page.evaluate(() => {
    const found: { at: number; text: string; ink: number[]; large: boolean; clip: { x: number; y: number; width: number; height: number } }[] = []
    const walker = document.createTreeWalker(document.querySelector('.sky-face-root')!, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement!, words = node.textContent!.trim()
      if (!words || parent.closest('[hidden]') || /^[:]$/.test(words)) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      const { x, y, width, height } = range.getBoundingClientRect(), style = getComputedStyle(parent), px = parseFloat(style.fontSize)
      if (width < 2 || height < 2) continue
      parent.dataset['measured'] = String(found.length)
      found.push({ at: found.length, text: words, ink: style.color.match(/[\d.]+/g)!.slice(0, 3).map(Number), large: px >= 24 || (px >= 18.66 && Number(style.fontWeight) >= 700), clip: { x: Math.floor(x), y: Math.floor(y), width: Math.ceil(width), height: Math.ceil(height) } })
    }
    return found
  })
  const all: { text: string; large: boolean; low: number; middle: number }[] = []
  const withInk = await page.screenshot()
  await page.evaluate(() => document.querySelectorAll<HTMLElement>('[data-measured]').forEach(node => { node.style.webkitTextFillColor = 'transparent' }))
  const without = await page.screenshot()
  for (const { text, large, ink, clip } of texts) {
    const stands = await bench.evaluate(async ([one, two, ink, { x, y, width, height }]) => {
      const get = async (data: string): Promise<Uint8ClampedArray> => {
        const store = (window as unknown as { kept?: Map<string, ImageBitmap> }), kept = store.kept ??= new Map()
        if (!kept.has(data)) { if (kept.size > 3) kept.clear(); kept.set(data, await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())) }
        const pen = new OffscreenCanvas(width, height).getContext('2d')!
        pen.drawImage(kept.get(data)!, -x, -y)
        return pen.getImageData(0, 0, width, height).data
      }
      const light = (...rgb: number[]): number => rgb.map(c => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).reduce((sum, c, at) => sum + c * [0.2126, 0.7152, 0.0722][at]!, 0)
      const [a, b] = [await get(one), await get(two)], ratios: number[] = []
      for (let p = 0; p < a.length; p += 4) {
        if (Math.abs(a[p]! - ink[0]!) + Math.abs(a[p + 1]! - ink[1]!) + Math.abs(a[p + 2]! - ink[2]!) >= 30) continue
        const [front, back] = [light(...ink), light(b[p]!, b[p + 1]!, b[p + 2]!)]
        ratios.push((Math.max(front, back) + 0.05) / (Math.min(front, back) + 0.05))
      }
      ratios.sort((x, y) => x - y)
      return ratios.length > 4 ? { low: ratios[Math.floor(ratios.length * 0.05)]!, middle: ratios[ratios.length >> 1]! } : null
    }, [withInk.toString('base64'), without.toString('base64'), ink, clip] as const)
    if (stands) all.push({ text, large, ...stands })
  }
  return all
}

const SMALL = { width: 320, height: 180 }
const tests: Record<string, (browser: Browser) => Promise<void>> = {
  async 'a weak computer sees a finished picture at once, and is given nothing else to do'(browser) {
    asked.length = 0
    const { page, wrong } = await open(browser, 'lite=1&hour=16&weather=partly')
    await until('the picture', async () => (await box(page))['painted'] === 'picture', 5)
    await until('the black to lift', lifted(page), 5)
    expect(!asked.some(path => path.startsWith('/sky/') || path.endsWith('/live.js')), 'the living sky was fetched')
    const frames = await page.evaluate(() => new Promise<number>(done => {
      let drawn = 0
      const { drawImage } = CanvasRenderingContext2D.prototype
      CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...how: unknown[]) { drawn++; return (drawImage as (...how: unknown[]) => void).apply(this, how) } as typeof drawImage
      setTimeout(() => done(drawn), 3000)
    }))
    expect(frames === 0, `something was drawn ${frames} times in three seconds`)
    expect(!wrong.length, wrong.join('\n'))
    await page.close()
  },

  async 'a browser that draws with the processor gets the pictures without being told'(browser) {
    const { page } = await open(browser, 'hour=9')
    await until('the picture', async () => (await box(page))['painted'] === 'picture', 5)
    await Bun.sleep(4000)
    const { mode, painted } = await box(page)
    expect(mode === 'pictures' && painted === 'picture', `it is ${mode}, ${painted}`)
    await page.close()
  },

  async 'the pictures follow the hours, the weather and the view'(browser) {
    const { page, wrong } = await open(browser, 'lite=1&hour=12&weather=partly')
    const light = (): Promise<number> => page.evaluate(() => {
      const small = Object.assign(document.createElement('canvas'), { width: 32, height: 18 }).getContext('2d')!
      const front = [...document.querySelectorAll<HTMLCanvasElement>('.sky-scene-picture')].filter(canvas => canvas.style.visibility === 'visible').sort((a, b) => Number(b.style.zIndex) - Number(a.style.zIndex))[0]!
      small.imageSmoothingQuality = 'high'
      small.drawImage(front, 0, 0, 32, 18)
      return small.getImageData(0, 0, 32, 18).data.filter((_, i) => i % 4 < 3).reduce((a, b) => a + b)
    })
    await until('the picture', async () => (await box(page))['painted'] === 'picture', 5)
    const noon = await light(), set = (change: object): Promise<void> => page.evaluate(change => (window as unknown as { preview: { set(change: object): void } }).preview.set(change), change)
    await set({ hour: 22 })
    await until('the night', async () => await light() < noon * 0.6, 5)
    const night = await light()
    await set({ hour: 12, weather: { code: 63, cloud: 100, wind: { speed: 20, from: 200 }, temp: 9, unit: 'C', isDay: true, at: 1 } })
    await until('the rain', async () => { const now = await light(); return now > night * 1.1 && now !== noon }, 10)
    await set({ show: { view: 'above' }, weather: null })
    await Bun.sleep(7000)
    expect(!wrong.length, wrong.join('\n'))
    await page.close()
  },

  async 'a cast that is over before the home screen has left does not leave the sky standing'(browser) {
    const { page, wrong } = await open(browser, 'lite=1&hour=12&weather=partly')
    await until('the picture', async () => (await box(page))['painted'] === 'picture', 5)
    // A busy computer takes longer to say goodbye than a cast is made to wait for
    await page.addStyleTag({ content: '.screen-sky { --motion-depart: 4000ms !important }' })
    const last = (): Promise<string | undefined> => page.evaluate(() => (window as unknown as { preview: { actions: { what: string }[] } }).preview.actions.at(-1)?.what)
    await page.evaluate(() => (window as unknown as { preview: { cast(): void } }).preview.cast())
    await until('the black', async () => await last() === 'black', 3)
    await page.evaluate(() => (window as unknown as { preview: { end(): void } }).preview.end())
    await until('the home screen', async () => await last() === 'home', 5)
    await Bun.sleep(4500)
    const { behind } = await box(page)
    await page.evaluate(() => (window as unknown as { preview: { set(change: object): void } }).preview.set({ hour: 22 }))
    await until('the night', async () => (await box(page))['behind'] !== behind, 5)
    expect(!wrong.length, wrong.join('\n'))
    await page.close()
  },

  async 'the living sky takes over from the picture, stops for a cast and comes back'(browser) {
    const { page, wrong } = await open(browser, 'motion=full&quality=least&hour=16&weather=partly', SMALL)
    await until('the picture', async () => (await box(page))['painted'] === 'picture', 10)
    await until('the living sky', async () => (await box(page))['mode'] === 'full', 240)
    await page.evaluate(() => {
      const counted = window as unknown as { drawn: number }, { drawArrays } = WebGL2RenderingContext.prototype
      counted.drawn = 0
      WebGL2RenderingContext.prototype.drawArrays = function (...how) { counted.drawn++; drawArrays.apply(this, how) }
    })
    const drawn = (): Promise<number> => page.evaluate(() => (window as unknown as { drawn: number }).drawn)
    await until('a frame', async () => await drawn() > 0, 60)
    await page.evaluate(() => (window as unknown as { preview: { cast(): void } }).preview.cast())
    await until('the black', () => page.evaluate(() => (window as unknown as { preview: { actions: { what: string }[] } }).preview.actions.at(-1)?.what === 'black'), 60)
    await Bun.sleep(1500)
    const before = await drawn()
    await Bun.sleep(3000)
    expect(await drawn() === before, 'it goes on drawing behind a cast')
    await page.evaluate(() => (window as unknown as { preview: { end(): void } }).preview.end())
    await until('frames again', async () => await drawn() > before, 180).catch(async (error: Error) => { throw new Error(`${error.message}, and the scene says ${JSON.stringify(await box(page))}`) })
    expect((await box(page))['painted'] === 'sky', 'the living sky is not back')
    expect(!wrong.length, wrong.join('\n'))
    await page.close()
  },

  async 'a display that is turned, and one that slept for hours, show their sky at once'(browser) {
    const { page, wrong } = await open(browser, 'motion=full&quality=least&hour=16', SMALL)
    await until('the living sky', async () => (await box(page))['mode'] === 'full', 240)
    const size = (): Promise<number[]> => page.evaluate(() => { const { width, height } = document.querySelector<HTMLCanvasElement>('.sky-scene-sky')!; return [width, height] })
    for (const [width, height] of [[SMALL.height, SMALL.width], [SMALL.width, SMALL.height]] as const) {
      await page.setViewportSize({ width, height })
      await until(`${width} by ${height}`, async () => { const [w, h] = await size(); return w === width && h === height }, 30)
      expect((await box(page))['painted'] === 'sky', 'the picture has come back')
    }
    // Asleep: frames that are asked for do not come, and the clock has gone on when they do
    await page.evaluate(() => {
      const counted = window as unknown as { drawn: number }, { drawArrays } = WebGL2RenderingContext.prototype
      const next = window.requestAnimationFrame.bind(window), { now } = Date, held: FrameRequestCallback[] = []
      window.requestAnimationFrame = callback => held.push(callback)
      setTimeout(() => {
        counted.drawn = 0
        WebGL2RenderingContext.prototype.drawArrays = function (...how) { counted.drawn++; drawArrays.apply(this, how) }
        Date.now = () => now() + 5 * 3_600_000
        window.requestAnimationFrame = next
        held.forEach(next)
      }, 1500)
    })
    await until('frames after waking', () => page.evaluate(() => (window as unknown as { drawn?: number }).drawn! > 200), 90)
    expect((await box(page))['mode'] === 'full', 'the living sky has given up')
    expect(!wrong.length, wrong.join('\n'))
    await page.close()
  },

  async 'a graphics card that is lost leaves the picture, and the living sky comes back'(browser) {
    const { page } = await open(browser, 'motion=full&quality=least&hour=16', SMALL)
    await until('the living sky', async () => (await box(page))['mode'] === 'full', 240)
    await page.evaluate(() => document.querySelector<HTMLCanvasElement>('.sky-scene-sky')!.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext())
    await until('the picture', async () => { const { mode, painted, ended } = await box(page); return mode === 'pictures' && painted === 'picture' && ended === 'lost' }, 10)
    await until('the living sky again', async () => (await box(page))['mode'] === 'full', 240)
    await page.close()
  },

  async 'a sky that has kept up for a while and then was too slow is tried again, and one that never kept up is not'(browser) {
    // The scene of the display with an engine whose pictures cost nothing or, when it is told so, too much. The clock is made up, so that hours pass in seconds
    const run = async (keeps: number): Promise<string[]> => {
      const { page } = await open(browser, 'lite=1', SMALL), said: string[] = []
      await page.clock.install(); await page.clock.pauseAt(Date.now() + 1000)
      await page.evaluate(async () => {
        const kept = window as unknown as { dear: boolean; began: number }
        const [real, { default: scene }] = await Promise.all([import('/sky/index.js' as string), import('/screens/sky/scene/scene.js' as string)]), host = document.body.appendChild(document.createElement('div'))
        host.id = 'bench'; host.style.cssText = 'position:fixed;inset:0'; kept.dear = false; kept.began = 0
        const makeSky = async (canvas: HTMLCanvasElement): Promise<object> => {
          const gl = canvas.getContext('webgl2', { alpha: false })!; kept.began++
          return { gl, whole: Promise.resolve(), places: { hill: { at: [7000, 66, -27000], bearing: -100 }, above: { at: [0, 10600, 0], bearing: 8 } }, get quality() { return kept.dear ? 'least' : 'good' }, get cost() { return (kept.dear ? 60 : 4) + Math.random() }, bytes: 1,
            size(w: number, h: number) { canvas.width = w; canvas.height = h }, draw() { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.clearColor(0.2, 0.3, 0.5, 1); gl.clear(gl.COLOR_BUFFER_BIT) }, still: async () => {}, stop() {} }
        }
        const it = scene(host, { engine: async () => ({ ...real, makeSky }) })
        it.set({ now: new Date(), hour: null, place: null, weather: null, view: 'ground', lite: false, freeze: null, motion: 'full', quality: 'auto' }); it.start()
      })
      const mode = (): Promise<string> => page.evaluate(() => document.querySelector<HTMLElement>('#bench .sky-scene-box')!.dataset['mode'] ?? '')
      const step = async (dear: boolean, seconds: number): Promise<void> => { await page.evaluate(to => { (window as unknown as { dear: boolean }).dear = to }, dear); await page.clock.runFor(seconds * 1000); said.push(await mode()) }
      await step(false, 10 + keeps); await step(true, 20); await step(false, 200); await step(false, 130); await step(true, 20); await page.clock.fastForward(570_000); await step(false, 60)
      await page.close(); return said
    }
    const long = await run(130), short = await run(20)
    expect(long.join() === 'full,pictures,pictures,full,pictures,full', `after two minutes and more: ${long}`)
    expect(short.join() === 'full,pictures,pictures,pictures,pictures,pictures', `after twenty seconds: ${short}`)
  },
}

// Every sky there is, in the shapes of displays, with everything that the face can show.
const { STILLS } = await import(join(import.meta.dir, '../../apps/receiver-linux/stills/stills.mjs')) as { STILLS: { file: string; ask: string }[] }
const SHAPES: Record<string, { width: number; height: number; card: string }> = {
  television: { width: 1920, height: 1080, card: 'tall' }, 'small screen': { width: 1280, height: 720, card: 'wide' }, 'upright screen': { width: 1080, height: 1920, card: 'tall' },
}
for (const [shape, { width, height, card }] of Object.entries(SHAPES)) {
  tests[`can be read under every sky, on a ${shape}`] = async browser => {
    const bench = await browser.newPage(), faint: string[] = []
    // Every one on a television. The other shapes have their turn with the hours that differ most
    for (const { file, ask } of STILLS.filter(({ file }) => file.includes('-tall') === height > width).filter(({ file }) => shape === 'television' || /night|sunset|noon|day|evening/.test(file))) {
      const { page } = await open(browser, `lite=1&show_date=1&show_weather=detailed&placename=Chicago&place=41.88,-87.63&card=${card}&${ask}`, { width, height })
      await until(`the picture ${file}`, async () => (await box(page))['painted'] === 'picture', 10)
      await until('the black to lift', lifted(page), 10)
      // It takes 0.62 s over that
      await Bun.sleep(900)
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `${shape.replace(' ', '-')}-${file.replace('.webp', '.png')}`) })
      const texts = await read(page, bench)
      if (texts.length < 6) faint.push(`${file}: only ${texts.length} texts were found`)
      for (const { text, large, low, middle } of texts) if (middle < (large ? 3 : 4.5) || low < (large ? 2.4 : 3)) faint.push(`${file}: "${text}" stands at ${middle.toFixed(2)}, and its faintest part at ${low.toFixed(2)}`)
      await page.close()
    }
    await bench.close()
    if (faint.length) throw new Error(`\n    ${faint.join('\n    ')}`)
  }
}

if (SHOTS) mkdirSync(SHOTS, { recursive: true })
const word = process.argv[2] ?? '', browser = await chromium.launch({ args: ['--ignore-gpu-blocklist', ...(process.env['CHROMIUM_WEBGL_RENDERER'] ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])] })
let failed = 0
for (const [name, test] of Object.entries(tests)) {
  if (!name.includes(word)) continue
  const began = Date.now()
  try { await test(browser); console.log(`ok    ${name} (${((Date.now() - began) / 1000).toFixed(1)} s)`) }
  catch (error) { failed++; console.log(`FAIL  ${name}: ${error instanceof Error ? error.message : error}`) }
}
await browser.close()
await server.stop(true)
process.exit(failed ? 1 : 0)
