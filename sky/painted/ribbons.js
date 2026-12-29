// From flights to what is drawn: each trail becomes a ribbon of corners that follows its line across the layer, wide
// enough for everything the trail shader paints inside it, and each aircraft a few soft dots. All of it is worked out
// again for every frame, at the size of the display, so a trail is as sharp as the display is and an aircraft never
// leaves its own trail behind. Nothing is made anew for a frame: the numbers go into lists that are kept. The plain
// canvas sky (flat.js) draws from the same numbers.
import { clamp, mix, smooth } from './almanac.js'
import { CAMERA, HALF } from './camera.js'

const [S, C] = CAMERA, RAD = Math.PI / 180
export const TRAIL_FLOATS = 12        // per corner: place (2), how far from the middle of the trail and half the gap between the two young lines, both in widths of the line, the lean, the width in LENGTHs (4), age, strength, pixels to a LENGTH (3), light (3)
export const DOT_FLOATS = 9           // per corner: where it is (2), where in the dot it is (2), nothing, ink (4)

// How a trail is drawn, in hundredths of the shorter side of the display where it says "vmin".
const LINE = 0.3                      // least width of a trail overhead, so that a fresh one is half a vmin wide and is seen from a sofa
const FAR_LINE = 0.13                 // and near the horizon, where trails crowd together and have to be finer
const FINE = 0.075                    // the two lines close behind the aircraft, one from each wing
const APART = 0.21                    // how far each of the two is from the middle
const GAP = [1.2, 4.6]                // seconds behind the aircraft over which its trail appears: the air needs that long to freeze
const MERGE = [7, 16]                 // seconds over which the two lines become one
const PIXEL = 0.7                     // the finest line that is drawn, in pixels of the canvas, however small the canvas
const CLEAR = 1.6                     // the gap is never shorter than this in the picture, however far away the aircraft is
const GONE = 0.93                     // the share of its time after which nothing of a trail is left: the trail shader counts the same
const OLD = [10, 60]                  // seconds over which a line turns into a streak of cloud: the trail shader counts the same
// A trail gets corners close together behind the aircraft, where it changes fast, for this many seconds. After that
// its corners stay with the air: one for every STEP seconds of the flight, so that a bent trail keeps its bends where
// they are instead of having them slide along it.
const YOUNG = 22, STEP = 6
const GROW = 0.00023                  // how fast a trail spreads, in layer units a second once it has begun to
const SWING = 0.00023                 // how much faster or slower than the rest the air of one stretch drifts across the trail, in layer units a second
const EDGE = [2.2, 1.5]               // the ribbon reaches this many widths of the line from its middle, young and old, and LEE times as far again on the side an old trail is drawn out to
const LEE = 1.3
const STRAY = 0.65                    // and this many more widths where the trail is old, whose middle strays from its line
const LENGTH = 0.02                   // the grain of a trail is measured in lengths of this many layer units: what an aircraft flies in a second
const TERMINATOR = 0.16               // degrees the sun stands higher for every layer unit towards it: the far end of a trail is still lit when the near end is not
const FLASH = 1.15                    // seconds from one flash of an aircraft's light to the next
const NEAR = 0.35                     // corners are made for what is in the picture and this share of its longer side around it
const POOL = 4                        // a result stays good until this many more have been asked for: a fading still picture holds two at once

// The light of the sun on a trail by how high the sun stands where the trail is, in degrees: red, green, blue, and how
// much of that light still arrives. Far up the sun sets later than on the ground, and its last light has come the
// long way through the air: gold, then salmon, then a dull rose, then none.
const SUNLIGHT = [
  -9.5, 0.5, 0.24, 0.34, 0,
  -8, 0.66, 0.31, 0.38, 0.5,
  -6.5, 0.92, 0.41, 0.4, 0.85,
  -5, 1, 0.5, 0.42, 1,
  -3, 1, 0.58, 0.45, 1,
  -1.2, 1, 0.65, 0.44, 1,
  0.5, 1, 0.75, 0.48, 1,
  2.5, 1, 0.85, 0.58, 1,
  5, 1, 0.93, 0.76, 1,
  9, 1, 0.975, 0.91, 1,
  16, 1, 1, 1, 1,
]
// What the helpers below find is left in lists of numbers, not given back: nothing has to be made to hold it.
const sun = new Float64Array(4), RED = 0, GREEN = 1, BLUE = 2, SHARE = 3
function sunlightAt(height) {
  let i = 5
  while (i < SUNLIGHT.length - 5 && SUNLIGHT[i] < height) i += 5
  const t = clamp((height - SUNLIGHT[i - 5]) / (SUNLIGHT[i] - SUNLIGHT[i - 5]))
  for (let k = 0; k < 4; k++) sun[k] = mix(SUNLIGHT[i - 4 + k], SUNLIGHT[i + 1 + k], t)
}

