import { contours, noise, random } from './terrain.js'

const FRAME = { outer: 2.2, inner: 3.4 }    // the two lines of the border, from the edge
const COAST = -0.1                          // the height where water meets land
const RISE = 0.085                          // between one contour and the next
const PLAIN = COAST + RISE / 2              // between two contours, so that flat ground has none
const TURN = Math.PI * 2

const polar = ([x, y], angle, r) => [x + Math.sin(angle) * r, y - Math.cos(angle) * r]
const at = ([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`
const line = (a, b) => `M${at(a)}L${at(b)}`
const circle = ([x, y], r) => `M${at([x - r, y])}a${r} ${r} 0 1 1 ${2 * r} 0a${r} ${r} 0 1 1 ${-2 * r} 0Z`
const shape = points => `M${points.map(at).join('L')}Z`
const smoothstep = t => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x) }

/** A regular polygon as an SVG path. Even ones lie on a side, odd ones stand on one. */
export const polygon = (centre, sides, r) => {
  const turn = sides % 2 ? 0 : 0.5
  return shape(Array.from({ length: sides }, (_, n) => polar(centre, (n + turn) * TURN / sides, r)))
}

/**
 * Draws the sheet for one display. The same name always gives the same map. It is drawn as pixels and
 * not as SVG, because the page is taken out of the layout for every cast and WebKit would have to draw
 * all of these lines again before the display could come back.
 * Lengths are hundredths of the shorter side of the display, `unit` pixels each.
 *   width, height: the display
 *   bleed: how far the paper reaches past the display, which hides the drift
 *   mark: { x, y, ring }, where the display itself is, and the radius of the compass rose round it
 *   clear: [label, legend], the room their words need, as { left, top, right, bottom }
 *   ink: gives the CSS colour for paper, water, contour, slate and border
 */
export function drawMap(canvas, { name, unit, width, height, bleed, mark, clear, ink }) {
  const scale = unit * devicePixelRatio
  canvas.width = Math.round((width + 2 * bleed) * scale)
  canvas.height = Math.round((height + 2 * bleed) * scale)
  const pen = canvas.getContext('2d', { willReadFrequently: true })    // plain pixels, for the same reason as in screen.css
  pen.scale(scale, scale)
  pen.translate(bleed, bleed)
  pen.lineJoin = 'round'
  const draw = (path, { fill, stroke, weight, strength = 1 }) => {
    const shape = new Path2D(path)
    pen.globalAlpha = strength
    if (fill) {
      pen.fillStyle = fill
      pen.fill(shape, 'evenodd')
    }
    if (stroke) {
      pen.strokeStyle = stroke
      pen.lineWidth = weight
      pen.stroke(shape)
    }
  }

  const rnd = random(name)
  const centre = [mark.x, mark.y]
  const net = graticule(rnd, width, height)
  const land = terrain(rnd, width, height, bleed, clear[0])
  const ways = airways(rnd, width, height, centre, mark.ring, clear)
  const compass = rose(rnd, centre, mark.ring)
  const border = frame(net, width, height, bleed)
  const [paper, water, contour, slate, edge] = ['paper', 'water', 'contour', 'slate', 'border'].map(ink)

  draw(border.sheet, { fill: water })
  draw(land.coast, { fill: paper, stroke: slate, weight: 0.16 })
  draw(land.minor, { stroke: contour, weight: 0.11 })
  draw(land.major, { stroke: contour, weight: 0.2 })
  draw(net.lines, { stroke: slate, weight: 0.1, strength: 0.4 })
  draw(ways.lines, { stroke: slate, weight: 1.4, strength: 0.08 })
  draw(ways.lines, { stroke: slate, weight: 0.12, strength: 0.65 })
  draw(ways.fixes, { fill: paper, stroke: slate, weight: 0.16 })
  draw(compass.ring, { stroke: slate, weight: 0.2 })
  draw(compass.ticks, { stroke: slate, weight: 0.12 })
  draw(compass.needle, { fill: slate, stroke: slate, weight: 0.12 })
  draw(border.margin, { fill: paper })
  draw(border.ladder, { stroke: edge, weight: 0.5 })
  draw(border.lines, { stroke: edge, weight: 0.14 })
}

function terrain(rnd, width, height, bleed, plain) {
  const field = noise(rnd)
  const [ox, oy] = [rnd(0, 32), rnd(0, 32)]
  const raw = (x, y) => {
    const u = x / 46 + ox, v = y / 46 + oy
    const wx = u + 0.45 * field(u + 9, v + 4), wy = v + 0.45 * field(u + 3, v + 13)
    return field(wx, wy) + 0.38 * field(wx * 2.1, wy * 2.1) + 0.12 * field(wx * 4.7, wy * 4.7)
  }
  // The ground levels out under the big words, so the contours bend round them.
  const ground = (x, y) => {
    const dx = Math.max(plain.left - x, x - plain.right, 0)
    const dy = Math.max(plain.top - y, y - plain.bottom, 0)
    const free = smoothstep(Math.hypot(dx, dy) / 22)
    return PLAIN + (raw(x, y) - PLAIN) * free
  }
  const trace = contours(ground, {
    left: -bleed - 6, top: -bleed - 6, right: width + bleed + 6, bottom: height + bleed + 6, step: 1.8,
  })
  const land = { coast: trace(COAST), minor: '', major: '' }
  for (let n = -5; n <= 11; n++) {
    if (n) land[n % 4 ? 'minor' : 'major'] += trace(COAST + n * RISE)
  }
  return land
}

/** Meridians that meet at a far pole and parallels round it, with small ticks along both. */
function graticule(rnd, width, height) {
  const pole = [width * rnd(0.3, 0.7), -rnd(240, 320)]
  const gap = 27
  const reach = height / 2 - pole[1]
  const lean = rnd(0, 1)
  const angle = n => (n + lean) * gap / reach
  const radius = n => reach + (n + lean) * gap
  const on = (a, r) => polar(pole, Math.PI - a, r)
  let lines = ''
  for (let n = -6; n <= 6; n++) {
    lines += line(on(angle(n), radius(-6)), on(angle(n), radius(6)))
    const r = radius(n)
    lines += `M${at(on(angle(-6), r))}A${r} ${r} 0 0 0 ${at(on(angle(6), r))}`
    for (let m = -30; m <= 30; m++) {
      if (m % 5 === 0) continue
      const [a, s] = [angle(m / 5), radius(m / 5)]
      lines += line(on(a, r - 0.45), on(a, r + 0.45))
      lines += line(on(angle(n) - 0.45 / s, s), on(angle(n) + 0.45 / s, s))
    }
  }
  return {
    lines,
    meridianAt: (n, y) => pole[0] + Math.tan(angle(n)) * (y - pole[1]),
    parallelAt: (n, x) => pole[1] + Math.sqrt(radius(n) ** 2 - (x - pole[0]) ** 2),
  }
}

/** The border, with a ladder whose rungs fall where the graticule meets it. */
function frame(net, width, height, bleed) {
  const { outer, inner } = FRAME
  const [right, bottom] = [width - inner, height - inner]
  const rect = inset => `M${inset} ${inset}H${width - inset}V${height - inset}H${inset}Z`
  const middle = (outer + inner) / 2
  const inside = (value, end) => Math.min(end, Math.max(inner, value))
  let ladder = ''
  for (let n = -24; n < 24; n += 2) {
    for (const y of [middle, height - middle]) {
      const [a, b] = [n, n + 1].map(k => inside(net.meridianAt(k / 4, y), right))
      if (b > a) ladder += `M${at([a, y])}H${b.toFixed(2)}`
    }
    for (const x of [middle, width - middle]) {
      const [a, b] = [n, n + 1].map(k => inside(net.parallelAt(k / 4, x), bottom))
      if (b > a) ladder += `M${at([x, a])}V${b.toFixed(2)}`
    }
  }
  return { sheet: rect(-bleed), margin: rect(-bleed) + rect(inner), ladder, lines: rect(outer) + rect(inner) }
}

/** Lines from the rose to a few turning points and on, never through the words. */
function airways(rnd, width, height, centre, ring, clear) {
  const blocked = ([x, y]) => clear.some(b => x > b.left - 3 && x < b.right + 3 && y > b.top - 3 && y < b.bottom + 3)
  const along = ([ax, ay], [bx, by]) => Array.from({ length: 26 }, (_, n) => [ax + (bx - ax) * n / 25, ay + (by - ay) * n / 25])
  const free = (a, b) => !along(a, b).some(blocked)
  const clearOfRose = (a, b) => along(a, b).every(([x, y]) => Math.hypot(x - centre[0], y - centre[1]) > ring + 2)
  const inFrame = ([x, y]) => x > 8 && x < width - 8 && y > 8 && y < height - 8
  const fixes = []
  let ways = ''
  const start = rnd(0, TURN)
  for (let n = 0; n < 7; n++) {
    const angle = start + n * TURN / 7 + rnd(-0.15, 0.15)
    const fix = polar(centre, angle, ring + rnd(8, 26))
    if (!inFrame(fix) || !free(centre, fix)) continue
    ways += line(polar(centre, angle, ring), fix)
    const onward = angle + rnd(-0.5, 0.5)
    if (free(fix, polar(fix, onward, 60))) ways += line(fix, polar(fix, onward, 220))
    fixes.push(fix)
  }
  for (let n = 1; n < fixes.length; n++) {
    if (free(fixes[n - 1], fixes[n]) && clearOfRose(fixes[n - 1], fixes[n])) ways += line(fixes[n - 1], fixes[n])
  }
  const marks = fixes.map((fix, n) => n % 2 ? polygon(fix, 3, 1.5) : polygon(fix, 6, 1.5) + circle(fix, 0.25))
  return { lines: ways, fixes: marks.join('') }
}

/** A compass rose, turned a little off true. */
function rose(rnd, centre, ring) {
  const north = rnd(-0.35, 0.35)
  const inner = ring - 3.6
  let ticks = ''
  for (let n = 0; n < 72; n++) {
    const angle = north + n * TURN / 72
    const length = n % 6 === 0 ? 2.8 : n % 2 === 0 ? 1.6 : 0.8
    ticks += line(polar(centre, angle, ring), polar(centre, angle, ring - length))
  }
  for (let n = 1; n < 4; n++) {
    const angle = north + n * TURN / 4
    ticks += line(polar(centre, angle, 11), polar(centre, angle, inner))
  }
  const tip = polar(centre, north, ring + 3.6)
  const barb = shape([tip, polar(centre, north + 0.07, ring), polar(centre, north, ring)])
  return { ring: circle(centre, ring), ticks: circle(centre, inner) + ticks + line(polar(centre, north, 11), tip), needle: barb }
}
