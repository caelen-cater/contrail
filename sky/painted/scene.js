// The sky: a painted sky that follows the real day, with the aircraft and the trails that give Contrail its name.
//
// One canvas, drawn by the graphics card (stage.js). The sky itself (painted.js) is slow to paint, so it is painted
// into a picture that is not shown, a few rows at a time, and the display fades from each finished sky to the next:
// slow clouds need no more movement than that. Over the two skies the trails and the aircraft are drawn as corners at
// the display's own size (ribbons.js), and the frosted glass the face asks for.
//
// How much of this moves is one of three things:
//   full    a new sky about once a second and a frame for every step of an aircraft. A computer that cannot keep up
//           draws fewer frames, then paints its skies less often, and only then anything coarser.
//   calm    one finished sky at the display's own size, with the trails of its moment. It is made again for every
//           minute of the clock and comes in with three frames; between two minutes nothing runs at all.
//   still   the same thing smaller, slower and softer: for a small computer, and for a viewer who asked for no motion.
// The scene starts full and finds out by itself whether the display can be given frames cheaply (`judge`). Where it
// cannot, because the processor draws every one of them, a moving sky would stutter and keep a core busy all day, and
// the scene goes calm and stays calm for as long as the page lives. A display with no WebGL gets a still sky from a
// plain canvas (flat.js).
import { clamp, gapOf, mix, skyOf, smooth } from './almanac.js'
import { HALF, HORIZON, CAMERA, toCamera, toWorld } from './camera.js'
import { strengthFor } from './noise.js'
import { coloursOf, css } from './palette.js'
import { ribbons } from './ribbons.js'
import { SOFT, TINY, stage as makeStage } from './stage.js'
import { trafficAt } from './traffic.js'

const RAD = Math.PI / 180
/** Where a face has words, as shares of the picture: left, right, top, bottom. look() says how dark and how bright each is. */
const WORDS = { name: [0.03, 0.2, 0.02, 0.12], left: [0, 0.36, 0.77, 0.95], right: [0.66, 1, 0.5, 0.95] }
const EPOCH = Date.UTC(2026, 0, 1) / 1000          // the scene's clock counts from here, to keep its numbers small
// The clocks the shaders are given start again from nought, each on a period after which every noise that reads it is
// back where it was (painted.js says how to keep that true): the stars' twinkle, the slow change of the heaps' shape
// (which runs at 0.004 of the clock), and the age of the air a trail lies in.
const CLOCKS = { twinkle: 2550 * Math.PI, shape: 2560, trail: 102400 }
// And so do the drifts, which is also what keeps their fraction after months of wind.
const DRIFTS = { low: 32, high: 5120, closed: 2560, veil: 256 }
const MODES = ['full', 'calm', 'still']
const RENEW = { lite: 45_000, still: 60_000, flat: 40_000 }     // how often a still sky is painted again
// A calm one is made for every minute of the clock, and its first step is drawn at the moment the face's clock
// changes its digits, which is 30 ms after the minute (the scene aims a little before that, because a timer is a
// little late): the display then needs one frame for both. If the face ever picks another moment, that costs one
// frame a minute and nothing else.
const MINUTE = 60_000, TICK = 20
const STILL_FADE = 2600, FIRST_FADE = 700, STILL_STEP = 200    // milliseconds: a still sky comes in over the first, in steps of the last
const CALM_FADE = 1000, CALM_STEP = 334                         // a calm one in three steps: on a display that needs calm, every step costs a quarter of a second of a core
const SOON = 10_000                                             // a calm sky this young is not made again for the minute
// Before the first sky: the face comes in first, over the colours of the hour, and only then are the shaders made,
// which holds the page for a second where the processor has to do it. The scene waits this long for the face, longer
// while the face's glass still moves, and never longer than the last.
const ARRIVE = 700, AT_REST = 250, ARRIVE_MOST = 2500
const REVEAL = 600                                              // the first sky comes in over the colours of the hour
const LOST_WAIT = 1500                                          // a graphics card that is gone for less than this is not replaced by the plain sky
// How fine a painted sky is, as a share of the finest, and for how many seconds each one serves. A computer that
// needs longer for a sky moves down a rung, and back up when it has time. Never smaller than half the display.
const RUNGS = [[1, 1], [1, 2], [0.75, 2], [0.75, 3], [0.75, 4], [0.5, 4], [0.5, 8]]
const FINEST = 1080, FINEST_STILL = 720           // rows of a painted sky, at most, on a display of 16 to 9: any other shape gets as many pixels
const QUICK = 54                                  // rows of the first sky after a start, which is there at once
// Frames a second, for computers that cannot draw 30. Down to 12 nobody sees the difference. Under that an aircraft
// begins to move in steps, so if it is the drawing that costs, the canvas gets coarser first (COARSER); the last
// rates are for a computer where putting any picture on the display is what costs, which no coarser canvas helps.
const RATES = [30, 24, 20, 15, 12, 10, 8, 6, 4]
const FLUENT = 12
const COARSER = [1, 0.75, 0.5]
const SHARE = 0.3                                 // the part of its time the page may be held up by frames of the sky
const SKY_SHARE = 0.08                            // and the part of its time the graphics card may spend on painting skies
// What says that the processor draws every frame: the names software renderers give themselves. And where the browser
// gives no name: so many measurements in a row, over at least so long, in each of which a frame cost the page more
// than a smooth picture can afford.
const SOFTWARE = /llvmpipe|softpipe|lavapipe|swiftshader|swrast|software|basic render/i
const TRIAL = 5, TRIAL_SPAN = 2500, DEAR = SHARE * 1000 / FLUENT
const BUDGET = 10, REST = 4                       // milliseconds of sky that are painted at a time, and the least pause before the next
const BANDS = 24                                  // the height of a sky is this many bands, each with its own cost: the horizon is many times dearer than the top
const STILL_REST = 30                             // the same pause where no frames are drawn between
// A calm sky is painted in few long strips where the scene has seen what a frame costs the display: one that needs
// a tenth of a second and more for a frame of anything is held up by a strip of this length in nothing that could
// be seen, and many short strips, each of which wakes every core for a moment, cost such a computer a fifth more
// than few long ones.
const CALM_STRIP = 80
const MOON_SIZE = 0.027                           // about three times its real size: this is a picture, not a chart
const SUN_SIZE = 0.0125                           // and the sun's disc, nearer its real size: by day it is lost in its own glare anyway
// the colour of the sun's disc by its height in degrees
const DISC = [[-1, [1, 0.3, 0.14]], [0.2, [1, 0.4, 0.17]], [1.2, [1, 0.6, 0.24]], [2.4, [1, 0.82, 0.44]], [3.6, [1, 0.95, 0.72]], [8, [1, 0.98, 0.88]], [16, [1, 1, 0.96]]]
const GLASS = 3.4                                 // how far frosted glass blurs, in hundredths of the display's shorter side
const LOW_SKY = 0.4                               // how far up the picture a sun stands that the camera still holds (20 degrees), as a share of the height

const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b
const wrapped = (v, by) => ((v % by) + by) % by

/**
 * @param host an empty element that fills the display
 * @param lite a small computer: one still picture
 * @param onLook called when look() has something new to say, which is after every sky that is not simply the next one of a moving sky
 */
