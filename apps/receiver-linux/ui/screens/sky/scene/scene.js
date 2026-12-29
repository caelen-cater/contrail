// The sky behind the face. Finished pictures (pictures.js) are there at once and stay where a computer cannot do more;
// on one with a graphics card the living sky (live.js, on sky/src) takes over from them as soon as it is ready, and they
// come back when the card is lost. README.md in the folder above says what a scene is asked for.
import { makePictures } from './pictures.js'
import { lensOf, whenAndWhere } from './outlook.js'

const ARRIVE = 1400                  // the face comes in first, and has the display to itself for that
const OVER = 1500                    // milliseconds in which the living sky comes in over the picture
const OTHER = 6000                   // and one picture over another, when the weather or the view changes
const FEW = 8                        // the frames for that where every one is dear
const LEAVE = 60_000                 // how long a cast has to last before the card gets its memory back
const AGAIN = 8000                   // how long after a card was lost it is tried again
const PATIENCE = [3, 600_000]        // so many losses within so long, and the pictures stay for a while
const KEPT = 120_000                 // a sky that has kept up for so long was stopped by something else that kept the computer busy
const REST = [300_000, 86_400_000]   // so it is tried again after this long, and after twice as long each time, up to this
// The names that drawing with the processor goes by. WebKit gives none: there, and only there, the receiver says it (`lite`).
const SOFTWARE = /llvmpipe|softpipe|lavapipe|swiftshader|swrast|software|basic render/i
const LOW_SKY = 0.4                  // how far up the picture a low sun stands, as a share of the height
const SUN = 0.03                     // how much room it wants, as a share of the height

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v))
const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b
const css = rgb => `rgb(${rgb.map(v => Math.round(clamp(v) * 255)).join(' ')})`

/** Whether there is a graphics card that draws into half floats, by a look at a canvas that is thrown away. */
function capable() {
  const gl = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: true })
  if (!gl) return false
  const names = gl.getExtension('WEBGL_debug_renderer_info'), name = String(gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
  const able = Boolean(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))
  gl.getExtension('WEBGL_lose_context')?.loseContext()
  return able && !SOFTWARE.test(name)
}

/**
 * @param host an empty element that fills the display
 * @param lite a computer that is known not to be able to draw the living sky
 * @param onLook called when look() has something new to say
 * @param stills false where whoever asks has a first picture of its own, as a web page has: then there is a living sky or nothing
 * @param onShown called with true when the living sky has taken over, and with false when it has gone again
 * @param engine where the living sky comes from
 */
