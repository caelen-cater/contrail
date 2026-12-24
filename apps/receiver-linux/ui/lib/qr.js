/** SVG path for the dark modules of a QR matrix, one unit per module. */
export function qrPath({ size, rows }) {
  let d = ''
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; ) {
      if (rows[y][x] !== '1') { x++; continue }
      let run = 1
      while (rows[y][x + run] === '1') run++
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
