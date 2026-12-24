// The sky: a painted sky that follows the real day, with the aircraft and the trails that give Contrail its name.
//
// One canvas, drawn by the graphics card (stage.js). The sky itself (painted.js) is slow to paint, so it is painted
// into a picture that is not shown, a few rows at a time, about once a second, and the display fades from each
// finished sky to the next: slow clouds need no more movement than that. Over the two skies the trails and the
// aircraft are drawn as corners on every frame, at the display's own size (ribbons.js), and the frosted glass the
// face asks for. A computer that cannot keep up draws fewer frames, then paints its skies less often, and only then
// anything coarser. A small computer, or a viewer who has asked for no motion, gets one finished picture that is made
// again now and then, and a display with no WebGL gets the same from a plain canvas (flat.js).
import { clamp, mix, skyOf, smooth } from './almanac.js'
import { HALF, HORIZON, CAMERA, toCamera, toWorld } from './camera.js'
import { strengthFor } from './noise.js'
import { coloursOf, css } from './palette.js'
import { ribbons } from './ribbons.js'
import { SOFT, TINY, stage as makeStage } from './stage.js'
import { trafficAt } from './traffic.js'

const RAD = Math.PI / 180
const EPOCH = Date.UTC(2026, 0, 1) / 1000          // the scene's clock counts from here, to keep its numbers small
// The clocks the shaders are given start again from nought, each on a period after which every noise that reads it is
// back where it was (painted.js says how to keep that true): the stars' twinkle, the slow change of the heaps' shape
// (which runs at 0.004 of the clock), and the age of the air a trail lies in.
const CLOCKS = { twinkle: 2550 * Math.PI, shape: 2560, trail: 102400 }
// And so do the drifts, which is also what keeps their fraction after months of wind.
const DRIFTS = { low: 32, high: 5120, closed: 2560, veil: 256 }
const RENEW = { lite: 45_000, calm: 60_000, flat: 40_000 }      // how often a still sky is painted again
const STILL_FADE = 2600, FIRST_FADE = 700, STILL_STEP = 200    // milliseconds: a still sky comes in over the first, in steps of the last
// How fine a painted sky is, as a share of the finest, and for how many seconds each one serves. A computer that
// needs longer for a sky moves down a rung, and back up when it has time. Never smaller than half the display.
const RUNGS = [[1, 1], [1, 2], [0.75, 2], [0.75, 3], [0.75, 4], [0.5, 4], [0.5, 8]]
const FINEST = 1080, FINEST_STILL = 720           // rows of a painted sky, at most
const QUICK = 54                                  // rows of the first sky after a start, which is there at once
// Frames a second, for computers that cannot draw 30. Down to 12 nobody sees the difference. Under that an aircraft
// begins to move in steps, so if it is the drawing that costs, the canvas gets coarser first (COARSER); the last
// rates are for a computer where putting any picture on the display is what costs, which no coarser canvas helps.
const RATES = [30, 24, 20, 15, 12, 10, 8, 6, 4]
const FLUENT = 12
const COARSER = [1, 0.75, 0.5]
const SHARE = 0.3                                 // the part of its time the page may be held up by frames of the sky
const SKY_SHARE = 0.08                            // and the part of its time the graphics card may spend on painting skies
const BUDGET = 10, REST = 4                       // milliseconds of sky that are painted at a time, and the least pause before the next
const STILL_REST = 30                             // the same pause where no frames are drawn between
const MOON_SIZE = 0.027                           // about three times its real size: this is a picture, not a chart
const SUN_SIZE = 0.0125                           // and the sun's disc, nearer its real size: by day it is lost in its own glare anyway
// the colour of the sun's disc by its height in degrees
const DISC = [[-1, [1, 0.3, 0.14]], [0.2, [1, 0.4, 0.17]], [1.2, [1, 0.6, 0.24]], [2.4, [1, 0.82, 0.44]], [3.6, [1, 0.95, 0.72]], [8, [1, 0.98, 0.88]], [16, [1, 1, 0.96]]]
const GLASS = 3.4                                 // how far frosted glass blurs, in hundredths of the display's shorter side

const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b
const wrapped = (v, by) => ((v % by) + by) % by