export default function scene(host, { lite: small = false, onLook = null, stills = true, onShown = null, engine = () => import('../../../sky/index.js') } = {}) {
  const box = document.createElement('div')
  box.className = 'sky-scene-box'
  box.style.cssText = `position:absolute;inset:0;z-index:0;overflow:hidden${stills ? ';background:#0a1020' : ''}`
  host.append(box)
  const pictures = makePictures(box), reduce = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null

  let world = { now: new Date(), hour: null, place: null, weather: null, view: 'ground', lite: small, freeze: null, motion: null, quality: null }
  let running = false, live = null, making = null, shown = false        // whether the living sky is what is seen
  let able = null, timer = 0, leaving = 0, wait = 0, losses = [], barred = 0, rest = REST[0], since = 0, proven = false, panes = [], gap = null, arrived = 0, turn = 0

  const note = (key, value) => { if (box.dataset[key] !== String(value)) box.dataset[key] = value }
  const tell = () => { if (onLook) queueMicrotask(() => { try { onLook() } catch (error) { console.warn('sky:', error.message) } }) }
  const frozen = () => world.freeze !== null && world.freeze !== undefined
  const lite = () => Boolean(world.lite || small)
  const wants = () => world.motion ?? (reduce?.matches ? 'calm' : 'full')
  /** Whether the living sky is for this display: what the scene was told, else what it finds. */
  function lively() {
    if (world.motion === 'still' || (lite() && !world.motion) || !box.clientWidth) return false
    return (world.motion ? true : (able ??= capable())) && performance.now() >= barred
  }
  /** How much moves: 'full', 'calm' (one finished sky after another) or 'still' (pictures). */
  const manner = () => (live && shown ? wants() : 'still')
  const aspect = () => box.clientWidth / box.clientHeight || 16 / 9
  const when = () => whenAndWhere({ ...world, now: world.now ?? new Date() }, aspect(), gap)

  // --- the pictures

  async function picture(softly) {
    if (shown || !running || !stills) return
    backdrop()
    const at = when(), there = await pictures.show({ view: at.view, weather: at.weather, height: at.sun.height, past: at.sun.past }, { softly: softly ? OTHER : 0, steps: FEW })
    if (there) { note('painted', 'picture'); tell() }
    return there
  }
  /** The colours of the hour stand behind everything, for the moment before a picture is there. */
  function backdrop() {
    const { top, ground } = guess(when().sun.height), next = `linear-gradient(${css(top)}, ${css(ground)} 90%, ${css(ground.map(v => v * 0.55))} 90%)`
    if (stills && box.dataset.behind !== next) { box.dataset.behind = next; box.style.background = next }
  }
  /** They follow the hours on the minute, in the same frame as the digits of the clock. */
  function minute() {
    clearTimeout(timer)
    if (!running || shown || frozen()) return
    timer = setTimeout(() => { world = { ...world, now: new Date() }; picture(true); minute() }, 60_000 - Date.now() % 60_000 + 25)
  }

  // --- the living sky

  async function enliven() {
    if (shown || making || !running || !lively()) return
    const mine = ++turn
    making = (async () => {
      if (!live) {
        const { makeLive } = await import('./live.js'), made = await makeLive(box, await engine(), { world: { ...world, motion: wants() }, gap, quality: world.quality ?? (world.motion ? 'good' : 'auto'), onLook: () => shown && tell(), onEnd: over })
        if (mine !== turn) { made.destroy(); return }
        live = made
      }
      live.set({ ...world, motion: wants() }); live.gap(gap); live.frost(panes)
      await live.first(() => running && mine === turn)
      if (mine !== turn || !live || !running) return
      show()
    })()
    try { await making } catch (error) { console.warn('sky: only pictures,', error.why ?? error.stack ?? error); if (mine === turn) over('failed') }
    if (mine === turn) making = null
  }
  /** The living sky is ready behind the picture, and comes in over it. */
  function show() {
    live.start()
    shown = true; since = performance.now()
    note('mode', frozen() ? 'frozen' : wants()); note('painted', 'sky')
    const ms = frozen() ? 0 : OVER, { canvas } = live
    canvas.style.transition = ms ? `opacity ${ms}ms linear` : 'none'
    canvas.style.opacity = 1
    clearTimeout(timer)
    timer = setTimeout(() => shown && pictures.clear(), ms + 200)
    tell(); onShown?.(true)
  }
  function dispose() { turn++; live?.destroy(); live = null; making = null; shown = false }
  /** For how long there will be pictures: until the display starts again where the sky has never kept up, and otherwise longer with every time. */
  function bar(now, kept) {
    if (kept > 3_600_000) rest = REST[0]
    proven ||= kept > KEPT
    barred = proven ? now + rest : Infinity
    rest = Math.min(rest * 2, REST[1])
  }
  /** The next try. */
  function later() {
    clearTimeout(wait)
    const left = barred - performance.now()
    if (running && left < Infinity) wait = setTimeout(enliven, Math.max(left + 50, AGAIN))
  }
  /** The card has gone, or is too slow, or could not begin: the pictures take the place of the living sky. */
  function over(why) {
    note('ended', why)
    const now = performance.now(), kept = shown ? now - since : 0
    if (why === 'lost') {
      losses = [...losses.filter(at => now - at < PATIENCE[1]), now]
      if (losses.length >= PATIENCE[0]) { losses = []; bar(now, Math.max(kept, KEPT + 1)) }
    } else bar(now, kept)
    onShown?.(false)
    if (!running) { dispose(); return }
    note('mode', 'pictures')
    // A sky that is only too slow stays until there is a picture under it
    shown = false; live?.stop()
    const gone = live
    live = null; turn++; making = null
    if (why !== 'slow') gone?.destroy()
    picture(false).then(() => { if (why === 'slow') gone?.destroy(); minute() })
    tell(); later()
  }

  // --- the face

  /**
   * Where in the width of the picture the low sun is best seen past the face: in the middle of the widest gap that the
   * face leaves open down to the horizon, or else where it reaches least far up. Null when the face has said nothing.
   */
  function openIn() {
    const w = box.clientWidth, h = box.clientHeight
    if (!w || !h || !panes.length) return null
    const EDGE = 0.1, { horizon } = lensOf('ground', w / h), low = panes.map(pane => ({ from: pane.x / w, to: (pane.x + pane.width) / w, top: 1 - pane.y / h, foot: 1 - (pane.y + pane.height) / h })).filter(pane => pane.top > horizon && pane.foot < LOW_SKY)
    const cuts = [...new Set([EDGE, 1 - EDGE, ...low.flatMap(pane => [pane.from, pane.to]).filter(x => x > EDGE && x < 1 - EDGE)])].sort((a, b) => a - b), runs = []
    for (let i = 0; i + 1 < cuts.length; i++) {
      const middle = (cuts[i] + cuts[i + 1]) / 2, reach = Math.max(0, ...low.filter(pane => pane.from < middle && pane.to > middle).map(pane => Math.min(pane.top, LOW_SKY))), before = runs.at(-1)
      if (before && Math.abs(before.reach - reach) < 0.005) before.to = cuts[i + 1]
      else runs.push({ from: cuts[i], to: cuts[i + 1], reach })
    }
    const room = SUN * h / w, wide = run => run.to - run.from, open = runs.filter(run => wide(run) > room * (run.reach ? 2 : 1.2))
    if (!open.length) return null
    const least = Math.min(...open.map(run => run.reach)), best = open.filter(run => run.reach < least + 0.005).sort((a, b) => wide(b) - wide(a))[0], air = Math.max(room, 0.05)
    if (least > 0) return clamp(0.5, best.from + air / 2, best.to - air / 2)
    return clamp((best.from + best.to) / 2, 0.2, 0.8)
  }

  function restart() {
    clearTimeout(timer); clearTimeout(wait)
    if (!running) return
    if (live) { live.set({ ...world, motion: wants() }); live.resize().then(() => live?.again()); if (shown) return }
    note('mode', frozen() && !lively() ? 'frozen' : 'pictures')
    picture(false).then(minute)
    if (!lively()) return later()
    wait = setTimeout(enliven, frozen() ? 0 : Math.max(0, arrived + ARRIVE - performance.now()))
  }
  reduce?.addEventListener?.('change', restart)

  return {
    set(next) {
      const way = w => JSON.stringify([w.freeze, Boolean(w.lite), w.motion]), news = w => JSON.stringify([w.hour, w.place, w.view, w.weather && [w.weather.code, w.weather.cloud, w.weather.wind]])
      const turned = way(next) !== way(world), changed = news(next) !== news(world)
      world = next
      live?.set({ ...world, motion: wants() })
      if (!running) return
      if (turned) { dispose(); restart() }
      else if (changed) { if (shown) live.again(); else picture(true) }
    },
    start() {
      clearTimeout(leaving)
      running = true; arrived = performance.now()
      if (live && shown) { live.resize(); live.start(); return }
      restart()
    },
    stop() {
      running = false
      clearTimeout(timer); clearTimeout(wait)
      live?.stop()
      // A film on the display can use what a sky has in the card's memory
      clearTimeout(leaving)
      leaving = setTimeout(dispose, LEAVE)
    },
    resize() { if (!running) return; if (shown) live.resize(); else { live?.resize(); picture(false) } },
    look() {
      const round = v => Math.round(v * 100) / 100, at = when(), seen = (shown ? live.look() : null) ?? pictures.look() ?? guess(at.sun.height)
      return {
        tone: seen.light > 0.55 ? 'day' : seen.light > 0.2 ? 'dusk' : 'night',
        light: round(seen.light), ground: css(seen.ground), top: css(seen.top), accent: css(seen.top.map(v => v + (1 - v) * 0.7)),
        sunHeight: Math.round(at.sun.height * 10) / 10, horizon: Math.round(at.horizon * 1000) / 1000,
        corners: Object.fromEntries(Object.entries(seen.corners).map(([name, { min, max, mean }]) => [name, { min: round(min), max: round(max), mean: round(mean) }])),
        motion: manner(),
      }
    },
    frost(next) {
      const list = (next ?? []).filter(pane => pane && pane.width > 0 && pane.height > 0).slice(0, 8)
      if (JSON.stringify(list) === JSON.stringify(panes)) return true
      panes = list
      const place = openIn()
      if (place !== null && (gap === null || Math.abs(place - gap) > 0.004)) { gap = place; live?.gap(gap) }
      live?.frost(panes)
      if (shown) live.again()
      else pictures.frost(panes)
      return true
    },
    destroy() {
      running = false
      for (const t of [timer, leaving, wait]) clearTimeout(t)
      reduce?.removeEventListener?.('change', restart)
      dispose(); box.remove()
    },
  }
}

/** What the picture is like before there is one, by how high the sun stands. */
function guess(height) {
  const day = clamp((height + 8) / 16), low = [0.03 + 0.6 * day, 0.05 + 0.66 * day, 0.1 + 0.68 * day], top = [0.02 + 0.18 * day, 0.03 + 0.34 * day, 0.08 + 0.52 * day], foot = luma(low), high = luma(top)
  return { light: foot, ground: low, top, corners: { name: { min: high * 0.8, max: high * 1.2, mean: high }, left: { min: foot * 0.8, max: Math.min(1, foot * 1.15), mean: foot }, right: { min: foot * 0.8, max: Math.min(1, foot * 1.15), mean: foot } } }
}
