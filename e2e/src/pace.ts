/**
 * How the living sky of the home screen keeps up on the computer that this runs on, as a display has it: 1920x1080,
 * quality found by itself, one weather after another. Says which step was found, how long the graphics card takes for a
 * frame, and how long from one frame to the next.
 *
 *   bun src/pace.ts [<seconds for each>]
 */
import { extname, join, normalize } from 'node:path'
import { chromium, type Page } from 'playwright'

const UI = join(import.meta.dir, '../../apps/receiver-linux/ui'), SECONDS = Number(process.argv[2] ?? 25)
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webp': 'image/webp' }
const server = Bun.serve({
  port: 0, hostname: '127.0.0.1',
  async fetch(request) {
    const path = normalize(decodeURIComponent(new URL(request.url).pathname)), file = Bun.file(join(UI, path))
    if (path.includes('..') || !await file.exists()) return new Response(null, { status: 404 })
    return new Response(file, { headers: { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' } })
  },
})
const browser = await chromium.launch({ args: ['--ignore-gpu-blocklist', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])] })

const SCENES = ['hour=16&weather=2&cloud=42', 'hour=16&view=above', 'hour=18.6&weather=2&cloud=42', 'hour=21.6&weather=2&cloud=42', 'hour=14&weather=3&cloud=100', 'hour=14&weather=63&cloud=100', 'hour=14&weather=73&cloud=100', 'hour=16&weather=95&cloud=80', 'hour=18.6&view=above']
// As a display does it, and then the steps one by one for the views that are seen most, to know what each takes here
const TRIES = [...SCENES, ...['good', 'low', 'least'].flatMap(quality => [SCENES[0], SCENES[1], SCENES[5]].map(scene => `${scene}&motion=full&quality=${quality}`))]

/** From one frame that was drawn to the next, for some seconds, and the longest time that the page was busy. */
const watch = (page: Page): Promise<{ gaps: number[]; long: number }> => page.evaluate(async seconds => {
  const { drawArrays } = WebGL2RenderingContext.prototype, gaps: number[] = []
  let drawn = false, last = 0, long = 0
  WebGL2RenderingContext.prototype.drawArrays = function (...how) { drawn = true; drawArrays.apply(this, how) }
  new PerformanceObserver(list => { for (const { duration } of list.getEntries()) long = Math.max(long, duration) }).observe({ type: 'longtask' })
  const until = performance.now() + seconds * 1000
  while (performance.now() < until) {
    const now = await new Promise<number>(requestAnimationFrame)
    if (drawn) { if (last) gaps.push(now - last); last = now; drawn = false }
  }
  return { gaps: gaps.sort((a, b) => a - b), long }
}, SECONDS)
const say = ({ gaps, long }: { gaps: number[]; long: number }): string => {
  const at = (share: number): number => Math.round(gaps[Math.floor((gaps.length - 1) * share)] ?? 0)
  return `${(gaps.length / SECONDS).toFixed(1)} frames a second, ${at(0.5)} ms from one to the next, one in twenty over ${at(0.95)}, the longest ${at(1)}; longest work of the page ${Math.round(long)} ms`
}

// What this browser on this computer manages at best: a canvas of the same size with nothing on it but a colour
const bare = async (): Promise<void> => {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
  await page.setContent('<body style="margin:0"><canvas width="1920" height="1080"></canvas>')
  await page.evaluate(() => {
    const gl = document.querySelector('canvas')!.getContext('webgl2', { alpha: false })!, program = gl.createProgram()!
    for (const [kind, text] of [[gl.VERTEX_SHADER, 'void main() { gl_Position = vec4(gl_VertexID == 1 ? 3 : -1, gl_VertexID == 2 ? 3 : -1, 0, 1); }'], [gl.FRAGMENT_SHADER, 'precision highp float; uniform float t; out vec4 c; void main() { c = vec4(t, .4, .7, 1); }']] as const) {
      const shader = gl.createShader(kind)!
      gl.shaderSource(shader, `#version 300 es\n${text}`); gl.compileShader(shader); gl.attachShader(program, shader)
    }
    gl.linkProgram(program); gl.useProgram(program)
    let due = 0
    const frame = (now: number): void => { requestAnimationFrame(frame); if (now < due - 4) return; due = Math.max(due + 1000 / 30, now + 500 / 30); gl.uniform1f(gl.getUniformLocation(program, 't'), now / 1000 % 1); gl.drawArrays(gl.TRIANGLES, 0, 3) }
    requestAnimationFrame(frame)
  })
  console.log(`only a colour, thirty times a second: ${say(await watch(page))}`)
  await page.close()
}

await bare()
for (const query of TRIES) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
  page.on('pageerror', error => console.log(`  ${error}`))
  page.on('console', line => { if (line.type() === 'error' || line.text().startsWith('sky:')) console.log(`  ${line.text().slice(0, 300)}`) })
  const began = Date.now()
  await page.goto(`http://127.0.0.1:${server.port}/preview.html?screen=sky&tools=0&${query}`)
  const box = (): Promise<Record<string, string | undefined>> => page.evaluate(() => ({ ...document.querySelector<HTMLElement>('.sky-scene-box')?.dataset }))
  while ((await box())['mode'] !== 'full' && !(await box())['ended'] && Date.now() - began < 90_000) await Bun.sleep(100)
  const came = (Date.now() - began) / 1000, { mode, ended, ...begin } = await box()
  if (mode !== 'full') { console.log(`${query}: pictures after ${came.toFixed(1)} s${ended ? `, because the sky was ${ended}` : ''} (${JSON.stringify(begin)})`); await page.close(); continue }
  const seen = say(await watch(page)), { quality, cost, answer, first, ended: later } = await box()
  console.log(`${query}: there after ${came.toFixed(1)} s, a first frame ${first} ms; step ${quality}, ${cost} ms of the card and ${answer} until that is heard; ${seen}${later ? `; then ${later}` : ''}`)
  await page.close()
}
await bare()
await browser.close()
server.stop(true)
process.exit(0)