export default function scene(host, { lite: small }) {
  const box = document.createElement('div')
  box.className = 'sky-scene-box'
  box.style.cssText = 'position:absolute;inset:0;z-index:0;overflow:hidden;background:#0a1020'
  const canvas = document.createElement('canvas')
  canvas.className = 'sky-scene-sky'
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block'
  box.append(canvas)
  host.append(box)

  const calm = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
  let world = { now: new Date(), hour: null, place: null, weather: null, lite: small, freeze: null }
  let sky = skyOf(world), colours = coloursOf(sky)
  let gl = null
  let running = false, raf = 0, wait = 0, timer = 0
  let W = 0, H = 0, cw = 0, ch = 0            // the scene in CSS pixels, the canvas in its own
  let rung = 0, heavy = 0, light = 0, fell = 0, patience = 10_000     // which of RUNGS, how the last skies fared on it, when it last moved down, and how long it then waits before it tries a finer one
  let rate = 0, coarse = 0, cost = 4, slow = 0, quick = 0, sampled = 0, samples = 0, probe = null, due = 0
  let old = 0, fresh = 0                      // which two of the three skies are shown
  const shown = [null, null, null]            // what each was painted from: { t, sky, colours, uniforms }
  let fade = null                             // { began, span }: the fresh sky is coming in
  let job = null                              // the sky in the making
  // Milliseconds this computer needs to paint one pixel of sky: where it is painting just now (the foot of a sky with
  // heaps costs several times its top), and on average over a whole sky, which is what says how large a sky it can afford
  let pixelCost = 4e-5, skyCost = 4e-5
  let painted = 0, drew = 0, drawing = 4, holding = 0     // when rows were last painted, when a frame was last drawn, how long drawing one takes, and how long the display is busy with it after
  let seen = null                             // what the tiny copy of the sky in front said about the picture
  let glass = [], dirty = false               // the panes the face asked for, as it gave them, and whether a still picture has to be drawn again
  let flat = null                             // the plain canvases, where there is no shader
  let hold = null, wanted = null              // where in the width the low sun is held, and where the face's glass now says it should be
  const drift = { at: null, low: [0, 0], high: [0, 0], closed: [0, 0], veil: [0, 0] }
  // rain and snow (fall.js), the moon's map (moon.js) and the sky without a shader (flat.js) are fetched only on a display that needs them
  const lent = {}, asked = {}
  const fetched = (file, then) => { if (!asked[file]) asked[file] = import(file).then(module => { lent[file] = module; then?.(module) }).catch(error => console.warn('sky:', error.message)) }

  const still = () => Boolean(world.lite || small || calm?.matches)
  const frozen = () => world.freeze !== null && world.freeze !== undefined
  const clock = () => (frozen() ? world.freeze : Date.now() / 1000 - EPOCH)
  const shader = () => Boolean(gl && !gl.lost)
  /** Whether the sky moves: not on a small computer, not for a viewer who asked for stillness, not without a shader. */
  const moves = () => !still() && !frozen() && shader()

  try {
    gl = makeStage(canvas, () => running && restart(), () => running && restart())
    gl?.warm()
  } catch (error) { console.warn('sky: no shader,', error.message); gl = null }

  /** The colours of the hour behind everything, for the moment before the first sky is painted and for a display that can paint none. */
  function backdrop() {
    const [low, haze, middle, high, zenith] = colours.sky.map(css)
    box.style.background = `linear-gradient(${zenith}, ${high} 36%, ${middle} 61%, ${haze} 83%, ${low} 95.5%, ${css(colours.ground)})`
  }
  const note = (key, value) => { if (box.dataset[key] !== String(value)) box.dataset[key] = value }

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
   * Where between the face's panes of glass the low sun can be seen: the middle of the widest free stretch between
   * two panes along the foot of the picture, however narrow. Null when there is no such stretch.
   */
  function gapIn(panes) {
    const w = box.clientWidth, h = box.clientHeight
    const low = panes.filter(pane => pane.y + pane.height > 0.72 * h).map(pane => [pane.x / w, (pane.x + pane.width) / w]).sort((a, b) => a[0] - b[0])
    if (low.length < 2 || !w) return null
    let best = null, reach = low[0][1]
    for (const [left, right] of low.slice(1)) {
      if (left - reach > 0.02 && (!best || left - reach > best[1] - best[0])) best = [reach, left]
      reach = Math.max(reach, right)
    }
    return best && clamp((best[0] + best[1]) / 2, 0.2, 0.8)
  }
  /** Takes the gap of the glass as it is now. Says whether that is a new one: a step of the glass on its way in is not. */
  function regap() {
    const gap = gapIn(glass)
    if (gap === null || (wanted !== null && Math.abs(gap - wanted) <= 0.025)) return false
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

  /** Everything the sky's shader needs for one moment of the scene's clock (painted.js says what each number is), and the sky it was worked out from. */
  function valuesFor(t) {
    const at = skyOf({ ...world, now: frozen() || !Number.isFinite(t) ? world.now ?? new Date() : new Date((t + EPOCH) * 1000) }, W / H || 16 / 9, held(t))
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
  /** The size of a painted sky on a rung: never smaller than half the display in each direction. */
  function paintedSize(on = rung) {
    const rows = H * Math.min(globalThis.devicePixelRatio || 1, 2160 / H), least = Math.ceil(rows / 2), most = Math.max(least, Math.min(rows, still() ? FINEST_STILL : FINEST))
    const h = Math.round(clamp(most * RUNGS[on][0], least, most))
    return [Math.max(2, Math.round(h * W / H)), h]
  }
  /** How long a sky of a rung takes this computer, in milliseconds, painted a few rows at a time between frames. */
  const lasts = on => { const [w, h] = paintedSize(on); return skyCost * w * h / 0.3 }
  /** The first rung from `on` down on which a sky is painted well within its turn, and skies do not take more than their share of the graphics card. */
  const fitting = on => { while (on < RUNGS.length - 1 && (lasts(on) > RUNGS[on][1] * 800 || lasts(on) * 0.3 > RUNGS[on][1] * 1000 * SKY_SHARE)) on++; return on }
  /** How far the glass blurs, in pixels of a sky's blurred copy. */
  const spread = () => GLASS / 100 * Math.min(W, H) / H * SOFT[1]

  /** What the tiny copy of a finished sky says about the picture: the lower third, and the two corners where words stand. */
  function read(tiny, from) {
    const [tw, th] = TINY, sum = [0, 0, 0]
    const corners = { left: { min: 1, max: 0 }, right: { min: 1, max: 0 } }
    for (let row = 0; row < th; row++) for (let col = 0; col < tw; col++) {
      const i = (row * tw + col) * 4, r = tiny[i] / 255, g = tiny[i + 1] / 255, b = tiny[i + 2] / 255
      const x = (col + 0.5) / tw, y = 1 - (row + 0.5) / th          // the copy's first row is the foot of the picture
      if (y > 2 / 3) { sum[0] += r; sum[1] += g; sum[2] += b }
      if (y < 0.6 || y > 0.95) continue
      const side = x < 0.4 ? corners.left : x > 0.54 ? corners.right : null
      if (side) { const l = luma(r, g, b); side.min = Math.min(side.min, l); side.max = Math.max(side.max, l) }
    }
    const ground = sum.map(v => v / (tw * th / 3))
    return { ground, light: luma(...ground), corners, t: from.t, stamp: from.stamp }
  }
  // what a change of the world says about how the scene runs, and what it says about what the scene shows
  const manner = w => `${w.freeze}|${Boolean(w.lite)}`
  const stamp = w => JSON.stringify([w.hour, w.place, w.weather && [w.weather.code, w.weather.cloud, w.weather.wind]])

  /** One frame on the canvas. */
  function draw(now, timed) {
    if (!shader() || !shown[fresh]) return
    const f = fade ? clamp((now - fade.began) / fade.span) : 1, a = shown[old], b = shown[fresh], moving = moves()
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
      fall = lent['./fall.js'].falling({ rain: b.sky.rain, snow: b.sky.snow, lean: -clamp(Math.hypot(...b.sky.wind) / 0.008) * 0.36 * Math.sign(across || 1), moving, t: clock(), W: cw, H: ch })
      if (fall) gl.fall(fall.kind, lent['./fall.js'].tile)
    } else if (wet) fetched('./fall.js', () => { dirty = true; arrange(true) })
    const k = cw / W
    const panes = glass.map(pane => [pane.x * k, ch - (pane.y + pane.height) * k, pane.width * k, pane.height * k, Math.min(pane.radius ?? 0, pane.width / 2, pane.height / 2) * k, clamp(pane.opacity ?? 1)])
    gl.show({ old, fresh, mix: f, flights, panes, fall }, timed)
    dirty = false
  }

  /** Paints one whole sky of the moment in one go, and shows it. `rows` makes it a small one. */
  function paintNow(rows) {
    const values = valuesFor(clock()), size = rows ? [Math.max(2, Math.round(rows * W / H)), rows] : paintedSize()
    const began = performance.now()
    gl.aim(0, ...size, values.uniforms); gl.paint(0, 0, size[1])
    // the small sky is also the first measure of this computer
    if (rows) pixelCost = skyCost = Math.max(2e-5, (performance.now() - began) / (size[0] * size[1]))
    seen = read(gl.finish(0, spread()), values)
    shown[0] = values; old = fresh = 0; fade = null; job = null
    note('painted', size.join('x'))
    draw(performance.now())
  }

  /** Starts on the next sky. `lead` is how long from now, in milliseconds, it will be fully shown, `span` how long it takes to come in. */
  function plan(lead, span, slowly, size = paintedSize()) {
    const values = valuesFor(clock() + lead / 1000)
    const slot = [0, 1, 2].find(i => i !== old && i !== fresh)
    gl.aim(slot, ...size, values.uniforms)
    job = { slot, values, size, rows: 0, spent: 0, began: performance.now(), done: 0, lead, span, slowly, look: null }
  }
  /** A few rows of the sky in the making: as many as this computer paints in `room` milliseconds. */
  function paintSome(room = BUDGET) {
    if (!job || job.done || !shader()) return
    const began = performance.now(), [w, h] = job.size
    if (job.rows < h) {
      const rows = Math.min(h - job.rows, Math.max(8, Math.round((job.slowly ? room / 2 : room) / (pixelCost * w))))
      gl.paint(job.slot, job.rows, job.rows + rows)
      // some browsers tell the time to a millisecond only: a strip that seems to take none took a little
      const took = Math.max(0.3, performance.now() - began), each = took / (rows * w)
      pixelCost += (each - pixelCost) * 0.4
      job.rows += rows; job.spent += took
      // A sky that is on the way to needing far longer than its turn is given up for a coarser or a rarer one at
      // once. How far along it is is judged by the work done, not by the rows: the first rows are the dearest.
      const sofar = performance.now() - job.began, along = Math.max(job.rows / h, Math.min(1, job.spent / (skyCost * w * h)))
      if (moves() && job.rows >= h / 6 && job.rows < h * 0.7 && sofar / along > RUNGS[rung][1] * 1500 && rung < RUNGS.length - 1 && !job.first) {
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
    const { slot, values, span, look, size, began, done, spent, first } = job
    // the first whole sky is the first true measure: the small one before it mostly measured the graphics card's reply
    skyCost = first ? spent / (size[0] * size[1]) : skyCost + (spent / (size[0] * size[1]) - skyCost) * 0.5
    note('cost', Math.round(skyCost * 1e6))
    old = fresh; fresh = slot; shown[slot] = values; seen = look
    fade = span > 0 ? { began: now, span } : null
    job = null
    note('painted', size.join('x'))
    if (!moves()) return
    // A sky that needs most of its turn to paint is too much for this computer: the next ones serve for longer, or
    // are coarser. When three skies in a row say that a finer rung would fit, it is tried, but after each step down
    // the scene waits longer before it tries again, so that it does not go up and down all day.
    const turn = RUNGS[rung][1] * 1000, took = done - began, fits = fitting(0)
    heavy = took > turn * 0.85 || fits > rung ? heavy + 1 : 0
    light = fits < rung && took < turn * 0.5 ? light + 1 : 0
    if (heavy >= 2 && rung < RUNGS.length - 1) down(Math.max(rung + 1, fits))
    else if (light >= 3 && done - fell > patience) { rung = Math.max(fits, rung - 2); heavy = light = 0 }
    note('renew', RUNGS[rung][1])
    // the next one is fully shown when this one has come in and the next has too
    const next = RUNGS[rung][1] * 1000
    plan(span + next, next, false)
  }

  /**
   * How many frames a second this computer can show in its share of the time.
   * @param took milliseconds the graphics card needs to draw a frame
   * @param held milliseconds a frame keeps the page from its next one, beyond what the display's own beat does
   */
  function pace(took, held) {
    cost += (Math.max(took, held) - cost) * (samples < 4 ? 0.6 : 0.3)
    drawing += (took - drawing) * 0.4; holding += (held - holding) * 0.4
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

  function frame(now) {
    raf = 0
    if (!running || !shader()) return
    if (probe) {
      // After a frame that was timed, two more are drawn on the very next frames of the page, and then two frames
      // of the page are only watched: the first three say how fast this display can take pictures one after the
      // other, the last how fast the page runs when it is given none. A single frame would not say: a display can
      // swallow one quickly and still need all the computer's strength for a dozen a second.
      if (++probe.step <= 2) { draw(now, false); drew = performance.now(); raf = requestAnimationFrame(frame); return }
      if (probe.step === 3) { probe.each = (now - probe.at) / 3; probe.at = now; raf = requestAnimationFrame(frame); return }
      samples++; pace(probe.drawing, Math.max(0, probe.each - (now - probe.at)))
      probe = null
    }
    // the last frame of a fade is the fresh sky alone
    if (fade && now - fade.began >= fade.span) { fade = null; dirty = true }
    if (job?.done && !fade) promote(now)
    const moving = moves()
    if (moving || fade || dirty) {
      // a frame is timed often at first and seldom once the scene knows this computer: timing it holds the page up for as long as it takes to draw
      const timed = moving && now - sampled > (samples < 4 ? 400 : samples < 12 ? 1000 : 3000), began = timed ? performance.now() : 0
      draw(now, timed)
      drew = performance.now()
      const gap = moving ? 1000 / RATES[rate] : STILL_STEP
      due = Math.max(due + gap, now + gap / 2)
      if (timed) { sampled = now; probe = { at: now, step: 0, each: 0, drawing: Math.max(0.5, performance.now() - began) }; raf = requestAnimationFrame(frame); return }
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
    const now = performance.now(), showing = moves() || fade || dirty || job?.done, toFrame = showing ? due - now - 8 : Infinity
    if (job && !job.done) {
      // Rows are painted between two frames, once the graphics card and the display are done with the last one: the
      // time the rows take is how this computer is measured, and nothing else should be in it. And only as many as
      // fit before the next frame, so that it is not late: unless that would leave the sky waiting for ever.
      const quiet = moves() ? drew + Math.max(drawing * 1.3 + holding * 1.2, 250 / RATES[rate]) : 0
      const toRows = Math.max(painted + (moves() ? REST : STILL_REST), quiet) - now, room = Math.min(BUDGET, toFrame - toRows - 1)
      if (room >= 4 || now - painted > 300) { wait = setTimeout(() => { wait = 0; paintSome(Math.max(4, room)); arrange() }, Math.max(0, Math.min(toRows, toFrame))); return }
    }
    if (!showing) return
    if (toFrame > 2) wait = setTimeout(() => { wait = 0; raf = requestAnimationFrame(frame) }, toFrame)
    else raf = requestAnimationFrame(frame)
  }

  /** Paints a still sky again and lets it come in softly. */
  function renew() {
    if (!running || !measure()) return
    if (!shader()) { flatSky(true); return }
    if (job) return
    plan(STILL_FADE, STILL_FADE, Boolean(world.lite || small))
    arrange()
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
    seen = read(tiny, values)
    note('painted', `${w}x${h}`)
  }

  function halt() { cancelAnimationFrame(raf); clearTimeout(wait); clearInterval(timer); raf = 0; wait = 0; timer = 0; job = null; fade = null; probe = null }
  function restart() {
    halt()
    if (!running || !measure()) return
    drift.at = null
    regap()
    if (hold) hold.at = null
    backdrop()
    const drawn = shader()
    canvas.style.visibility = drawn ? 'visible' : 'hidden'
    flat?.layers.forEach(layer => { layer.style.display = drawn ? 'none' : 'block' })
    note('mode', !drawn ? 'flat' : frozen() ? 'frozen' : still() ? 'still' : 'moving')
    if (!drawn) {
      flatSky(false)
      if (!frozen()) timer = setInterval(renew, RENEW.flat)
      return
    }
    gl.size(cw, ch); note('canvas', `${cw}x${ch}`)
    if (!asked['./moon.js']) fetched('./moon.js', module => gl?.moonMap(module.default))
    if (frozen()) { paintNow(0); return }
    // a small sky at once, so that there is a picture, and a whole one as soon as it is painted
    paintNow(QUICK)
    due = performance.now()
    if (still()) {
      plan(FIRST_FADE, FIRST_FADE, false)
      timer = setInterval(renew, world.lite || small ? RENEW.lite : RENEW.calm)
    } else {
      // on a computer that is slow at skies the first whole one is the coarsest, so that the picture is sharp soon
      note('renew', RUNGS[rung][1])
      plan(FIRST_FADE + 300, FIRST_FADE, false, lasts(rung) > 1200 ? paintedSize(RUNGS.length - 1) : paintedSize())
      job.first = true
    }
    arrange()
  }
  const onCalm = () => running && restart()
  calm?.addEventListener?.('change', onCalm)
  // a display that changes its size without saying so still gets a sky that fits
  const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (running && box.clientWidth && (box.clientWidth !== W || box.clientHeight !== H)) restart() }) : null

  /** What the picture is like where nothing has been painted yet: worked out from the colours of the hour. */
  function guessed() {
    const c = colours, low = c.sky.slice(0, 3).map(v => luma(...v)), cloud = sky.cover > 0.05 && c.closed < 0.5 ? luma(...c.lowLit) : 0
    const near = smooth(22, 8, Math.abs(sky.sun.height - 6)) * smooth(-1.2, 2.5, sky.sun.height) * (1 - c.closed)
    const min = Math.min(...low, luma(...c.ground3)) * 0.92, max = Math.min(1, Math.max(...low, cloud, luma(...c.glow) * c.glowAmount) + 0.35 * near)
    return { ground: c.ground3, light: c.light, corners: { left: { min, max }, right: { min, max } } }
  }

  return {
    set(next) {
      const turned = manner(next) !== manner(world), news = stamp(next) !== stamp(world)
      world = next
      sky = skyOf(world, W / H || 16 / 9, wanted ?? undefined); colours = coloursOf(sky)
      backdrop()
      if (!running) return
      if (turned) restart()
      else if (frozen()) { if (news && shader() && measure()) paintNow(0); else if (news) restart() }
      else if (news && (still() || !shader())) renew()
    },
    start() { running = true; restart(); watch?.observe(box) },
    stop() { running = false; watch?.disconnect(); halt() },
    resize() { if (running) restart() },
    look() {
      const c = colours, round = v => Math.round(v * 100) / 100
      // the picture as it was painted, while that is still the sky of this world; before that, as the colours of the hour would have it
      const known = seen && seen.stamp === stamp(world) && Math.abs(clock() - seen.t) < 240 ? seen : guessed()
      const side = ({ min, max }) => ({ min: round(Math.min(min, max)), max: round(Math.max(min, max)) })
      return {
        tone: known.light > 0.55 ? 'day' : known.light > 0.2 ? 'dusk' : 'night',
        light: round(known.light),
        ground: css(known.ground),
        sunHeight: Math.round(sky.sun.height * 10) / 10,
        horizon: Math.round(HORIZON * 1000) / 1000,
        corners: { left: side(known.corners.left), right: side(known.corners.right) },
        falling: Boolean(shader() && lent['./fall.js'] && gl.able('wet') && (sky.rain > 0.02 || sky.snow > 0.02)),
        // two more colours a face may want to pick up: the top of the picture, and the light on the trails
        top: css(c.sky[4]),
        accent: css(c.highLit),
      }
    },
    frost(panes) {
      if (!shader() || !gl.able('pane')) return false
      const next = (panes ?? []).filter(pane => pane && pane.width > 0 && pane.height > 0 && pane.opacity > 0).slice(0, 4)
        .map(({ x, y, width, height, radius, opacity }) => ({ x, y, width, height, radius, opacity }))
      if (JSON.stringify(next) === JSON.stringify(glass)) return true
      glass = next
      if (regap() && running && frozen() && measure()) { paintNow(0); return true }
      // the face moves its glass on its own frames: the sky follows on the very next one
      dirty = true; arrange(true)
      return true
    },
    destroy() {
      running = false; halt(); watch?.disconnect()
      calm?.removeEventListener?.('change', onCalm)
      gl?.destroy(); box.remove()
    },
  }
}
