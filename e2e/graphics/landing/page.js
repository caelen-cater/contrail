// Draws the landing page's flight with the living sky, for the film tool: ?station=tops is the still of a station
// (finished with many passes), ?fly is the whole flight as the page flies it, two seconds at every station and two
// on the way to the next. &quality=best|good|low|least. The size of the window says whether it is the wide or the tall flight.
import * as lib from './sky/src/index.js'
import { momentOf, viewAt } from './way.js'

const ask = new URLSearchParams(location.search), canvas = document.querySelector('canvas')
canvas.width = innerWidth; canvas.height = innerHeight
const { stations } = await (await fetch('./flight.json')).json()
const tall = innerWidth < innerHeight * 0.8, ease = x => x * x * (3 - 2 * x), clamp = x => Math.min(1, Math.max(0, x))
const HOLD = 2, WAY = 2

/** The page's own state at a second of the flight. */
function stateAt(t) {
  const step = HOLD + WAY, i = Math.min(stations.length - 1, Math.floor(t / step)), into = t - i * step
  const to = into > HOLD && i < stations.length - 1 ? i + 1 : i, mix = to === i ? 0 : ease((into - HOLD) / WAY)
  const through = n => clamp((t - (n * step - WAY)) / (HOLD + 2 * WAY))
  return { from: i, to, mix, through, tall }
}
const alone = n => ({ from: n, to: n, mix: 0, through: () => 0.5, tall })

const film = { canvas, seconds: stations.length * (HOLD + WAY) - WAY }
film.ready = (async () => { film.sky = await lib.makeSky(canvas, { quality: ask.get('quality') ?? 'best', fade: 0 }); await film.sky.whole })()
film.ready.catch(error => console.error(error))
const station = stations.findIndex(one => one.id === ask.get('station'))
film.draw = async t => {
  if (station >= 0) return film.sky.still(momentOf(viewAt(stations, alone(station)), lib, film.sky.places, { clock: 0, aspect: innerWidth / innerHeight }), { passes: 24 })
  const at = (ask.has('from') ? Number(ask.get('from')) : 0) + t
  film.sky.draw(momentOf(viewAt(stations, stateAt(at)), lib, film.sky.places, { clock: at, aspect: innerWidth / innerHeight }))
}
window.film = film
