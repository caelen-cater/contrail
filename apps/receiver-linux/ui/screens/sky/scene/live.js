// The living sky on the display: sky/src draws it, and this decides which moment it shows, how often, and what goes from
// one weather or one view to the next. Everything follows from the time, so a display that wakes up shows the sky of that
// moment, with the trails of aircraft that crossed while nobody looked.
import { makeGlass } from './glass.js'
import { readLook } from './look.js'
import { bearingAt, outOf, pitchFor, standAt, turn, turned, whenAndWhere } from './outlook.js'

const RATE = 30                      // frames a second. Clouds that drift need no more
const EPOCH = Date.UTC(2026, 0, 1) / 1000
const GLIDE = 90                     // seconds from one report of the weather to the next: nobody in the room looks up
const ASKED = 240                    // two reports closer together than this are no change of the weather but of the question: another place
const DISSOLVE = 9000                // milliseconds from one view to the other
const LOOK = 4000                    // how often the face hears what is behind its words
const RENEW = 180_000                // how often a sky that stands still is made again
const GLASS = 0.034                  // how far frosted glass blurs, as a share of the display's shorter side
const ROWS = 2160
const BUDGET = 16                    // milliseconds of each frame's 33 that the graphics card may spend on the sky: the fan stays quiet
const MOST = 30                      // and what is too much even for the plainest sky
// Where the hill and the height over the clouds are in the world of this display, near enough for a first picture that
// nobody sees: the sky knows it only once its land is there.
const NEAR = { hill: { at: [6920, 92, -26530], bearing: -81 }, above: { at: [-1500, 10600, 0], bearing: 8 } }
const HOPELESS = 240                 // milliseconds a frame takes at first where there is no use in trying
const WARM = 4                       // the first frames, which say nothing of the later ones
const PROOF = 15_000                 // how long the sky may look for its step before anybody sees it
const TOO_SLOW = 58, WINDOW = 45, STRIKES = 4        // milliseconds from frame to frame, over so many frames, so many times

const smooth = t => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x) }

/**
 * @param box what the canvas is laid into
 * @param engine sky/src/index.js
 * @param options.world what the display knows as this begins, as `set` has it later, and `options.gap` as `gap` has it
 * @param options.onLook called when look() has something new to say
 * @param options.onEnd called with 'lost' when the graphics card has gone, and with 'slow' when it cannot keep up
 */