/** A number between -1 and 1 for a whole number and a seed. */
const lot = (i, seed) => { let h = Math.imul(i ^ seed, 0x9e3779b1); h ^= h >>> 15; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; return (h >>> 0) / 2147483648 - 1 }
/** A number between -1 and 1 that wanders smoothly as `x` grows, another for every seed. */
function wander(x, seed) {
  const i = Math.floor(x), f = x - i, a = lot(i, seed)
  return a + (lot(i + 1, seed) - a) * f * f * f * (f * (f * 6 - 15) + 10)
}

// The picture that is being laid out, and where the place last asked for is: across and away from the camera on the
// layer, how deep in the picture, and its pixel.
let W = 0, H = 0, focal = 0, turnCos = 1, turnSin = 0
const here = new Float64Array(5), ACROSS = 0, AWAY = 1, DEPTH = 2, X = 3, Y = 4
/** Finds a place on the layer for the camera and in the picture. False when it is behind the camera. */
function locate(east, north) {
  const across = east * turnCos - north * turnSin, away = east * turnSin + north * turnCos, depth = S + away * C
  here[ACROSS] = across; here[AWAY] = away; here[DEPTH] = depth
  if (depth < 0.03) return false
  here[X] = W / 2 + across / depth * focal; here[Y] = H / 2 - (C - away * S) / depth * focal
  return true
}
/** How many pixels one unit of the layer covers at the place last found, along a direction on the layer. */
function pixelsAlong(east, north) {
  const dx = east * turnCos - north * turnSin, dz = east * turnSin + north * turnCos, depth = here[DEPTH], slant = dx * depth - here[ACROSS] * C * dz
  return focal * Math.sqrt(slant * slant + dz * dz) / (depth * depth)
}

// The ages between which a trail, taken as a straight line, is in or near the picture: each edge of the picture is a
// line on the layer too, so each says "older than this" or "younger than that".
const span = new Float64Array(2)
function between(least, most, trail, margin) {
  const across = trail.head[0] * turnCos - trail.head[1] * turnSin, away = trail.head[0] * turnSin + trail.head[1] * turnCos
  const perAge = -trail.pace * (trail.axis[0] * turnCos - trail.axis[1] * turnSin), awayPerAge = -trail.pace * (trail.axis[0] * turnSin + trail.axis[1] * turnCos)
  const depth = S + away * C, depthPerAge = awayPerAge * C, up = (C - away * S) * focal, upPerAge = -awayPerAge * S * focal, wide = W / 2 + margin, tall = H / 2 + margin
  span[0] = least; span[1] = most
  // in front of the camera, right of the left edge, left of the right, below the top, above the foot: each is nought or more when it holds
  for (let edge = 0; edge < 5; edge++) {
    const now = edge === 0 ? depth - 0.03 : edge === 1 ? across * focal + wide * depth : edge === 2 ? wide * depth - across * focal : edge === 3 ? tall * depth - up : tall * depth + up
    const perSecond = edge === 0 ? depthPerAge : edge === 1 ? perAge * focal + wide * depthPerAge : edge === 2 ? wide * depthPerAge - perAge * focal : edge === 3 ? tall * depthPerAge - upPerAge : tall * depthPerAge + upPerAge
    if (perSecond > 1e-12) span[0] = Math.max(span[0], -now / perSecond)
    else if (perSecond < -1e-12) span[1] = Math.min(span[1], -now / perSecond)
    else if (now < 0) span[1] = -1
  }
}