export default function scene(host, { lite: small = false, onLook = null } = {}) {
  const box = document.createElement('div')
  box.className = 'sky-scene-box'
  box.style.cssText = 'position:absolute;inset:0;z-index:0;overflow:hidden;background:#0a1020'
  const canvas = document.createElement('canvas')
  canvas.className = 'sky-scene-sky'
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;opacity:0'
  box.append(canvas)
  host.append(box)

  const reduce = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
  let world = { now: new Date(), hour: null, place: null, weather: null, lite: small, freeze: null, motion: null }
  let sky = skyOf(world), colours = coloursOf(sky)
  let gl = null
  let running = false, raf = 0, wait = 0, timer = 0
  let W = 0, H = 0, cw = 0, ch = 0            // the scene in CSS pixels, the canvas in its own
  let rung = 0, heavy = 0, light = 0, fell = 0, patience = 10_000     // which of RUNGS, how the last skies fared on it, when it last moved down, and how long it then waits before it tries a finer one
  let rate = 0, coarse = 0, cost = 4, slow = 0, quick = 0, sampled = 0, samples = 0, probe = null, due = 0
  let verdict = null, named = false, closing = false         // 'calm' once the scene has found the display dear, whether its name said so, and whether a moving sky is on its last fade
  let moved = false                                           // a measurement has said that frames are cheap here: only from then on is the sky shown moving
  const trial = []                                            // the measurements since the last one that said frames are cheap: [when, milliseconds a frame cost the page]
  const rests = []                                            // how long the last frames took that drew nothing
  let arrived = 0, rested = 0, revealed = false, whole = false     // when the shaders may be made, when the face's glass last moved, whether the canvas is seen, and whether it has had a whole sky
  let old = 0, fresh = 0                      // which two of the three skies are shown
  const shown = [null, null, null]            // what each was painted from: { t, sky, colours, uniforms }
  let fade = null                             // { began, span }: the fresh sky is coming in
  let job = null                              // the sky in the making
  // Milliseconds this computer needs to paint one pixel of sky: where it is painting just now (the foot of a sky with
  // heaps costs several times its top), and on average over a whole sky, which is what says how large a sky it can afford
  let pixelCost = 4e-5, skyCost = 4e-5
  const bands = new Float32Array(BANDS)       // and what a pixel cost in each band of the last sky, from the foot up
  let pressure = 1                            // how many times longer than the bands say the last strips took: the computer is busier than it was, or less busy
  let painted = 0, drew = 0, drawing = 4, holding = 0     // when rows were last painted, when a frame was last drawn, how long drawing one takes, and how long the display is busy with it after
  let seen = null                             // what the tiny copy of the sky in front said about the picture
  let faced = [], glass = [], dirty = false   // what the face said of itself, the panes of it that are glass, and whether a still picture has to be drawn again
  let drawn = [], resting = 0                 // the glass as the last frame drew it, and the timer that draws it where it has come to rest
  let backed = ''                             // the colours behind everything, as last written
  let away = false                            // the graphics card is gone, and may be back in a moment
  let flat = null                             // the plain canvases, where there is no shader
  let hold = null, wanted = null              // where in the width the low sun is held, and where the face's glass now says it should be
  const drift = { at: null, low: [0, 0], high: [0, 0], closed: [0, 0], veil: [0, 0] }
  // rain and snow (fall.js), the moon's map (moon.js) and the sky without a shader (flat.js) are fetched only on a display that needs them
  const lent = {}, asked = {}
  const fetched = (file, then) => { if (!asked[file]) asked[file] = import(file).then(module => { lent[file] = module; then?.(module) }).catch(error => console.warn('sky:', error.message)) }

  const lite = () => Boolean(world.lite || small)
  /** How much moves: what the scene was told, else stillness for a small computer and for a viewer who asked for it, else what it found out. */
  const manner = () => (MODES.includes(world.motion) ? world.motion : lite() || reduce?.matches ? 'still' : verdict ?? 'full')
  /** Whether the scene is still finding out what this display is. */
  const deciding = () => !verdict && !closing && manner() === 'full' && !MODES.includes(world.motion)
  const frozen = () => world.freeze !== null && world.freeze !== undefined
  const clock = () => (frozen() ? world.freeze : Date.now() / 1000 - EPOCH)
  const shader = () => Boolean(gl?.ready && !gl.lost)
  /** Whether the sky moves. */
  const moves = () => manner() === 'full' && !frozen() && shader()
  /**
   * Whether it is still held back: until the first measurement that says frames are cheap here, a scene that has to
   * find out for itself shows its sky standing still and draws only to measure. Where frames turn out dear, nobody
   * has then seen it stutter. With a graphics card this lasts a tenth of a second, before there is a sky to be seen.
   */
  const heading = () => deciding() && !moved
  /** How far apart the frames are that bring in a sky which does not move. */
  const step = () => (manner() === 'calm' ? CALM_STEP : STILL_STEP)
  /** How long after one measurement the next is due: often at first, seldom once the scene knows this computer. Timing a frame holds the page up for as long as it takes to draw. */
  const every = () => (heading() ? 500 : samples < 4 ? 400 : samples < 12 ? 1000 : 3000)

  try {
    gl = makeStage(canvas, () => running && restart(), () => running && lost())
    named = Boolean(gl) && SOFTWARE.test(gl.renderer)
  } catch (error) { console.warn('sky: no shader,', error.message); gl = null }
  /** Makes the shaders and draws once with each, so that the first frames that count are not the slow ones. */
  function prepare() {
    const began = performance.now()
    try { gl.make(); gl.warm(); note('made', Math.round(performance.now() - began)) }
    catch (error) { console.warn('sky: no shader,', error.message); gl = null }
  }

  /** The colours of the hour behind everything, for the moment before the first sky is painted and for a display that can paint none. */
  function backdrop() {
    const [low, haze, middle, high, zenith] = colours.sky.map(css)
    const next = `linear-gradient(${zenith}, ${high} 36%, ${middle} 61%, ${haze} 83%, ${low} 95.5%, ${css(colours.ground)})`
    // written only when it is another one: on a display where the processor draws, a write is a frame
    if (next !== backed) box.style.background = backed = next
  }
  const note = (key, value) => { if (box.dataset[key] !== String(value)) box.dataset[key] = value }
  /** Whoever picks the ink hears that there is a new picture to pick it from, once the scene is done with this turn. */
  const tell = () => { if (onLook) queueMicrotask(() => { try { onLook() } catch (error) { console.warn('sky:', error.message) } }) }

  /**
   * How far the wind has carried each kind of cloud, in the measure of the noise it is made of. While the scene runs
   * the clouds move on from where they were, so a change of wind turns them and does not throw them across the sky.
   */
  function drifted(t, at, grain) {
    const far = at.stream.map(v => v * 0.5), across = toCamera(at.wind, at.camera.turn)
    const pace = {
      low: [-at.wind[0] * grain, -at.wind[1] * grain],
      // thin cloud is combed along one direction: its noise is turned and stretched, and so is its drift
      high: [-(0.92 * far[0] + 0.39 * far[1]) * 0.34, -(-0.39 * far[0] + 0.92 * far[1]) * 1.25],
      closed: [-at.wind[0] * 0.42, -at.wind[1] * 0.42],
      veil: [-across[0] * 0.6, -across[1] * 0.6],
    }
    const step = drift.at === null ? Infinity : t - drift.at, anew = step < 0 || step > 120
    for (const kind in pace) drift[kind] = drift[kind].map((v, i) => wrapped(anew ? pace[kind][i] * t : v + pace[kind][i] * step, DRIFTS[kind]))
    drift.at = t
  }

  /**
   * Where in the width of the picture the low sun is best seen past the face. Where the face leaves the sky open down
   * to the horizon and the sun's disc has room: in the middle of the widest such gap between two of its panes, or
   * beside them. A display that is upright or nearly square may have no such place, and there the sun is held where
   * the face reaches least far up, at the end of that stretch nearer the middle of the picture, so that it is seen
   * for as long as can be before it goes down behind glass. Null when the face has said nothing.
   */
  function openIn(panes) {
    const w = box.clientWidth, h = box.clientHeight
    if (!w || !h || !panes.length) return null
    // only what stands where a low sun can stand counts, and not the outer tenth of the picture on either side
    const EDGE = 0.1, low = panes.map(pane => ({ from: pane.x / w, to: (pane.x + pane.width) / w, top: 1 - pane.y / h, foot: 1 - (pane.y + pane.height) / h })).filter(pane => pane.top > HORIZON && pane.foot < LOW_SKY)
    const cuts = [...new Set([EDGE, 1 - EDGE, ...low.flatMap(pane => [pane.from, pane.to]).filter(x => x > EDGE && x < 1 - EDGE)])].sort((a, b) => a - b)
    // stretches between two edges of panes, each with how far up the face reaches in it, as a share of the height
    const runs = []
    for (let i = 0; i + 1 < cuts.length; i++) {
      const middle = (cuts[i] + cuts[i + 1]) / 2, reach = Math.max(0, ...low.filter(pane => pane.from < middle && pane.to > middle).map(pane => Math.min(pane.top, LOW_SKY)))
      const last = runs[runs.length - 1]
      if (last && Math.abs(last.reach - reach) < 0.005) last.to = cuts[i + 1]
      else runs.push({ from: cuts[i], to: cuts[i + 1], reach })
    }
    // the disc at its largest, as a share of the width: at the open foot it wants a little air, over glass twice itself
    const disc = SUN_SIZE * 1.4 / HALF * h / w, air = Math.max(disc, 0.05)
    let best = null
    for (const run of runs) {
      const wide = run.to - run.from
      if (wide >= (run.reach === 0 ? disc * 1.15 : Math.max(disc * 2, 0.06)) && (!best || run.reach < best.reach - 0.005 || (Math.abs(run.reach - best.reach) <= 0.005 && wide > best.to - best.from))) best = run
    }
    if (!best) return null
    const middle = (best.from + best.to) / 2
    if (best.reach > 0) return clamp(0.5, best.from + air / 2, best.to - air / 2)
    // open sky that runs out to the side of the picture is no gap: the sun stays where it is held when there is no
    // face, or as near to that as the face lets it
    const beside = best.from === EDGE || best.to === 1 - EDGE
    return beside && best.to - best.from > 2 * air ? clamp(gapOf(w / h), best.from + air, best.to - air) : clamp(middle, 0.2, 0.8)
  }
  /** Takes the place the face leaves for the low sun as it is now. Says whether that is a new one. */
  function regap() {
    const gap = openIn(faced)
    if (gap === null || (wanted !== null && Math.abs(gap - wanted) <= 0.004)) return false
    wanted = gap
    sky = skyOf(world, box.clientWidth / box.clientHeight || 16 / 9, wanted); colours = coloursOf(sky)
    return true
  }
  /** Where the low sun is held at a moment. A change of the face's glass while the scene runs is followed no faster than the camera may turn. */
  function held(t) {
    if (wanted === null) return undefined
    if (hold === null || frozen() || hold.at === null || t < hold.at) hold = { x: wanted, at: t }
    else { const most = 0.0003 * (t - hold.at); hold = { x: hold.x + clamp(wanted - hold.x, -most, most), at: t } }
    return hold.x
  }

  /**
   * A new report comes every quarter of an hour, and a sky that took it over at once would change from one second to
   * the next: every cloud a third larger, or a blue sky shut. A sky that moves goes there over a minute and a half.
   * Two reports closer together than that are no change of the weather but of what is asked for, such as the place.
   */
  let given = null, until = 0
  function eased(at, t) {
    const said = world.weather?.at
    at.falls = at.snow > 0.02 ? 'snow' : at.rain > 0.4 ? 'rain' : at.rain > 0.02 ? 'drizzle' : ''
    if (given && moves() && t > given.t && t - given.t < 120) {
      if (said !== given.said) until = Number.isFinite(said) && Number.isFinite(given.said) && said - given.said > 240_000 ? given.t + 90 : 0
      if (t < until) {
        const part = (t - given.t) / (until - given.t), to = (was, is) => was + (is - was) * part
        for (const key of ['cover', 'closed', 'high', 'rain', 'snow', 'fog', 'storm']) at[key] = to(given.at[key], at[key])
        at.wind = at.wind.map((v, i) => to(given.at.wind[i], v))
        at.falls ||= given.at.falls
      }
    }
    given = { t, said, at }
    return at
  }

  /** Everything the sky's shader needs for one moment of the scene's clock (painted.js says what each number is), and the sky it was worked out from. */
  function valuesFor(t) {
    const at = eased(skyOf({ ...world, now: frozen() || !Number.isFinite(t) ? world.now ?? new Date() : new Date((t + EPOCH) * 1000) }, W / H || 16 / 9, held(t)), t)
    at.at = t
    const c = coloursOf(at), aspect = W / H || 16 / 9, sun = at.sun, moon = at.moon, turn = at.camera.turn
    const open = 1 - c.closed
    const flatSun = Math.hypot(sun.dir[0], sun.dir[2]) || 1
    // the moon's face is turned so that its lit side looks at the sun
    const facing = sun.dir[0] * moon.dir[0] + sun.dir[1] * moon.dir[1] + sun.dir[2] * moon.dir[2]
    const lean = sun.dir.map((v, i) => v - moon.dir[i] * facing), leanLength = Math.hypot(...lean) || 1, waxing = moon.phase < 0.5 ? 1 : -1
    const moonX = lean.map(v => v / leanLength * waxing)
    const moonY = [moon.dir[1] * moonX[2] - moon.dir[2] * moonX[1], moon.dir[2] * moonX[0] - moon.dir[0] * moonX[2], moon.dir[0] * moonX[1] - moon.dir[1] * moonX[0]]
    // by day the moon shows only once it has climbed out of the haze, and never beside the sun
    const moonUp = smooth(-2.5, 0.5, moon.height) * (moon.lit > 0.015 ? 1 : 0) * (1 - smooth(-4, 0, sun.height) * (1 - smooth(9, 17, moon.height)))
    // the clouds are lit by the sun until it is well down, then by the moon if there is one
    const lamp = sun.height > -7 ? sun.dir : moon.height > 0 ? moon.dir : [0, 1, 0]
    // under a sky that has closed there are no heaps to be seen
    const cover = at.cover * (1 - smooth(0.4, 0.9, at.closed))
    const grain = 1.95 - 0.5 * cover
    drifted(t, at, grain)
    // a storm is a slow swell of light far off in the cloud ahead, now and then: never a flash, and not at every beat
    const beat = Math.floor(t / 17), roll = n => { const v = Math.sin((beat + 31) * (12.9898 + n * 78.233)) * 43758.5453; return v - Math.floor(v) }
    const swell = roll(5) < 0.55 ? clamp((t - beat * 17 - roll(1) * 11) / 3.4) : 0
    const shine = smooth(-1.2, 2.5, sun.height) * (1 - c.closed * 0.92)
    // the sun's disc: white when it is high, then yellow, orange and red on its way down, a little larger and
    // squeezed flat by the air in its last degrees
    const disc = (i => (i < 0 ? DISC.length - 1 : i))(DISC.findIndex(([height]) => height >= sun.height)), lower = DISC[Math.max(0, disc - 1)], upper = DISC[disc]
    const between = upper === lower ? 0 : clamp((sun.height - lower[0]) / (upper[0] - lower[0]))
    const squeezed = 0.84 + 0.16 * smooth(0, 6, sun.height)
    // the sky of the stars, as three directions of the camera's: it is tilted by the latitude and turns with the hour
    const [turned, tilted] = at.stars.map(v => v * RAD), [tc, ts] = turn
    const east = [tc, 0, ts], south = [Math.sin(tilted) * ts, Math.cos(tilted), -Math.sin(tilted) * tc]
    const along = (a, b, ka, kb) => a.map((v, i) => v * ka + b[i] * kb)
    return {
      t, sky: at, colours: c, shine, stamp: stamp(world),
      uniforms: {
        uTan: [HALF * aspect, HALF], uCam: CAMERA, uTurn: turn,
        uSky: new Float32Array(c.sky.flat()), uGround: c.ground, uGlow: c.glow, uGlowLook: [c.glowAmount, c.glowHeight, smooth(12, 5, sun.height) * smooth(-4, -1, sun.height) * (1 - c.closed), 0],
        uSunCol: c.sun, uSun: [...sun.dir, shine], uSunFlat: [sun.dir[0] / flatSun, sun.dir[2] / flatSun],
        uSunDisc: lower[1].map((v, i) => mix(v, upper[1][i], between)),
        uSunLook: [SUN_SIZE * (1.4 - 0.4 * smooth(0, 8, sun.height)), 1 / (squeezed * squeezed) - 1, 0.3 + 0.7 * smooth(0, 10, sun.height), smooth(-1.6, -0.4, sun.height) * (1 - c.closed * 0.96)],
        uMoon: [...moon.dir, moon.phase], uMoonX: moonX, uMoonY: moonY,
        uMoonLook: [MOON_SIZE, moonUp * (1 - c.closed * 0.96) * (1 - 0.45 * c.daylight), gl?.moon ? 1 : 0, smooth(-7, -1, sun.height)],
        uLight: [...lamp, 1], uLightLay: toWorld([lamp[0], lamp[2]], turn),
        uLowLit: c.lowLit, uLowShade: c.lowShade, uHighLit: c.highLit, uHighShade: c.highShade,
        uCloud: [cover, at.closed, at.high, 0],
        uHeap: [grain, strengthFor(0.02 + 0.42 * cover ** 1.3), 0.38 + 0.24 * cover, 13],
        uWet: [at.rain, at.snow, at.fog, at.storm],
        uDrift: [...drift.low, ...drift.high], uDrift2: [...drift.closed, ...drift.veil],
        uTime: [t % CLOCKS.twinkle, t * 0.004 % CLOCKS.shape, t % CLOCKS.trail, 3],
        uNight: [c.stars * open * (1 - 0.35 * c.moonlight), c.moonlight, c.daylight, c.dark],
        uFlash: [...toWorld([(roll(2) - 0.5) * 12, 3.5 + roll(3) * 7], turn), at.storm * Math.sin(Math.PI * swell) ** 2 * 0.3 * (0.5 + 0.5 * roll(4))],
        uStarX: along(south, east, Math.cos(turned), -Math.sin(turned)), uStarY: along(south, east, Math.sin(turned), Math.cos(turned)),
        uStarZ: [-Math.cos(tilted) * ts, Math.sin(tilted), Math.cos(tilted) * tc],
      },
    }
  }

  /** The trails and aircraft of a moment, laid out for a picture of w by h pixels, lit as the sky `from` says, and `strong` of them showing. */
  function flightsAt(t, from, turn, w, h, strong, moving) {
    const c = from.colours, sunlit = smooth(-6.5, -2.5, from.sky.sun.height)
    const drawn = ribbons(trafficAt(t, from.sky, w / h), { W: w, H: h, turn }, {
      lit: c.highLit, sun: c.sun.map(v => v * from.shine), sunDir: from.sky.sun.dir, seen: strong, sunlit,
      body: c.highLit.map(v => v * 0.55 + 0.45), dark: c.sky[3].map(v => v * 0.6), t, moving,
    })
    return Object.assign(drawn, { turn, t: t % CLOCKS.trail, shade: c.highShade })
  }

  function measure() {
    W = box.clientWidth; H = box.clientHeight
    if (!(W > 0 && H > 0)) return false
    // never more than 2160 rows, whatever the display says of itself
    const ratio = Math.min(globalThis.devicePixelRatio || 1, 2160 / H) * COARSER[coarse]
    cw = Math.max(2, Math.round(W * ratio)); ch = Math.max(2, Math.round(H * ratio))
    return true
  }
  /** The size of a painted sky on a rung: never smaller than half the display in each direction. Only a moving sky is ever on another rung than the finest. */
  function paintedSize(on = moves() ? rung : 0) {
    const rows = H * Math.min(globalThis.devicePixelRatio || 1, 2160 / H), least = Math.ceil(rows / 2)
    // an upright display is not painted coarser than one that lies on its side
    const most = Math.max(least, Math.min(rows, Math.round((manner() === 'still' ? FINEST_STILL : FINEST) * Math.sqrt(16 / 9 * H / W))))
    const h = Math.round(clamp(most * RUNGS[on][0], least, most))
    return [Math.max(2, Math.round(h * W / H)), h]
  }
  /** How long a sky of a rung takes this computer, in milliseconds, painted a few rows at a time between frames. */
  const lasts = on => { const [w, h] = paintedSize(on); return skyCost * w * h / 0.3 }
  /** The first rung from `on` down on which a sky is painted well within its turn, and skies do not take more than their share of the graphics card. */
  const fitting = on => { while (on < RUNGS.length - 1 && (lasts(on) > RUNGS[on][1] * 800 || lasts(on) * 0.3 > RUNGS[on][1] * 1000 * SKY_SHARE)) on++; return on }
  /** How far the glass blurs, in pixels of a sky's blurred copy. */
  const spread = () => GLASS / 100 * Math.min(W, H) / H * SOFT[1]

  /** What the tiny copy of a finished sky says about the picture: the lower third, and the three places where words stand. */
  function read(tiny, from) {
    const [tw, th] = TINY, sum = [0, 0, 0]
    const places = Object.fromEntries(Object.keys(WORDS).map(name => [name, { min: 1, max: 0, sum: 0, count: 0 }]))
    for (let row = 0; row < th; row++) for (let col = 0; col < tw; col++) {
      const i = (row * tw + col) * 4, r = tiny[i] / 255, g = tiny[i + 1] / 255, b = tiny[i + 2] / 255
      const x = (col + 0.5) / tw, y = 1 - (row + 0.5) / th          // the copy's first row is the foot of the picture
      if (y > 2 / 3) { sum[0] += r; sum[1] += g; sum[2] += b }
      for (const name in WORDS) {
        const [x0, x1, y0, y1] = WORDS[name]
        if (x < x0 || x > x1 || y < y0 || y > y1) continue
        const l = luma(r, g, b), place = places[name]
        place.min = Math.min(place.min, l); place.max = Math.max(place.max, l); place.sum += l; place.count++
      }
    }
    const ground = sum.map(v => v / (tw * th / 3))
    const corners = Object.fromEntries(Object.entries(places).map(([name, { min, max, sum: all, count }]) => [name, { min, max, mean: all / count }]))
    return { ground, light: luma(...ground), corners, t: from.t, stamp: from.stamp, sky: from.sky, colours: from.colours }
  }
  // what a change of the world says about how the scene runs, and what it says about what the scene shows
  const way = w => `${w.freeze}|${Boolean(w.lite)}|${w.motion ?? ''}`
  const stamp = w => JSON.stringify([w.hour, w.place, w.weather && [w.weather.code, w.weather.cloud, w.weather.wind]])

  /** One frame on the canvas. */
  function draw(now, timed) {
    if (!shader() || !shown[fresh]) return
    const a = shown[old], b = shown[fresh], moving = moves() && !heading()
    // a sky that does not move comes in by whole steps, so that a late frame does not add one
    const f = !fade ? 1 : clamp(moving ? (now - fade.began) / fade.span : Math.round((now - fade.began) / step()) * step() / fade.span)
    const flights = []
    if (moving) {
      // the camera is where the two skies say, between them
      const bearing = (a.sky.camera.bearing + (wrapped(b.sky.camera.bearing - a.sky.camera.bearing + 180, 360) - 180) * f) * RAD
      flights.push(flightsAt(clock(), b, [Math.cos(bearing), Math.sin(bearing)], cw, ch, 1, true))
    } else {
      // a still picture has the trails of its own moment, and they fade with it
      if (f < 1) flights.push(flightsAt(a.t, a, a.sky.camera.turn, cw, ch, 1 - f, false))
      flights.push(flightsAt(b.t, b, b.sky.camera.turn, cw, ch, f, false))
    }
    const wet = b.sky.rain > 0.02 || b.sky.snow > 0.02
    let fall = null
    if (wet && lent['./fall.js']) {
      const across = toCamera(b.sky.wind, b.sky.camera.turn)[0]
      fall = lent['./fall.js'].falling({ kind: b.sky.falls, rain: b.sky.rain, snow: b.sky.snow, lean: -clamp(across / 0.008, -1, 1) * 0.36, moving, t: clock(), W: cw, H: ch })
      if (fall) gl.fall(fall.kind, lent['./fall.js'].tile)
    } else if (wet) fetched('./fall.js', () => { dirty = true; arrange(true) })
    const k = cw / W
    const panes = glass.map(pane => [pane.x * k, ch - (pane.y + pane.height) * k, pane.width * k, pane.height * k, Math.min(pane.radius ?? 0, pane.width / 2, pane.height / 2) * k, clamp(pane.opacity ?? 1)])
    gl.show({ old, fresh, mix: f, flights, panes, fall }, timed)
    dirty = false; drawn = glass
  }

  /** Paints one whole sky of the moment in one go, and shows it. `rows` makes it a small one. */
  function paintNow(rows) {
    const values = valuesFor(clock()), size = rows ? [Math.max(2, Math.round(rows * W / H)), rows] : paintedSize()
    const began = performance.now()
    gl.aim(0, ...size, values.uniforms); gl.paint(0, 0, size[1])
    // the small sky is also the first measure of this computer
    if (rows) pixelCost = skyCost = Math.max(2e-5, (performance.now() - began) / (size[0] * size[1]))
    seen = read(gl.finish(0, spread()), values); tell()
    shown[0] = values; old = fresh = 0; fade = null; job = null; whole = !rows
    note('painted', size.join('x'))
    draw(performance.now())
  }

  /**
   * Starts on the next sky. `lead` is how long from now, in milliseconds, it will be fully shown, `span` how long it
   * takes to come in, and `at`, where given, the moment by the page's clock before which it does not begin to.
   */
  function plan(lead, span, slowly, size = paintedSize(), at = 0) {
    const values = valuesFor(clock() + lead / 1000)
    const slot = [0, 1, 2].find(i => i !== old && i !== fresh)
    gl.aim(slot, ...size, values.uniforms)
    job = { slot, values, size, rows: 0, spent: 0, began: performance.now(), done: 0, lead, span, slowly, at, look: null }
  }
  /**
   * How many rows from row `from` this computer paints in `room` milliseconds. Rows do not cost the same: where the
   * far clouds crowd above the horizon a pixel takes many times what it takes at the top, and a strip measured by
   * the rows before it would hold the page up for as many times too long. So each band is counted at what it cost
   * in the last sky, times what the last strips say of how busy the computer is now, and at the cost of the last
   * strip where no sky has been there yet.
   */
  function rowsIn(room, from, w, h) {
    let rows = 0, left = room
    while (from + rows < h) {
      const band = Math.min(BANDS - 1, Math.floor((from + rows) * BANDS / h)), end = Math.min(h, Math.ceil((band + 1) * h / BANDS))
      const row = (bands[band] ? bands[band] * pressure : pixelCost) * w, fit = Math.floor(left / row)
      if (fit < end - from - rows) { rows += fit; break }
      left -= (end - from - rows) * row; rows = end - from
    }
    return Math.min(h - from, Math.max(4, rows))
  }
  /** A few rows of the sky in the making: as many as this computer paints in `room` milliseconds. */
  function paintSome(room = BUDGET) {
    if (!job || job.done || !shader()) return
    const began = performance.now(), [w, h] = job.size
    if (job.rows < h) {
      const rows = rowsIn(job.strip ?? (job.slowly ? room / 2 : room), job.rows, w, h)
      gl.paint(job.slot, job.rows, job.rows + rows)
      // some browsers tell the time to a millisecond only: a strip that seems to take none took a little
      const took = Math.max(0.3, performance.now() - began), each = took / (rows * w)
      pixelCost += (each - pixelCost) * 0.4
      let said = 0, known = true
      for (let band = Math.floor(job.rows * BANDS / h); band < Math.min(BANDS, Math.ceil((job.rows + rows) * BANDS / h)); band++) {
        // what the bands said this strip would take, for as many of its rows as lie in each
        const share = Math.min(job.rows + rows, (band + 1) * h / BANDS) - Math.max(job.rows, band * h / BANDS)
        if (bands[band]) said += bands[band] * share * w; else known = false
        bands[band] = bands[band] ? (bands[band] + each) / 2 : each
      }
      if (known && said > 0) pressure += (clamp(took / said, 0.25, 8) - pressure) * 0.4
      job.rows += rows; job.spent += took
      // A sky that is on the way to needing far longer than its turn is given up for a coarser or a rarer one at
      // once. How far along it is is judged by the work done, not by the rows: the first rows are the dearest.
      const sofar = performance.now() - job.began, along = Math.max(job.rows / h, Math.min(1, job.spent / (skyCost * w * h)))
      if (moves() && job.rows >= h / 6 && job.rows < h * 0.7 && sofar / along > RUNGS[rung][1] * 1500 && rung < RUNGS.length - 1 && !job.first && !job.calmly) {
        down(Math.max(rung + 1, fitting(rung + 1)))
        plan(job.lead, job.span, false)
      }
    } else {
      job.look = read(gl.finish(job.slot, spread()), job.values)
      job.done = performance.now()
    }
    painted = performance.now()
  }
  function down(to) {
    rung = to; heavy = light = 0
    patience = performance.now() - fell < 120_000 ? Math.min(patience * 2, 600_000) : 10_000
    fell = performance.now()
    note('renew', RUNGS[rung][1])
  }
  /** The finished sky comes in over the one in front. */
  function promote(now) {
    const { slot, values, span, look, size, began, done, spent, first, coarsely } = job
    // the first whole sky is the first true measure: the small one before it mostly measured the graphics card's reply
    skyCost = first ? spent / (size[0] * size[1]) : skyCost + (spent / (size[0] * size[1]) - skyCost) * 0.5
    note('cost', Math.round(skyCost * 1e6))
    const other = seen?.stamp !== look.stamp
    old = fresh; fresh = slot; shown[slot] = values; seen = look; whole = true
    fade = span > 0 ? { began: now, span } : null
    if (!fade) dirty = true
    job = null
    note('painted', size.join('x'))
    if (!moves()) {
      tell()
      if (coarsely) renew()
      else if (manner() === 'calm') ahead()
      return
    }
    // A sky that needs most of its turn to paint is too much for this computer: the next ones serve for longer, or
    // are coarser. When three skies in a row say that a finer rung would fit, it is tried, but after each step down
    // the scene waits longer before it tries again, so that it does not go up and down all day.
    if (first || other) tell()
    const turn = RUNGS[rung][1] * 1000, took = done - began, fits = fitting(0)
    heavy = took > turn * 0.85 || fits > rung ? heavy + 1 : 0
    light = fits < rung && took < turn * 0.5 ? light + 1 : 0
    if (heavy >= 2 && rung < RUNGS.length - 1) down(Math.max(rung + 1, fits))
    else if (light >= 3 && done - fell > patience) { rung = Math.max(fits, rung - 2); heavy = light = 0 }
    note('renew', RUNGS[rung][1])
    // the next one is fully shown when this one has come in and the next has too
    const next = RUNGS[rung][1] * 1000
    if (heading()) {
      // While nothing moves yet, the next sky is the one a calm scene would begin with, at the display's own size,
      // and it is kept back until the scene knows what it is.
      plan(span + 4000, next, false, paintedSize(0), Infinity)
      job.calmly = true
    } else plan(span + next, next, false)
  }

  /**
   * How many frames a second this computer can show in its share of the time.
   * @param took milliseconds the graphics card needs to draw a frame
   * @param held milliseconds a frame keeps the page from its next one, beyond what the display's own beat does
   */
  function pace(took, held) {
    cost += (Math.max(took, held) - cost) * (samples < 4 ? 0.6 : 0.3)
    drawing += (took - drawing) * 0.4; holding += (held - holding) * 0.4
    // a scene that is held back shows no frames yet, so there is nothing to make fewer or coarser
    if (heading()) return
    const can = SHARE * 1000 / cost, last = RATES.length - 1, fluent = RATES.indexOf(FLUENT)
    const fits = (i => (i < 0 ? last : i))(RATES.findIndex(r => r <= can * 1.05))
    slow = RATES[rate] > can ? slow + 1 : 0
    // a finer canvas again, when drawing it would still fit; else more frames, when they would: but while the canvas
    // is coarse, never more than are needed for a smooth picture
    const finer = coarse > 0 && took * (COARSER[coarse - 1] / COARSER[coarse]) ** 2 * RATES[rate] < SHARE * 1000 * 0.7
    quick = finer || (rate > (coarse > 0 ? fluent : 0) && RATES[rate - 1] <= can * 0.85) ? quick + 1 : 0
    if (slow >= 2) {
      slow = quick = 0
      if (RATES[rate] > FLUENT) rate = Math.min(fits, fluent)
      // drawing alone takes more than the share, even at a smooth rate: a coarser canvas is what helps
      else if (coarse < COARSER.length - 1 && took * FLUENT > SHARE * 1000 * 0.8) { coarse++; resized(); rate = fluent }
      else rate = Math.max(Math.min(rate + 1, last), fits)
    } else if (quick >= 10) {
      slow = quick = 0
      if (finer) { coarse--; resized() } else rate--
    }
    note('frames', RATES[rate]); note('frame', `${took.toFixed(0)}+${held.toFixed(0)}`)
  }
  /** The canvas gets a new size of its own: the skies stay as they are. */
  function resized() {
    if (!measure()) return
    gl.size(cw, ch)
    note('canvas', `${cw}x${ch}`)
  }

  /**
   * Whether this display can be given frames cheaply, from one more measurement.
   * @param held milliseconds a frame that was drawn kept the page from its next one, beyond what a frame that
   *   draws nothing takes: the middle one of three
   * @param least the same for the quickest of the three
   * @param took milliseconds the graphics card needed to draw one
   * With a graphics card all of them are next to nothing. Where the processor draws, every frame costs a twentieth
   * of a second or more, the sky stutters at a few frames a second and keeps a core busy all day for it: there
   * the moving sky is given up for a calm one. What counts is what a frame would cost on the coarsest canvas the
   * scene would go down to: a display that is only slow at its full size keeps its moving sky, coarser.
   * A page that is busy with something else (a start, a face that moves) makes frames slow too, but not every one
   * of them: so a measurement counts towards calm only if even its quickest frame was dear, and the count starts
   * again whenever the middle one was cheap. One slow moment cannot make five measurements say otherwise.
   */
  function judge(held, least, took, now) {
    const coarsest = took * (COARSER[COARSER.length - 1] / COARSER[coarse]) ** 2, dear = Math.max(held, coarsest)
    if (dear <= DEAR && !moved) {
      // frames are cheap here: from now on the sky moves, and the sky that was kept back is simply its next one
      moved = true
      if (job?.calmly) { job.calmly = false; job.at = 0 }
    }
    if (dear <= DEAR) trial.length = 0
    else if (Math.max(least, coarsest) > DEAR) trial.push([now, dear])
    note('trial', trial.length ? trial.slice(-TRIAL).map(([, d]) => Math.round(d)).join(' ') : `${dear <= DEAR ? 'cheap' : 'busy'} ${Math.round(dear)}`)
    if (trial.length < TRIAL || now - trial[0][0] < TRIAL_SPAN) return
    if (!moved) { settle(); return }
    // A sky that has been moving is let down gently: no new sky is begun, the fade that is under way is brought to
    // its end within a second, at the display's own size, and what then stands is what the first calm sky comes in over.
    closing = true; job = null
    if (coarse) { coarse = 0; resized() }
    if (fade) { const f = clamp((now - fade.began) / fade.span), span = Math.min(fade.span, CALM_FADE / Math.max(1e-3, 1 - f)); fade = { began: now - f * span, span } }
  }
  /** The scene is calm from here on. */
  function settle() {
    // a sky that was moving keeps its trails where the last frame drew them
    if (moved) { shown[fresh] = { ...shown[fresh], t: clock() }; old = fresh }
    closing = false; verdict = 'calm'; probe = null
    if (coarse) { coarse = 0; resized(); dirty = true }
    note('mode', 'calm'); note('judged', `frames ${trial.slice(-TRIAL).map(([, d]) => Math.round(d)).join(' ')}`)
    tell()
    if (job) {
      // the sky in the making is the first calm one: at once if it was kept back for this, and followed by a fine one if it is coarse
      const fine = paintedSize()
      Object.assign(job, { at: 0, span: whole ? CALM_FADE : 0, hurry: true, calmly: false, first: false, coarsely: job.size[1] < fine[1] })
      arrange()
    } else renew()
  }

  function frame(now) {
    raf = 0
    if (!running || !shader()) return
    if (probe) {
      // After a frame that was timed, two more are drawn on the very next frames of the page, and then a frame of
      // the page is only watched: the first three say how fast this display can take pictures one after the other,
      // the last how fast the page runs when it is given none. A single frame would not say: a display can swallow
      // one quickly and still need all the computer's strength for a dozen a second. While the scene has yet to find
      // out what this display is, a second frame is watched, and the quicker of the two counts.
      const step = ++probe.step, gone = now - probe.last
      probe.last = now
      if (step <= 3) probe.took.push(gone)
      if (step <= 2) { draw(now, false); drew = performance.now(); raf = requestAnimationFrame(frame); return }
      if (step === 3) { probe.each = (now - probe.at) / 3; raf = requestAnimationFrame(frame); return }
      if (step === 4) { probe.rest = gone; if (deciding()) { raf = requestAnimationFrame(frame); return } }
      const { drawing, each, rest, took } = probe
      probe = null
      // while the scene is held back the pause before the next measurement counts from here: it is when the sky gets painted
      if (heading()) sampled = now
      samples++; pace(drawing, Math.max(0, each - rest))
      if (step === 5 && deciding()) {
        // What a frame that was drawn took is the middle one of the three: the first is often swallowed at once
        // by a display that then makes the page wait for the next two, and one alone may have been held up by
        // anything. What a frame that draws nothing takes is the middle one of the last ten such frames: the first
        // of each two still pays for the frame before it, and a page that is busy with something of its own while
        // it is watched (the clock's digits change, the face comes in) is not the display's beat either.
        rests.push(rest, gone)
        if (rests.length > 10) rests.splice(0, rests.length - 10)
        const beat = [...rests].sort((a, b) => a - b)[(rests.length - 1) >> 1]
        took.sort((a, b) => a - b)
        judge(took[1] - beat, took[0] - beat, drawing, now)
      }
    }
    // what is shown moving, and what is only measured (a scene that is still held back)
    const flowing = moves() && !heading()
    // the last frame of a fade is the fresh sky alone
    if (fade && now - fade.began >= fade.span - (flowing ? 0 : step() / 2)) { fade = null; dirty = true }
    if (closing && !fade) { draw(now, false); settle(); return }
    if (job?.done && !fade && now >= job.at - 4) {
      promote(now)
      // a sky that does not move begins to come in with its first step, not with a frame that shows nothing new
      if (!flowing && fade) { due = now + step(); arrange(); return }
    }
    const timed = moves() && !closing && now - sampled > every()
    if (flowing || fade || dirty || timed) {
      const began = timed ? performance.now() : 0
      draw(now, timed)
      drew = performance.now()
      if (!revealed && whole) reveal(true)
      const gap = flowing ? 1000 / RATES[rate] : step()
      due = Math.max(due + gap, now + gap / 2)
      if (timed) { sampled = now; probe = { at: now, last: now, step: 0, each: 0, rest: 0, took: [], drawing: Math.max(0.5, performance.now() - began) }; raf = requestAnimationFrame(frame); return }
    }
    arrange()
  }
  /**
   * Sees to it that the next thing happens: a frame when one is due, rows of sky in the time between, and nothing at
   * all once a still picture is finished. `soon` asks for a frame at once.
   */
  function arrange(soon) {
    if (!running || !shader()) return
    if (soon) { clearTimeout(wait); wait = 0; due = 0; if (!raf) raf = requestAnimationFrame(frame) }
    if (raf || wait) return
    const now = performance.now(), moving = moves(), flowing = moving && !heading()
    // a sky that is finished ahead of its time waits for it, and nothing runs until then
    const ready = Boolean(job?.done) && !fade, early = ready ? job.at - now : 0
    const showing = flowing || fade || dirty || (ready && early <= 4)
    // a scene that is held back draws only to measure
    const measuring = moving && !flowing && !closing ? sampled + every() - now : Infinity
    const toFrame = showing ? due - now - (moving ? 8 : 0) : Math.min(ready ? early : Infinity, measuring)
    if (job && !job.done) {
      // Rows are painted between two frames, once the graphics card and the display are done with the last one: the
      // time the rows take is how this computer is measured, and nothing else should be in it. And only as many as
      // fit before the next frame, so that it is not late: unless that would leave the sky waiting for ever.
      const quiet = flowing ? drew + Math.max(drawing * 1.3 + holding * 1.2, 250 / RATES[rate]) : moving ? drew + drawing * 1.3 : 0
      // the sky a display waits for is painted with short pauses, every later one with long ones
      const toRows = Math.max(painted + (moving || job.hurry ? REST : STILL_REST), quiet) - now, room = Math.min(BUDGET, toFrame - toRows - 1)
      if (room >= 4 || now - painted > 300) { wait = setTimeout(() => { wait = 0; paintSome(Math.max(4, room)); arrange() }, Math.max(0, Math.min(toRows, toFrame))); return }
    }
    if (toFrame === Infinity) return
    // A sky that does not move is drawn at its moment and not on the page's next frame after it: whatever else on
    // the page changes at that moment (the clock's digits, on the minute) then goes to the display with it, in one frame.
    if (toFrame > 2) wait = setTimeout(() => { wait = 0; if (moves()) raf = requestAnimationFrame(frame); else frame(performance.now()) }, toFrame)
    else raf = requestAnimationFrame(frame)
  }

  /** Paints a sky that does not move again and lets it come in softly: at once, or not before `at` by the page's clock. */
  function renew(at = 0) {
    if (!running || !measure() || away || (gl && !gl.ready && !gl.lost)) return
    if (!shader()) { flatSky(true); return }
    if (job) return
    const calmly = manner() === 'calm', span = calmly ? CALM_FADE : STILL_FADE
    plan(Math.max(0, at - performance.now()) + span, span, !calmly && lite(), paintedSize(), at)
    if (calmly) job.strip = clamp(cost * 0.6, BUDGET, CALM_STRIP)
    arrange()
  }
  /**
   * A calm sky is made again for every minute of the clock, at the moment the clock's own digits change: the face
   * needs a frame then in any case. It is begun as long before the minute as this computer needs to paint it.
   */
  function ahead() {
    clearTimeout(timer)
    const [w, h] = paintedSize(), lead = clamp(skyCost * w * h * (1 + STILL_REST / clamp(cost * 0.6, BUDGET, CALM_STRIP)) * 2.5 + 1000, 2500, 30_000)
    const wall = Date.now()
    let minute = (Math.floor(wall / MINUTE) + 1) * MINUTE
    if (minute - wall < lead + SOON) minute += MINUTE
    timer = setTimeout(() => { timer = 0; renew(performance.now() + minute + TICK - CALM_STEP - Date.now()) }, minute - wall - lead)
  }
  /** The canvas is seen from its first whole sky on: that one comes in over the colours of the hour, which were there from the start. */
  function reveal(softly) {
    if (revealed) return
    revealed = true
    canvas.style.transition = softly ? `opacity ${REVEAL}ms linear` : 'none'
    canvas.style.opacity = 1
    // while it comes in, the page draws frames of its own, and a measurement would say that frames cost nothing
    if (softly) sampled = performance.now() + REVEAL
  }

  /** The sky without a shader: a still picture on a plain canvas, painted again now and then, the new one fading in over the old. */
  function flatSky(softly) {
    if (!lent['./flat.js']) { fetched('./flat.js', () => { if (running && !shader()) flatSky(false) }); return }
    if (!flat) {
      flat = { layers: [0, 1].map(() => Object.assign(document.createElement('canvas'), { className: 'sky-scene-flat' })), top: 0 }
      flat.layers.forEach(layer => { layer.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block'; box.append(layer) })
    }
    const back = flat.layers[1 - flat.top], front = flat.layers[flat.top], w = Math.round(W * 0.75), h = Math.round(H * 0.75)
    if (back.width !== w || back.height !== h) { back.width = w; back.height = h }
    const pen = back.getContext('2d'), values = valuesFor(clock())
    if (!pen) return
    const turn = values.sky.camera.turn, shift = toCamera(values.sky.wind, turn).map(v => v * values.t % 126)
    lent['./flat.js'].paintFlat(pen, w, h, values.sky, values.colours, values.uniforms, flightsAt(values.t, values, turn, w, h, 1, false), shift)
    // the browser fades them: nothing here draws a frame for it
    back.style.transition = 'none'; back.style.opacity = 1; back.style.zIndex = 1
    front.style.zIndex = 2; front.style.transition = softly ? `opacity ${STILL_FADE}ms linear` : 'none'; front.style.opacity = 0
    flat.top = 1 - flat.top
    // and what the picture is like is read from a small copy of it, as from a painted sky
    const small = document.createElement('canvas'), tiny = new Uint8Array(TINY[0] * TINY[1] * 4)
    small.width = TINY[0]; small.height = TINY[1]
    const copy = small.getContext('2d', { willReadFrequently: true })
    if (!copy) return
    copy.drawImage(back, 0, 0, TINY[0], TINY[1])
    const data = copy.getImageData(0, 0, TINY[0], TINY[1]).data
    for (let row = 0; row < TINY[1]; row++) tiny.set(data.subarray((TINY[1] - 1 - row) * TINY[0] * 4, (TINY[1] - row) * TINY[0] * 4), row * TINY[0] * 4)
    seen = read(tiny, values); tell()
    note('painted', `${w}x${h}`)
  }

  function halt() { cancelAnimationFrame(raf); clearTimeout(wait); clearTimeout(resting); clearTimeout(timer); clearInterval(timer); raf = 0; wait = 0; resting = 0; timer = 0; job = null; fade = null; probe = null; closing = false }
  function restart() {
    halt(); away = false
    if (!running || !measure()) return
    drift.at = null
    regap()
    if (hold) hold.at = null
    backdrop()
    if (gl && !gl.ready && !gl.lost) {
      // A picture that is held (a preview) is made at once. Otherwise the face has the display to itself first:
      // making the shaders stops the page, and that is not seen once the face stands still.
      const now = performance.now(), until = frozen() ? 0 : Math.min(Math.max(arrived + ARRIVE, rested + AT_REST), arrived + ARRIVE_MOST)
      if (now < until) { note('mode', 'arriving'); wait = setTimeout(() => { wait = 0; restart() }, until - now); return }
      prepare()
    }
    const drawn = shader(), mode = manner()
    canvas.style.visibility = drawn ? 'visible' : 'hidden'
    flat?.layers.forEach(layer => { layer.style.display = drawn ? 'none' : 'block' })
    note('mode', !drawn ? 'flat' : frozen() ? 'frozen' : mode)
    if (!drawn) {
      flatSky(false)
      if (!frozen()) timer = setInterval(renew, RENEW.flat)
      return
    }
    // only a moving sky is ever drawn coarser than the display
    if (mode !== 'full' && coarse) { coarse = 0; measure() }
    gl.size(cw, ch); note('canvas', `${cw}x${ch}`)
    if (!asked['./moon.js']) fetched('./moon.js', module => gl?.moonMap(module.default))
    if (frozen()) { paintNow(0); reveal(false); return }
    // A small sky at once, so that there is a picture and a first measure of this computer, and a whole one as soon
    // as it is painted. The very first whole sky is not faded in over the small one: the canvas itself comes in with it.
    paintNow(QUICK)
    due = performance.now()
    const softly = revealed ? FIRST_FADE : 0
    if (mode === 'full') {
      // on a computer that is slow at skies the first whole one is the coarsest, so that the picture is sharp soon
      note('renew', RUNGS[rung][1])
      plan(softly + 300, softly, false, lasts(rung) > 1200 ? paintedSize(RUNGS.length - 1) : paintedSize())
      job.first = true
    } else {
      // here too a computer that is very slow at skies gets a coarse one first, and the fine one straight after it
      const fine = paintedSize(), coarsely = skyCost * fine[0] * fine[1] > 3000
      plan(softly, softly, false, coarsely ? paintedSize(RUNGS.length - 1) : fine)
      job.first = job.hurry = true; job.coarsely = coarsely
      if (mode === 'still') timer = setInterval(renew, lite() ? RENEW.lite : RENEW.still)
    }
    arrange()
  }
  /** The graphics card is gone. It is often back within a moment: until then the colours of the hour stand in, and only after that the plain sky. */
  function lost() {
    halt(); away = true
    canvas.style.visibility = 'hidden'
    backdrop()
    wait = setTimeout(() => { wait = 0; restart() }, LOST_WAIT)
  }
  const onReduce = () => running && restart()
  reduce?.addEventListener?.('change', onReduce)
  // a display that changes its size without saying so still gets a sky that fits
  const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (running && box.clientWidth && (box.clientWidth !== W || box.clientHeight !== H)) restart() }) : null

  /** What the picture is like where nothing has been painted yet: worked out from the colours of the hour. */
  function guessed() {
    const c = colours, low = c.sky.slice(0, 3).map(v => luma(...v)), cloud = sky.cover > 0.05 && c.closed < 0.5 ? luma(...c.lowLit) : 0
    const near = smooth(22, 8, Math.abs(sky.sun.height - 6)) * smooth(-1.2, 2.5, sky.sun.height) * (1 - c.closed)
    const min = Math.min(...low, luma(...c.ground3)) * 0.92, max = Math.min(1, Math.max(...low, cloud, luma(...c.glow) * c.glowAmount) + 0.35 * near)
    const foot = { min, max, mean: (min + max) / 2 }, top = luma(...c.sky[4]), high = Math.min(1, top + (cloud ? 0.3 * (cloud - top) : 0))
    return { ground: c.ground3, light: c.light, corners: { name: { min: top, max: high, mean: (top + high) / 2 }, left: foot, right: foot } }
  }

  return {
    set(next) {
      const turned = way(next) !== way(world), news = stamp(next) !== stamp(world)
      world = next
      sky = skyOf(world, W / H || 16 / 9, wanted ?? undefined); colours = coloursOf(sky)
      // The colours behind the canvas show only while it has no sky. Once it has one they are left alone until the
      // scene starts again or loses its graphics card: under the canvas they would still be painted, a whole display of them.
      if (!whole || !shader()) backdrop()
      if (!running) return
      if (turned) restart()
      else if (frozen()) { if (news && shader() && measure()) paintNow(0); else if (news) restart() }
      else if (news && !moves()) renew()
    },
    start() {
      running = true; arrived = performance.now()
      if (named && !verdict) { verdict = 'calm'; note('judged', `name ${gl.renderer.slice(0, 80)}`) }
      trial.length = 0
      restart(); watch?.observe(box)
    },
    stop() { running = false; watch?.disconnect(); halt() },
    resize() { if (running) restart() },
    look() {
      const round = v => Math.round(v * 100) / 100
      // The picture as it was painted, also while the first sky of a new report is still being made: what stands on the
      // display is the old one. Before there is any, as the colours of the hour would have it.
      const known = seen && Math.abs(clock() - seen.t) < 240 ? seen : guessed()
      // A sky that does not move is described as it was painted, its sun and its colours too: what the face is told
      // then changes only when the picture does, and nothing touches the display in between.
      const from = known === seen && !moves() ? seen : { sky, colours }
      const side = ({ min, max, mean }) => ({ min: round(Math.min(min, max)), max: round(Math.max(min, max)), mean: round(mean) })
      return {
        tone: known.light > 0.55 ? 'day' : known.light > 0.2 ? 'dusk' : 'night',
        light: round(known.light),
        ground: css(known.ground),
        sunHeight: Math.round(from.sky.sun.height * 10) / 10,
        horizon: Math.round(HORIZON * 1000) / 1000,
        corners: Object.fromEntries(Object.entries(known.corners).map(([name, place]) => [name, side(place)])),
        falling: Boolean(shader() && lent['./fall.js'] && gl.able('wet') && (sky.rain > 0.02 || sky.snow > 0.02)),
        // two more colours a face may want to pick up: the top of the picture, and the light on the trails
        top: css(from.colours.sky[4]),
        accent: css(from.colours.highLit),
        // How much the sky moves. Where it is not 'full', every frame the page shows is dear, and a face should
        // not move anything by itself either: a digit that fades in for 700 ms costs such a display more than a sky.
        motion: manner(),
      }
    },
    frost(panes) {
      // before the shaders are made the answer is a promise: the glass is there with the first sky
      if (!gl || gl.lost || (gl.ready && !gl.able('pane'))) return false
      // A rectangle that is not solid at all is no glass, and nothing is drawn for it. It still says where the face
      // has something standing, which counts when the place of the low sun is chosen.
      const next = (panes ?? []).filter(pane => pane && pane.width > 0 && pane.height > 0).slice(0, 8)
        .map(({ x, y, width, height, radius, opacity }) => ({ x, y, width, height, radius, opacity }))
      if (JSON.stringify(next) === JSON.stringify(faced)) return true
      // glass that only creeps: the page shifts everything by a few pixels now and then, to spare the display
      const creeps = next.length === faced.length && next.every((pane, i) => {
        const was = faced[i]
        return pane.width === was.width && pane.height === was.height && pane.radius === was.radius && pane.opacity === was.opacity && Math.abs(pane.x - was.x) <= 2 && Math.abs(pane.y - was.y) <= 2
      })
      const clear = !glass.length
      faced = next; glass = next.filter(pane => pane.opacity > 0).slice(0, 4)
      const shifted = regap()
      // by day the face has no glass, and a card that has crept a few pixels changes nothing in the picture
      if (clear && !glass.length && !shifted) return true
      rested = performance.now()
      if (!shader()) return true
      if (shifted && running && frozen() && measure()) { paintNow(0); return true }
      // The face moves its glass on its own frames, and a moving sky follows on its very next one. Where the sky
      // stands still and the glass only creeps, the glass is let get a pixel ahead: on a display where the
      // processor draws, every frame that is not drawn is a saving. It is drawn in its place once it has moved
      // two pixels, and once it rests.
      dirty = true
      if (moves() && !heading()) arrange(true)
      else if (creeps && glass.length === drawn.length && glass.every((pane, i) => Math.abs(pane.x - drawn[i].x) < 2 && Math.abs(pane.y - drawn[i].y) < 2)) {
        clearTimeout(resting)
        resting = setTimeout(() => { resting = 0; if (dirty && running && shader()) draw(performance.now()) }, AT_REST)
      } else if (running && shown[fresh]) {
        // A sky that stands still is drawn again here and now, not on the page's next frame: the face has just
        // moved its glass, and both then go to the display in one frame instead of two.
        draw(performance.now())
      }
      return true
    },
    destroy() {
      running = false; halt(); watch?.disconnect()
      reduce?.removeEventListener?.('change', onReduce)
      gl?.destroy(); box.remove()
    },
  }
}
