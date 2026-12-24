/** SVG path for the dark modules of a QR matrix, one unit per module. */
export function qrPath({ size, rows }) {
  let d = ''
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; ) {
      if (rows[y]?.[x] !== '1') { x++; continue }
      let run = 1
      while (rows[y]?.[x + run] === '1') run++
      d += `M${x} ${y}h${run}v1h-${run}z`
      x += run
    }
  }
  return d
}

/** A QR code as an SVG element, quiet zone included. Colours come from CSS: `color` and `background`. */
export function qrSvg(qr, { quiet = 4, label = 'QR code' } = {}) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const side = qr.size + quiet * 2
  svg.setAttribute('viewBox', `${-quiet} ${-quiet} ${side} ${side}`)
  svg.setAttribute('shape-rendering', 'crispEdges')
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', label)
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', qrPath(qr))
  path.setAttribute('fill', 'currentColor')
  svg.append(path)
  return svg
}

// The trail drawing: every run of dark modules along a row is one short trail with rounded ends, and the three
// finders are round-cornered windows. Nothing covers a module, nothing is lighter than the ink and the centre of
// every module keeps its colour. It costs a little range against plain squares, so small codes stay plain.
const FINDER = 7
/** How much of a module's height a trail fills. Lower looks lighter, and starts to cost range under 0.86. */
const BAR = 0.9
/**
 * How round the end of a trail is. Half the height (0.45) is a full half-circle, and leaves a module that stands
 * alone a quarter lighter than a square: a camera far away then misses the code at some positions of its own grid.
 * At 0.36 the ends still read as round, and the code reads as far as plain squares do.
 */
const END = 0.36
const n = value => Number(value.toFixed(3))

/** A superellipse as a closed line: a window, with no seam where the straight side turns into the corner. */
function pane(cx, cy, half, power, clockwise) {
  const STEPS = 72, points = []
  for (let i = 0; i < STEPS; i++) {
    const t = ((clockwise ? i : STEPS - i) / STEPS) * Math.PI * 2, c = Math.cos(t), s = Math.sin(t)
    points.push(`${n(cx + half * Math.sign(c) * Math.abs(c) ** (2 / power))} ${n(cy + half * Math.sign(s) * Math.abs(s) ** (2 / power))}`)
  }
  return `M${points.join('L')}Z`
}

/**
 * The path of the dark parts drawn as trails, one unit per module. `bar` is how much of a module's height a trail
 * fills and `top` where it starts, both as shares of a module. A page that knows how many pixels a module gets
 * passes both, so that the gap between two rows is whole pixels: left to anti-aliasing, WebKit fills a gap of a
 * fraction of a pixel and the rows run into each other.
 */
export function qrTrailsPath({ size, rows }, { bar = BAR, top = (1 - bar) / 2 } = {}) {
  const inFinder = (x, y) => (x < FINDER && y < FINDER) || (x >= size - FINDER && y < FINDER) || (x < FINDER && y >= size - FINDER)
  const dark = (x, y) => x < size && rows[y]?.[x] === '1' && !inFinder(x, y)
  const r = Math.min(END, bar / 2), side = n(bar - 2 * r), turn = (x, y) => `a${r} ${r} 0 0 1 ${x} ${y}`
  let d = ''
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!dark(x, y)) continue
      let end = x
      while (dark(end + 1, y)) end++
      const along = n(end + 1 - x - 2 * r)
      d += `M${n(x + r)} ${n(y + top)}h${along}${turn(r, r)}v${side}${turn(-r, r)}h${-along}${turn(-r, -r)}v${-side}${turn(r, -r)}Z`
      x = end
    }
  }
  // A finder is found by its proportions, 1:1:3:1:1 across the middle. A window keeps them: only its corners give way.
  for (const [x, y] of [[0, 0], [size - FINDER, 0], [0, size - FINDER]]) {
    const cx = x + 3.5, cy = y + 3.5
    d += pane(cx, cy, 3.5, 4.6, true) + pane(cx, cy, 2.5, 4, false) + pane(cx, cy, 1.5, 3.2, true)
  }
  return d
}

/**
 * A QR code drawn as trails, as an SVG element, quiet zone included. Its colour is `color`; the plate behind it belongs
 * to the page. `crisp` is for a page that has put every edge on whole pixels: nothing is anti-aliased then, which WebKit
 * does to this many small shapes by swelling them until the rows touch.
 */
export function qrTrails(qr, { quiet = 4, label = 'QR code', bar, top, crisp = false } = {}) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const side = qr.size + quiet * 2
  svg.setAttribute('viewBox', `${-quiet} ${-quiet} ${side} ${side}`)
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', label)
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', qrTrailsPath(qr, { bar, top }))
  path.setAttribute('fill', 'currentColor')
  if (crisp) path.setAttribute('shape-rendering', 'crispEdges')
  svg.append(path)
  return svg
}