// The parts of one trail before they are drawn: age, east, north, and whether the part is near enough to the picture
// to be worth corners (0: behind the camera, 1: far outside, 2: in or near it).
const NODE = 4
let nodes = new Float64Array(NODE * 256)
function note(count, trail, age, bend, seed, margin) {
  if ((count + 1) * NODE > nodes.length) { const more = new Float64Array(nodes.length * 2); more.set(nodes); nodes = more }
  // every part of a trail drifts with the air it was left in, and no two stretches of air drift quite alike: the
  // longer ago, the further from the line
  const left = trail.age - age, off = age * bend * (0.7 * wander(left / 190, seed) + 0.38 * wander(left / 61, seed + 7919))
  const east = trail.head[0] - trail.axis[0] * trail.pace * age + trail.axis[1] * off, north = trail.head[1] - trail.axis[1] * trail.pace * age - trail.axis[0] * off
  const at = count * NODE
  nodes[at] = age; nodes[at + 1] = east; nodes[at + 2] = north
  nodes[at + 3] = !locate(east, north) ? 0 : here[X] > -margin && here[X] < W + margin && here[Y] > -margin && here[Y] < H + margin ? 2 : 1
  return count + 1
}

const PLAIN = 9                       // what the plain canvas wants of each part of a trail: x, y, width, gap, age, strength, light (3)
const SPOT = 7                        // and of each dot: x, y, radius, ink (4)
const grown = (list, floats) => { if (floats <= list.length) return list; const more = new Float32Array(Math.max(floats, list.length * 2)); more.set(list); return more }
/** One result of ribbons(): lists that grow when they must and are otherwise written over. */
function shelf() {
  const it = {
    corners: new Float32Array(0), runs: [], quads: new Float32Array(0), dotCount: 0,
    cornerStore: new Float32Array(TRAIL_FLOATS * 512), quadStore: new Float32Array(DOT_FLOATS * 6 * 24), spareRuns: [],
    plain: new Float32Array(PLAIN * 256), spots: new Float32Array(SPOT * 24), spotCount: 0,
    /** For a plain canvas: every trail as a list of points along it. Made when asked for. */
    get lines() {
      return it.runs.map(run => Array.from({ length: run.count / 2 }, (_, i) => {
        const at = (run.first / 2 + i) * PLAIN, p = it.plain
        // a plain canvas fills the whole width of a trail, where the shader leaves an old one frayed and full of holes
        return { x: p[at], y: p[at + 1], width: p[at + 2] * (1 - 0.5 * smooth(OLD[0], OLD[1], p[at + 4])), gap: p[at + 3], age: p[at + 4], strength: p[at + 5], ink: [p[at + 6], p[at + 7], p[at + 8]] }
      }))
    },
    /** For a plain canvas: the aircraft and their lights as round dots. Made when asked for. */
    get dots() {
      return Array.from({ length: it.spotCount }, (_, i) => { const at = i * SPOT, s = it.spots; return { x: s[at], y: s[at + 1], r: s[at + 2], ink: [s[at + 3], s[at + 4], s[at + 5], s[at + 6]] } })
    },
  }
  return it
}
const shelves = Array.from({ length: POOL }, shelf)
let turn = 0

/** A dot: a soft ellipse about (x, y), `long` pixels each way along (ux, uy) and `wide` each way across it. A dot that is not solid at all is a light, and adds. */
function dot(it, x, y, ux, uy, long, wide, red, green, blue, solid) {
  const q = (it.quadStore = grown(it.quadStore, (it.dotCount + 6) * DOT_FLOATS)), s = (it.spots = grown(it.spots, (it.spotCount + 1) * SPOT))
  let at = it.dotCount * DOT_FLOATS
  for (let corner = 0; corner < 6; corner++) {
    const a = corner === 0 || corner === 2 || corner === 5 ? -1 : 1, b = corner < 2 || corner === 3 ? -1 : 1
    q[at++] = x + ux * long * a - uy * wide * b; q[at++] = y + uy * long * a + ux * wide * b
    q[at++] = a; q[at++] = b; q[at++] = 0
    q[at++] = red; q[at++] = green; q[at++] = blue; q[at++] = solid
  }
  it.dotCount += 6
  const to = it.spotCount++ * SPOT
  s[to] = x; s[to + 1] = y; s[to + 2] = Math.sqrt(long * wide); s[to + 3] = red; s[to + 4] = green; s[to + 5] = blue; s[to + 6] = solid
}

/**
 * @param traffic from traffic.js
 * @param view { W, H: the size of the picture in pixels, turn: [cosine, sine] of the camera's bearing }
 * @param light { lit: the colour of what is far up (used at night, when it is the moon's), sun: the colour the sun adds
 *   near itself (already as strong as it shines), sunDir: where it is in the camera's own directions, dark: a colour
 *   darker than the sky overhead, seen: how much of a trail shows, 0 to 1, t: the scene's clock, moving: whether lights blink }
 * @returns corners and runs for the trail shader, corners for the dot shader, and `lines` and `dots` for a plain
 *   canvas. It is one of a few results that are used in turn and written over: good until POOL more have been asked for
 */