export async function makeLive(box, engine, { world, gap = null, quality = 'auto', seed = 11, onLook, onEnd }) {
  const canvas = document.createElement('canvas'), before = document.createElement('canvas')
  canvas.className = 'sky-scene-sky'; before.className = 'sky-scene-before'
  canvas.style.cssText = before.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block'
  canvas.style.opacity = 0; before.style.visibility = 'hidden'
  let ended = false
  const end = why => { if (!ended) { ended = true; onEnd(why) } }
  canvas.addEventListener('webglcontextlost', () => end('lost'))
  size()

  let panes = [], seen = null, known = ''
  let running = false, raf = 0, due = 0, timer = 0, asked = 0, heard = 0, last = 0, gaps = [], strikes = 0
  let report = null                  // { from, to, since }: the weather, and the one it comes from
  let way = null                     // how far the wind has carried the clouds
  let view = '', kept = null, drawn = false, shown = null, places = NEAR

  const frozen = () => world.freeze !== null && world.freeze !== undefined
  /** Whether nothing moves: a moment that is held, or somebody who asked for stillness. */
  const stands = () => frozen() || world.motion === 'calm'
  const seconds = () => (frozen() ? world.freeze : Date.now() / 1000 - EPOCH)

  // The first picture is made in slices while the sky begins, so that a cast that starts meanwhile need not wait for it
  const first = () => { const { moment } = momentAt(seconds()); report = null; return moment }
  const wait = quality === 'auto' ? await answerTime() : 0
  const sky = await engine.makeSky(canvas, { quality, seed, budget: BUDGET + wait, stays: true, fade: 0, first: stands() ? null : first, lap: made => { box.dataset.made = made } })
  // The land takes a few seconds longer than the sky, and the hill that this display stands on is on it.
  await sky.whole
  places = sky.places
  box.dataset.made = 'whole'
  const glass = makeGlass(canvas.getContext('webgl2'))
  box.append(canvas, before)

  function size() {
    const w = box.clientWidth, h = box.clientHeight
    if (!w || !h) return false
    const ratio = Math.min(globalThis.devicePixelRatio || 1, ROWS / Math.min(w, h))
    const cw = Math.max(2, Math.round(w * ratio)), ch = Math.max(2, Math.round(h * ratio))
    if (canvas.width === cw && canvas.height === ch) return false
    canvas.width = cw; canvas.height = ch
    return true
  }

  /** The weather as it is now, on its way from the last report to this one. */
  function weatherAt(t, when, bearing) {
    const day = Math.floor((when.at + when.place.lon * 240_000) / 86_400_000), said = JSON.stringify([world.weather && [world.weather.code, world.weather.cloud, world.weather.wind, world.weather.sky], when.view, day])
    if (report?.said !== said) {
      const to = weatherOf(engine, world.weather, day, when.view === 'above', bearing), at = world.weather?.at ?? 0
      // A sky that moves goes there slowly. Another view or another place is shown as it is.
      const glides = report && !frozen() && report.view === when.view && (day !== report.day || Math.abs(at - report.at) > ASKED * 1000)
      report = { said, to, at, day, view: when.view, since: t, from: glides ? report.now : null, now: to }
    }
    const share = report.from ? smooth((t - report.since) / GLIDE) : 1
    if (share >= 1) report.from = null
    const now = report.now = report.from ? engine.change(report.from, report.to, share) : report.to
    // The clouds are carried on from where they are: a wind that turns must not throw them across the sky
    if (frozen()) return now
    if (!way || t < way.t || t - way.t > ASKED) way = { t, at: now.wind.map(v => v * t) }
    else way = { t, at: way.at.map((v, i) => v + now.wind[i] * (t - way.t)) }
    return { ...now, way: way.at }
  }

  function momentAt(t) {
    // The heavens follow the clock on the wall; while a moment is held, so does the sun
    const when = whenAndWhere({ ...world, now: frozen() ? world.now : new Date() }, canvas.width / canvas.height, gap)
    const { at, bearing } = standAt(when.view, places), by = bearing - bearingAt(when.at, when.place, when.aside), weather = weatherAt(t, when, bearing)
    const flights = world.crossings === false ? [] : engine.traffic(t, { at, bearing, seed, from: when.view, wind: windAloft(when, bearing), damp: 0.3 + 0.6 * engine.luck(Math.floor(when.at / 86_400_000), 9) })
    return {
      when,
      moment: {
        time: t, weather, flights: world.craft === false ? flights.filter(flight => flight.unseen || flight.since > 260) : flights,
        camera: { position: at, forward: engine.towards(bearing, pitchFor(when.fov, when.horizon)), up: [0, 1, 0], fov: when.fov, moves: [0, 0, 0] },
        ...turned(engine.almanac(when.at, when.place.lat, when.place.lon), by),
      },
    }
  }

  function finish(now) {
    const k = canvas.width / box.clientWidth, clear = panes.filter(pane => pane.opacity > 0)
    // Asked before the glass is laid over: the words on it stand on glass, and the others on the sky
    if (now - asked > LOOK) { asked = now; glass.ask() }
    glass.draw(clear.map(pane => ({ x: pane.x * k, y: pane.y * k, width: pane.width * k, height: pane.height * k, radius: (pane.radius ?? 0) * k, opacity: pane.opacity })), GLASS * Math.min(canvas.width, canvas.height))
  }
  function hear() {
    const copy = glass.answer()
    if (!copy) return
    heard++
    seen = readLook(copy)
    const key = JSON.stringify(seen, (_, v) => (typeof v === 'number' ? Math.round(v * 50) : v))
    if (key !== known) { known = key; onLook?.() }
  }

  /** Keeps the picture that is there in front, and lets it go slowly from what is drawn under it. */
  function dissolve(ms) {
    if (!drawn) return
    before.width = canvas.width; before.height = canvas.height
    before.getContext('2d', { alpha: false }).drawImage(canvas, 0, 0)
    before.style.visibility = 'visible'
    kept?.cancel()
    kept = before.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, delay: 500, easing: 'ease-in-out', fill: 'both' })
    kept.finished.then(() => { before.style.visibility = 'hidden'; before.width = before.height = 1; kept = null }, () => {})
  }

  function draw(now) {
    const { when, moment } = momentAt(seconds())
    if (view && view !== when.view && !frozen()) {
      // The canvas keeps its picture only until the browser has shown it, so it is drawn once more to be copied
      sky.draw(shown); finish(now); dissolve(DISSOLVE)
    }
    view = when.view; shown = moment
    sky.draw(moment); finish(now); drawn = true; cost()
  }

  function frame(now) {
    raf = 0
    if (!running) return
    raf = requestAnimationFrame(frame)
    if (now < due - 4) return
    due = Math.max(due + 1000 / RATE, now + 500 / RATE)
    pace(now)
    draw(now)
    hear()
  }
  /**
   * What a frame of the present step takes the card, in ms, and nought until that is known. For a while after a change of
   * step the sky still tells what a frame of the last one took, and a dear step before says nothing against this one.
   */
  function cost() {
    if (sky.quality !== step) { step = sky.quality; stale = sky.cost }
    return sky.cost === stale ? 0 : sky.cost
  }
  let step = '', stale = 0
  /** Which step the sky has found, and what a frame of it takes, for whoever looks at the page. */
  const note = () => { box.dataset.quality = sky.quality ?? ''; box.dataset.cost = Math.round(Math.max(0, cost() - wait) * 10) / 10; box.dataset.answer = Math.round(wait * 10) / 10 }
  /** Whether the card is too busy even with the plainest step. */
  const tooMuch = () => quality === 'auto' && cost() > MOST + wait && sky.quality === 'least'
  /** Whether this computer keeps up. Only what lasts counts: every computer is busy with something else now and then. */
  function pace(now) {
    const since = now - last
    last = now
    if (since > 1000) { gaps = []; return }
    gaps.push(since)
    if (gaps.length < WINDOW) return
    const middle = gaps.sort((a, b) => a - b)[WINDOW >> 1]
    gaps = []
    strikes = middle > TOO_SLOW || tooMuch() ? strikes + 1 : 0
    box.dataset.pace = Math.round(middle); note()
    if (strikes >= STRIKES) end('slow')
  }

  /** One finished picture, for whoever asked for stillness and for pictures of the display. */
  async function still(softly) {
    const { when, moment } = momentAt(seconds())
    view = when.view; shown = moment
    if (softly && drawn) dissolve(DISSOLVE)
    await sky.still(moment, { passes: 24, budget: 8 })
    if (ended) return
    asked = -Infinity; finish(performance.now()); drawn = true
    // The copy comes when the card has done all of it, and the ink depends on it. A picture that is held is ready only then:
    // where the processor draws, that can take minutes
    const from = performance.now(), before = heard
    while (!ended && heard === before && performance.now() - from < (frozen() ? 1_800_000 : 2000)) { await new Promise(done => setTimeout(done, 20)); hear() }
  }

  function stop() { running = false; cancelAnimationFrame(raf); clearInterval(timer); raf = timer = 0; kept?.finish() }

  return {
    canvas,
    set(next) { world = next },
    /**
     * The first pictures, before anybody sees them. A sky that has yet to find out how finely this card can draw does so
     * here, behind the finished picture. One that is too much for it is never shown.
     * @param wanted says whether the display still wants a sky: a cast may have begun
     */
    async first(wanted) {
      if (stands()) return still(false)
      const began = performance.now(), took = []
      for (let i = 0; !ended; i++) {
        await new Promise(requestAnimationFrame)
        if (!wanted()) return
        const from = performance.now()
        // Each is finished before the next begins, so that what it takes is known and nothing piles up
        draw(from); await done(sky.gl); hear()
        // The first make things that later ones have, and a card may have to get ready for them. Where the next are still
        // this slow, a processor draws, whatever the browser says of it, and even the plainest sky would keep it busy for ever
        if (i >= WARM && i < WARM + 5) took.push(performance.now() - from)
        if (i === WARM + 4) {
          const middle = took.sort((a, b) => a - b)[2]
          box.dataset.first = Math.round(middle)
          if (quality === 'auto' && middle > HOPELESS) return end('slow')
        }
        if (quality === 'auto' && (i < WARM ? performance.now() - began > 2 * PROOF : took.some(ms => ms > 5 * HOPELESS))) return end('slow')
        const found = quality !== 'auto' || (cost() > 0 && (cost() <= BUDGET + wait || sky.quality === 'least'))
        const late = performance.now() - began > PROOF
        if (i >= (late ? 12 : 40) && seen && (found || late)) break
      }
      note()
      if (!ended && tooMuch()) end('slow')
    },
    start() {
      running = true; gaps = []; last = due = 0
      if (frozen()) return
      if (stands()) timer = setInterval(() => still(true), RENEW)
      else if (!raf) raf = requestAnimationFrame(frame)
    },
    stop,
    /** A canvas of another size is empty, so it is drawn at once. */
    async resize() {
      if (!size()) return
      sky.size(canvas.width, canvas.height)
      if (stands()) await still(false)
      else draw(performance.now())
    },
    frost(next) { panes = next },
    gap(next) { gap = next },
    /** Where nothing moves by itself, the picture is made again when something has changed. */
    async again() { if (stands()) await still(false) },
    /** One frame of a moment that is held, for whoever films the sky frame by frame. */
    frame(t) { world = { ...world, freeze: t }; draw(performance.now()) },
    look: () => seen,
    /** What the sky has in the card's memory. */
    bytes: () => sky.bytes,
    moment: () => shown,
    destroy() { ended = true; stop(); glass.stop(); sky.stop(); canvas.remove(); before.remove() },
  }
}

