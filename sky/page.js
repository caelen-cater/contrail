// Plays one of the shots: index.html?shot=beside. For the film tool it waits to be asked for each picture.
// More words for the address: quality=best|good|low|least, crop=x,y (a piece of the picture of 1920 by 1080 at its full
// size), without=world,flights,weather, sound (looks after every pass for pixels that are no number), took (what the start costs), each=8 (so many pictures in one go, to measure),
// near=0.75,2 (the share of the pixels and the samples that land close by gets in every step).
import { makeSky, QUALITY } from './src/index.js'
import { SHOTS } from './shots.js'

const ask = new URLSearchParams(location.search), canvas = document.querySelector('canvas')
const play = !navigator.webdriver || ask.has('play'), scale = play ? devicePixelRatio : 1, width = Number(ask.get('w') ?? Math.round(innerWidth * scale)), height = Number(ask.get('h') ?? Math.round(innerHeight * scale))
canvas.width = width; canvas.height = height

if (ask.has('near')) for (const step of Object.values(QUALITY)) step.near = ask.get('near').split(',').map(Number)
const film = { canvas, took: {}, view: ask.get('shot') ?? 'beside' }
const momentAt = t => {
  const moment = SHOTS[film.view](t, film.sky)
  if (ask.has('crop')) { const [x, y] = ask.get('crop').split(',').map(Number); moment.piece = [x / 1920, y / 1080, width / 1920, height / 1080, 16 / 9] }
  return moment
}
// Whoever gives a shader nothing where it wants numbers is named, once.
if (ask.has('took')) for (const name of ['uniform1fv', 'uniform2fv', 'uniform3fv', 'uniform4fv']) {
  const real = WebGL2RenderingContext.prototype[name]; let told = false
  WebGL2RenderingContext.prototype[name] = function (at, v, ...rest) { if (!told && at && !v?.length) { told = true; console.warn(`${name} was given ${v}: ${new Error().stack.split('\n').slice(2, 7).map(line => line.trim().replace(/https?:\/\/[^/]*/, '')).join(' < ')}`) } return real.call(this, at, v, ...rest) }
}
const long = []
if (ask.has('took') && globalThis.PerformanceObserver?.supportedEntryTypes?.includes('longtask')) new PerformanceObserver(list => { for (const one of list.getEntries()) long.push(`${Math.round(one.duration)}@${Math.round(one.startTime)}`) }).observe({ entryTypes: ['longtask'] })
film.ready = (async () => {
  const start = performance.now(); let at = start
  film.sky = await makeSky(canvas, {
    quality: ask.get('quality') ?? 'best', fade: play ? 1500 : 0, parts: Object.fromEntries((ask.get('without') ?? '').split(',').filter(Boolean).map(name => [name, false])),
    first: ask.has('took') ? sky => { film.sky = sky; return momentAt(0) } : null,
    lap: name => { film.took[name] = Math.round(performance.now() - at); at = performance.now() },
  })
  if (ask.has('took')) { // when the first picture stands, and what holds the page up from then on
    const { gl } = film.sky, there = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush() // makeSky has drawn it
    while (gl.clientWaitSync(there, 0, 0) === gl.TIMEOUT_EXPIRED) await new Promise(done => setTimeout(done, 2))
    film.took.first = Math.round(performance.now() - start)
  }
  await film.sky.whole
  if (ask.has('passes')) watch(film.sky)
  if (ask.has('sound')) listen(film.sky)
  film.took.all = Math.round(performance.now() - start)
  if (ask.has('took')) console.warn(`took ${JSON.stringify(film.took)}, ${Math.round(film.sky.bytes / 1048576)} MB of textures, held up for ${long.join(' ')}`)
})()
film.ready.catch(error => console.error(error))
const script = []
film.draw = t => { for (let i = Number(ask.get('each') ?? 1) - 1; i >= 0; i--) { const start = performance.now(); film.sky.draw(momentAt(t - i / 240)); if (script.push(performance.now() - start) === 200 && ask.has('took')) console.warn(`script ${script.slice(20).sort((a, b) => a - b)[90].toFixed(1)} ms a frame in the middle`) } const wrong = film.sky.gl.getError(); if (wrong) console.error(`WebGL says ${wrong} at ${t}`) }
// Looks after every pass for pixels that are no number or an endless one, and says where the first of them are.
const listen = sky => {
  const { gl } = sky, found = {}; let frames = 0
  sky.watch = name => {
    if (name === 'film') { if (++frames % 30 === 0) console.warn(`sound after ${frames} frames: ${JSON.stringify(found)}`); return }
    const target = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), [, , w, h] = gl.getParameter(gl.VIEWPORT); if (!target) return
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target); if (gl.getParameter(gl.SAMPLES)) return
    const data = new Float32Array(4 * w * h); gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, data); if (gl.getError()) return void (found[name] = 'not readable')
    const it = found[name] ??= { frames: 0, pixels: 0, most: 0, first: [] }; let n = 0
    for (let i = 0; i < data.length; i++) { if (data[i] > it.most) it.most = Math.round(data[i]); if (Number.isFinite(data[i])) continue; const p = i >> 2; n++; if (it.first.length < 24 && n < 6) it.first.push([frames, p % w, h - 1 - Math.floor(p / w), w, h].join(',')); i |= 3 }
    it.pixels += n; if (n) it.frames++
  }
}
// What each piece of a frame costs, with a wait for the card after each of them.
const watch = sky => {
  const { gl } = sky, bytes = new Uint8Array(4), floats = new Float32Array(4), cost = {}; let since = 0, frames = 0
  const wait = () => { if (gl.getParameter(gl.FRAMEBUFFER_BINDING)) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, floats); else gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, bytes); gl.getError() }
  sky.watch = name => {
    wait(); const now = performance.now(); (cost[name] ??= []).push(now - since); since = now
    if (name === 'film' && ++frames === 120) console.warn(`${sky.quality} passes ` + JSON.stringify(Object.fromEntries(Object.entries(cost).map(([k, v]) => [k, Math.round(v.slice(8).sort((a, b) => a - b)[(v.length - 8) >> 1] * 10) / 10]))))
  }
}
film.moment = momentAt
window.film = film
if (play) film.ready.then(() => { const start = performance.now(), length = Number(ask.get('play')) || 6, go = now => { film.draw(((now - start) / 1000) % length); requestAnimationFrame(go) }; requestAnimationFrame(go) })