export function ribbons(traffic, view, light) {
  const it = shelves[(turn = (turn + 1) % POOL)], vmin = Math.min(view.W, view.H) / 100, margin = NEAR * Math.max(view.W, view.H)
  W = view.W; H = view.H; focal = H / (2 * HALF); turnCos = view.turn[0]; turnSin = view.turn[1]
  const sunDir = light.sunDir, sunHeight = Math.asin(clamp(sunDir[1], -1, 1)) / RAD, flat = Math.sqrt(sunDir[0] * sunDir[0] + sunDir[2] * sunDir[2]) || 1
  const sunAcross = sunDir[0] / flat, sunAway = sunDir[2] / flat
  // What lights a trail the sun no longer reaches: the sky itself, so a slate a little lighter and greyer than the
  // sky behind it, and in the night whatever the palette says the moon gives.
  const dim = light.dark, grey = 0.2126 * dim[0] + 0.7152 * dim[1] + 0.0722 * dim[2], dusk = smooth(-14, -9, sunHeight)
  const restRed = mix(light.lit[0], mix(dim[0], grey, 0.45) * 2 + 0.085, dusk), restGreen = mix(light.lit[1], mix(dim[1], grey, 0.45) * 2 + 0.085, dusk), restBlue = mix(light.lit[2], mix(dim[2], grey, 0.45) * 2 + 0.085, dusk)

  let corner = 0, runCount = 0
  for (let n = 0; n < traffic.trails.length; n++) {
    const trail = traffic.trails[n], most = Math.min(trail.age, trail.life * GONE), seed = Math.floor(trail.mark * 8191), bend = SWING * trail.spread * (0.55 + 0.9 * (trail.mark * 13 % 1))
    // Far away an aircraft crosses few pixels a second, and the gap and the two lines behind it would be too short to
    // see: there they are drawn as if the air took longer over them.
    const slow = locate(trail.head[0], trail.head[1]) ? clamp(CLEAR * vmin / (GAP[1] * trail.pace * pixelsAlong(trail.axis[0], trail.axis[1])), 1, 12) : 1
    // only the stretch of it that is in or near the picture is laid out: an old trail is mostly somewhere else
    between(0.9 * slow, most, trail, margin)
    const first = span[0] - STEP, last = span[1] + STEP, young = Math.min(most, YOUNG * slow)
    let count = 0
    if (first <= last) {
      for (let age = 0.9 * slow; age < young && age <= last; age = age * 1.14 + 0.3 * slow) if (age >= first) count = note(count, trail, age, bend, seed, margin)
      for (let step = Math.floor((trail.age - Math.max(young, first)) / STEP); step >= 0; step--) {
        const age = trail.age - step * STEP
        if (age >= most || age > last) break
        if (age > young) count = note(count, trail, age, bend, seed, margin)
      }
      if (most <= last) count = note(count, trail, most, bend, seed, margin)
    }

    const tilt = trail.mark * 7 % 1 < 0.5 ? -0.6 : 0.6
    const mark = Math.floor(trail.mark) + 200 * clamp(Math.round(trail.pace / LENGTH * 80), 8, 240) + clamp(trail.life / 1024, 0.002, 0.998)
    let begun = corner
    for (let i = 0; i <= count; i++) {
      const at = i * NODE
      // a part gets corners when it or one of its neighbours is in or near the picture
      const wanted = i < count && nodes[at + 3] > 0 && (nodes[at + 3] > 1 || (i > 0 && nodes[at - NODE + 3] > 1) || (i < count - 1 && nodes[at + NODE + 3] > 1))
      if (!wanted) {
        if (corner - begun >= 4) { const run = (it.runs[runCount] = it.spareRuns[runCount] ??= { first: 0, count: 0, mark: 0 }); runCount++; run.first = begun; run.count = corner - begun; run.mark = mark }
        else corner = begun
        begun = corner
        continue
      }
      const age = nodes[at], east = nodes[at + 1], north = nodes[at + 2]
      // which way the trail runs here, from its neighbours, and so which way is across it
      const before = i > 0 && nodes[at - NODE + 3] > 0 ? at - NODE : at, after = i < count - 1 && nodes[at + NODE + 3] > 0 ? at + NODE : at
      let runEast = nodes[after + 1] - nodes[before + 1], runNorth = nodes[after + 2] - nodes[before + 2]
      const length = Math.sqrt(runEast * runEast + runNorth * runNorth)
      if (length > 1e-9) { runEast /= length; runNorth /= length } else { runEast = -trail.axis[0]; runNorth = -trail.axis[1] }
      const sideEast = -runNorth, sideNorth = runEast
      locate(east, north)
      const across = here[ACROSS], away = here[AWAY], x = here[X], y = here[Y]
      const per = pixelsAlong(sideEast, sideNorth), far = Math.sqrt(across * across + 1 + away * away), height = 1 / far
      const wide = 0.0011 + GROW * trail.spread * age * age / (age + 60), fresh = 1 - smooth(MERGE[0], MERGE[1], age / slow), old = smooth(OLD[0], OLD[1], age)
      // a trail that goes while it is still a line gets finer towards its end
      const taper = 1 - 0.55 * smooth(trail.life * 0.4, trail.life, age) * (1 - old)
      const natural = mix(Math.max(wide * per, vmin * mix(FAR_LINE, LINE, smooth(0.1, 0.42, height))), Math.max(0.0011 * per, FINE * vmin), fresh) * taper
      // never finer than the display can draw: a line of less than a pixel would flicker as it moves, so it is fainter instead
      const width = Math.max(natural, PIXEL)
      const gap = Math.max(0.0032 * per, APART * vmin) * fresh
      const strength = 3.2 * (0.0013 / wide) ** 0.56 * smooth(GAP[0], GAP[1], age / slow) * (1 - smooth(trail.life * 0.7, trail.life * GONE, age)) * smooth(0.012, 0.15, height) * light.seen * natural / width
      // The side it is drawn out to: the one the wind below carries its falling ice to, and the one towards the
      // horizon, because what has fallen out of a trail is seen below it. A trail that runs straight away from the
      // viewer has neither, and would be the same on both sides all along: it takes a side of its own.
      const out = Math.sqrt(across * across + away * away) || 1, outEast = (across * turnCos + away * turnSin) / out + 0.7 * trail.lee[0], outNorth = (away * turnCos - across * turnSin) / out + 0.7 * trail.lee[1]
      const lean = clamp(1.8 * (sideEast * outEast + sideNorth * outNorth) / (Math.sqrt(outEast * outEast + outNorth * outNorth) || 1) + tilt, -1, 1), drawn = Math.abs(lean) * old
      // its light: the sun as it stands where this part of the trail is, or what is left when it is gone, and more near the sun
      sunlightAt(sunHeight + TERMINATOR * (across * sunAcross + away * sunAway))
      const glow = Math.exp(-Math.sqrt(Math.max(0, 2 - 2 * (across * sunDir[0] + sunDir[1] + away * sunDir[2]) / far)) * 3.4) * 0.3
      const red = mix(restRed, sun[RED], sun[SHARE]) + light.sun[0] * glow, green = mix(restGreen, sun[GREEN], sun[SHARE]) + light.sun[1] * glow, blue = mix(restBlue, sun[BLUE], sun[SHARE]) + light.sun[2] * glow
      // the grain of a trail is laid out in lengths of the air, along it and across: the shader is told how wide the trail
      // is in that measure, and how many pixels the measure comes to where it is seen most slanted
      const broad = width / per / LENGTH, pixels = LENGTH * Math.min(per, pixelsAlong(runEast, runNorth))

      const c = (it.cornerStore = grown(it.cornerStore, (corner + 2) * TRAIL_FLOATS)), p = (it.plain = grown(it.plain, (corner / 2 + 1) * PLAIN))
      for (let way = -1; way <= 1; way += 2) {
        const reach = ((mix(EDGE[0], EDGE[1], old) * (way * lean > 0 ? 1 + LEE * drawn : 1 - 0.2 * drawn) + STRAY * old) * width + gap + 1.5) * way
        let to = corner++ * TRAIL_FLOATS
        c[to++] = east + sideEast * reach / per; c[to++] = north + sideNorth * reach / per
        c[to++] = reach / width; c[to++] = gap / width; c[to++] = lean; c[to++] = broad
        c[to++] = age; c[to++] = strength; c[to++] = pixels
        c[to++] = red; c[to++] = green; c[to++] = blue
      }
      const to = (corner / 2 - 1) * PLAIN
      p[to] = x; p[to + 1] = y; p[to + 2] = width; p[to + 3] = gap; p[to + 4] = age; p[to + 5] = strength; p[to + 6] = red; p[to + 7] = green; p[to + 8] = blue
    }
  }
  it.runs.length = runCount
  if (it.corners.length !== corner * TRAIL_FLOATS || it.corners.buffer !== it.cornerStore.buffer) it.corners = it.cornerStore.subarray(0, corner * TRAIL_FLOATS)

  // The aircraft: a few pixels, long the way it flies and with wings swept back. By day pale, with a glint of sun on
  // it. When the sun has left it, dark against a sky that is still light, and then only its lights: a steady one and
  // a white one that flashes about once a second.
  it.dotCount = 0; it.spotCount = 0
  for (let n = 0; n < traffic.craft.length; n++) {
    const craft = traffic.craft[n]
    if (!locate(craft.at[0], craft.at[1]) || here[X] < -0.03 * W || here[X] > 1.03 * W || here[Y] < -0.05 * H) continue
    const x = here[X], y = here[Y], across = here[ACROSS], away = here[AWAY], seen = smooth(0.93, 0.8, y / H) * light.seen
    if (seen <= 0) continue
    const near = clamp(2.1 / Math.sqrt(across * across + 1 + away * away), 0.3, 1.5)
    const long = Math.max(2.6, 0.0075 * pixelsAlong(craft.heading[0], craft.heading[1])), span = Math.max(2.2, 0.0062 * pixelsAlong(-craft.heading[1], craft.heading[0]))
    sunlightAt(sunHeight + TERMINATOR * (across * sunAcross + away * sunAway))
    const day = sun[SHARE] * smooth(-9, -4, sunHeight), red = sun[RED], green = sun[GREEN], blue = sun[BLUE]
    // which way it points in the picture
    let ux = 1, uy = 0
    if (locate(craft.at[0] + craft.heading[0] * 0.02, craft.at[1] + craft.heading[1] * 0.02)) { const dx = here[X] - x, dy = here[Y] - y, d = Math.sqrt(dx * dx + dy * dy); if (d > 1e-6) { ux = dx / d; uy = dy / d } }
    const solid = (0.6 + 0.4 * day) * seen, fine = Math.max(0.95, 0.075 * vmin * near)
    const bodyRed = mix(dim[0], 0.5 + 0.5 * red, day) * solid, bodyGreen = mix(dim[1], 0.5 + 0.5 * green, day) * solid, bodyBlue = mix(dim[2], 0.5 + 0.5 * blue, day) * solid
    dot(it, x, y, ux, uy, long, fine, bodyRed, bodyGreen, bodyBlue, solid)
    for (let wing = -1; wing <= 1; wing += 2) {
      const wx = -uy * wing * 0.88 - ux * 0.47, wy = ux * wing * 0.88 - uy * 0.47
      dot(it, x - ux * long * 0.1 + wx * span * 0.5, y - uy * long * 0.1 + wy * span * 0.5, wx, wy, span * 0.56, fine * 0.9, bodyRed, bodyGreen, bodyBlue, solid)
    }
    if (day > 0.02) { const glint = 0.85 * day * seen, r = Math.max(1.8, 0.2 * vmin * near); dot(it, x + ux * long * 0.2, y + uy * long * 0.2, 1, 0, r, r, red * glint, green * glint, blue * glint, 0) }
    const night = (1 - smooth(-7.5, -4, sunHeight)) * seen
    if (night > 0.03) {
      const steady = 0.62 * night, r = Math.max(1.6, 0.24 * vmin * near)
      dot(it, x, y, 1, 0, r, r, steady, 0.9 * steady, 0.74 * steady, 0)
      if (light.moving) {
        // a flash is bright for a tenth of a second and then dies away, long enough to be caught by a display that shows four pictures a second
        const beat = ((light.t / FLASH + craft.beat) % 1) * FLASH, flash = (beat < 0.1 ? 1 : Math.max(0, 1 - (beat - 0.1) / 0.24) ** 2) * night
        if (flash > 0.02) { const r = Math.max(2.4, 0.5 * vmin * near); dot(it, x, y, 1, 0, r, r, 0.95 * flash, 0.97 * flash, flash, 0) }
      }
    }
  }
  if (it.quads.length !== it.dotCount * DOT_FLOATS || it.quads.buffer !== it.quadStore.buffer) it.quads = it.quadStore.subarray(0, it.dotCount * DOT_FLOATS)
  return it
}