/** Once the card has drawn all that it was told to. */
async function done(gl) {
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
  gl.flush()
  while (sync && gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED) await new Promise(rest => setTimeout(rest, 1))
  gl.deleteSync(sync)
}

/**
 * How long it takes in this browser to hear that the card is done, when it had next to nothing to do, in ms. It comes on
 * top of whatever a frame is said to cost, and must not make a good card look like a poor one.
 */
async function answerTime() {
  const gl = document.createElement('canvas').getContext('webgl2'), took = []
  if (!gl) return 0
  for (let i = 0; i < 9; i++) {
    await new Promise(requestAnimationFrame)
    const from = performance.now()
    gl.clearColor(i / 9, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT)
    await done(gl)
    took.push(performance.now() - from)
  }
  gl.getExtension('WEBGL_lose_context')?.loseContext()
  return Math.min(12, took.sort((a, b) => a - b)[4])
}

/** The air up where aircraft fly, east and south: it carries old trails across the view, and off it above the clouds, where one could drift into the camera. */
function windAloft(when, bearing) {
  const [east, , south] = when.view === 'above' ? outOf(bearing, 9) : outOf(bearing + 118, 13)
  return [east, south]
}

/** What the sky is told of the weather. Where nobody has named a place it is fair, and not the same every day. */
function weatherOf(engine, report, day, above, bearing) {
  const luck = engine.luck(day, 3), wind = { speed: 8 + 18 * engine.luck(day, 5), from: 360 * engine.luck(day, 6) }
  const { sky, ...now } = report ?? { code: luck < 0.25 ? 1 : 2, cloud: 14 + 46 * luck, wind, temp: 16 }
  // The report's own high and low are the temperatures of the day. The sky means its clouds.
  const made = engine.weather({ ...now, high: undefined, low: undefined, ...sky }, { seed: 1 + day % 997, living: true, above })
  // The hill looks west, more or less, and the wind is meant for whoever stands there
  const [east, , south] = turn([made.wind[0], 0, made.wind[1]], bearing - 250)
  return { ...made, wind: [east, south] }
}
