// Plays one of the shots: index.html?shot=beside. For the film tool it waits to be asked for each picture.
// More words for the address: quality=best|good|low|least, crop=x,y (a piece of the picture of 1920 by 1080 at its full
// size), without=world,flights,weather, took (what the start costs), each=8 (so many pictures in one go, to measure).
import { makeSky } from './src/index.js'
import { SHOTS } from './shots.js'

const ask = new URLSearchParams(location.search), canvas = document.querySelector('canvas')
const play = !navigator.webdriver || ask.has('play'), scale = play ? devicePixelRatio : 1, width = Number(ask.get('w') ?? Math.round(innerWidth * scale)), height = Number(ask.get('h') ?? Math.round(innerHeight * scale))
canvas.width = width; canvas.height = height

const film = { canvas, took: {}, view: ask.get('shot') ?? 'beside' }
const momentAt = t => {
  const moment = SHOTS[film.view](t, film.sky)
  if (ask.has('crop')) { const [x, y] = ask.get('crop').split(',').map(Number); moment.piece = [x / 1920, y / 1080, width / 1920, height / 1080, 16 / 9] }
  return moment
}
const long = []
if (ask.has('took') && globalThis.PerformanceObserver?.supportedEntryTypes?.includes('longtask')) new PerformanceObserver(list => { for (const one of list.getEntries()) long.push(`${Math.round(one.duration)}@${Math.round(one.startTime)}`) }).observe({ entryTypes: ['longtask'] })
film.ready = (async () => {
  const start = performance.now(); let at = start
  film.sky = await makeSky(canvas, {
    quality: ask.get('quality') ?? 'best', fade: play ? 1500 : 0, parts: Object.fromEntries((ask.get('without') ?? '').split(',').filter(Boolean).map(name => [name, false])),
    lap: name => { film.took[name] = Math.round(performance.now() - at); at = performance.now() },
  })
  if (ask.has('took')) { // when the first picture stands, and what holds the page up from then on
    film.sky.draw(momentAt(0)); film.sky.gl.readPixels(0, 0, 1, 1, film.sky.gl.RGBA, film.sky.gl.UNSIGNED_BYTE, new Uint8Array(4)); film.took.first = Math.round(performance.now() - start)
  }
  await film.sky.whole
  if (ask.has('passes')) watch(film.sky)
  film.took.all = Math.round(performance.now() - start)
  if (ask.has('took')) console.warn(`took ${JSON.stringify(film.took)}, ${Math.round(film.sky.bytes / 1048576)} MB of textures, held up for ${long.join(' ')}`)
})()
film.ready.catch(error => console.error(error))
film.draw = t => { for (let i = Number(ask.get('each') ?? 1) - 1; i >= 0; i--) film.sky.draw(momentAt(t - i / 240)); const wrong = film.sky.gl.getError(); if (wrong) console.error(`WebGL says ${wrong} at ${t}`) }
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
