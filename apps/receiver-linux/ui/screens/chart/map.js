import { contours, noise, random } from './terrain.js'

const FRAME = { outer: 2.2, inner: 3.4 }
const COAST = -0.1
const RISE = 0.085
const PLAIN = COAST + RISE / 2
const TURN = Math.PI * 2

const polar = ([x, y], angle, r) => [x + Math.sin(angle) * r, y - Math.cos(angle) * r]
const at = ([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`
const line = (a, b) => `M${at(a)}L${at(b)}`
const circle = ([x, y], r) => `M${at([x - r, y])}a${r} ${r} 0 1 1 ${2 * r} 0a${r} ${r} 0 1 1 ${-2 * r} 0Z`
const shape = points => `M${points.map(at).join('L')}Z`
const smoothstep = t => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x) }

/**
 * Draws the sheet for one display as SVG markup. The same name always gives the
 * same map. Lengths are hundredths of the shorter side of the display.
 *   width, height: the display
 *   bleed: how far the paper reaches past the display, which hides the drift
 *   mark: { x, y, width, height, ring }, the display's own mark and its compass rose
 *   clear: boxes that words go in, { left, top, right, bottom }
 */
export function drawMap({ name, width, height, bleed, mark, clear }) {
  const rnd = random(name)
  const centre = [mark.x, mark.y]
  const net = graticule(rnd, width, height)
  const land = terrain(rnd, width, height, bleed, clear[0])
  const box = `${-bleed} ${-bleed} ${width + 2 * bleed} ${height + 2 * bleed}`

  return `<svg class="map" viewBox="${box}" aria-hidden="true">
    <path class="land" d="${land.coast}"/>
    <path class="contour" d="${land.minor}"/>
    <path class="contour major" d="${land.major}"/>
    <path class="net" d="${net.lines}"/>
    ${airways(rnd, width, height, centre, mark.ring, clear)}
    ${rose(rnd, centre, mark)}
    ${frame(net, width, height, bleed)}
  </svg>`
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
  const height2 = (x, y) => {
    const dx = Math.max(plain.left - x, x - plain.right, 0)
    const dy = Math.max(plain.top - y, y - plain.bottom, 0)
    const free = smoothstep(Math.hypot(dx, dy) / 22)
    return PLAIN + (raw(x, y) - PLAIN) * free
  }
  const trace = contours(height2, {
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
      const [a, s] = [angle(m / 5), radius(m / 5)]
      const half = m % 5 ? 0.45 : 0
      if (!half) continue
      lines += line(on(a, r - half), on(a, r + half))
      lines += line(on(angle(n) - half / s, s), on(angle(n) + half / s, s))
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
  const rect = (inset, sweep) => `M${inset} ${inset}${sweep
    ? `V${height - inset}H${width - inset}V${inset}Z`
    : `H${width - inset}V${height - inset}H${inset}Z`}`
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
  return `<path class="margin" d="${rect(-bleed)}${rect(inner, true)}"/>
    <path class="ladder" d="${ladder}"/>
    <path class="neat" d="${rect(outer)}${rect(inner)}"/>`
}

function airways(rnd, width, height, centre, ring, clear) {
  const blocked = ([x, y]) => clear.some(b => x > b.left - 3 && x < b.right + 3 && y > b.top - 3 && y < b.bottom + 3)
  const free = (a, b) => {
    for (let t = 0; t <= 1; t += 0.04) if (blocked([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])) return false
    return true
  }
  const inFrame = ([x, y]) => x > 8 && x < width - 8 && y > 8 && y < height - 8
  const fixes = []
  let ways = ''
  const start = rnd(0, TURN)
  for (let n = 0; n < 9; n++) {
    const angle = start + n * TURN / 9 + rnd(-0.15, 0.15)
    const fix = polar(centre, angle, ring + rnd(8, 26))
    if (!inFrame(fix) || !free(centre, fix)) continue
    ways += line(polar(centre, angle, ring), fix)
    const onward = angle + rnd(-0.5, 0.5)
    if (free(fix, polar(fix, onward, 60))) ways += line(fix, polar(fix, onward, 220))
    fixes.push(fix)
  }
  for (let n = 1; n < fixes.length; n++) if (free(fixes[n - 1], fixes[n])) ways += line(fixes[n - 1], fixes[n])
  const marks = fixes.map((fix, n) => n % 2
    ? shape([0, 1, 2].map(k => polar(fix, k * TURN / 3, 1.5)))
    : shape([0, 1, 2, 3, 4, 5].map(k => polar(fix, (k + 0.5) * TURN / 6, 1.5))) + circle(fix, 0.25))
  return `<path class="airway" d="${ways}"/><path class="fix" d="${marks.join('')}"/>`
}

function rose(rnd, centre, mark) {
  const { ring, width, height } = mark
  const north = rnd(-0.35, 0.35)
  let ticks = ''
  for (let n = 0; n < 72; n++) {
    const angle = north + n * TURN / 72
    const length = n % 6 === 0 ? 3 : n % 2 === 0 ? 1.8 : 1
    ticks += line(polar(centre, angle, ring), polar(centre, angle, ring - length))
  }
  let hollow = '', solid = ''
  for (let n = 0; n < 4; n++) {
    const angle = north + n * TURN / 4
    const tip = polar(centre, angle, ring - 4.5)
    const waist = side => polar(centre, angle + side * TURN / 8, ring * 0.3)
    hollow += shape([tip, waist(-1), centre])
    solid += shape([tip, waist(1), centre])
  }
  const arrow = shape([polar(centre, north, ring + 5), polar(centre, north - 0.05, ring), polar(centre, north + 0.05, ring)])
  const box = grow => `M${at([mark.x - width / 2 - grow, mark.y - height / 2 - grow])}h${width + 2 * grow}v${height + 2 * grow}h${-width - 2 * grow}Z`
  return `<g class="rose">
    <path d="${circle(centre, ring)}${circle(centre, ring - 3.8)}${ticks}${hollow}"/>
    <path class="solid" d="${solid}${arrow}"/>
    <path class="plate" d="${box(1.3)}"/>
    <path class="self" d="${box(0)}"/>
  </g>`
}
