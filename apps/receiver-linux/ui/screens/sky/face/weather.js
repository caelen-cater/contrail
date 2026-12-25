// The weather in a word or two and one small drawing, from a WMO code. The drawings are lines of one weight with
// round ends, on a grid of 24, in the colour of the type beside them: a solid cloud beside thin digits would be the
// heaviest thing on the display.
const n = value => Math.round(value * 100) / 100
/** The weight of every line, in units of the grid: a little more than the stem of the temperature beside it. */
const LINE = 1.85

const circle = (cx, cy, r) => ({ cx, cy, r })
/** Where two circles cross, the upper of the two points. */
function crossing(a, b) {
  const dx = b.cx - a.cx, dy = b.cy - a.cy, d = Math.hypot(dx, dy)
  const along = (a.r * a.r - b.r * b.r + d * d) / (2 * d), half = Math.sqrt(Math.max(0, a.r * a.r - along * along))
  const mx = a.cx + dx * along / d, my = a.cy + dy * along / d
  const one = [mx + dy * half / d, my - dx * half / d], two = [mx - dy * half / d, my + dx * half / d]
  return one[1] < two[1] ? one : two
}
/** An arc of `c`, clockwise on the display, from where the line is to `to`. */
function arc(c, from, to) {
  const turn = (Math.atan2(to[1] - c.cy, to[0] - c.cx) - Math.atan2(from[1] - c.cy, from[0] - c.cx) + Math.PI * 4) % (Math.PI * 2)
  return `A${n(c.r)} ${n(c.r)} 0 ${turn > Math.PI ? 1 : 0} 1 ${n(to[0])} ${n(to[1])}`
}

/** The outline of a cloud: three lobes on a flat foot. `x`, `y` move it, `k` is its size. */
function cloudPath(x = 0, y = 0, k = 1) {
  const at = (cx, cy, r) => circle(x + cx * k, y + cy * k, r * k)
  const left = at(7.1, 14.7, 3.8), top = at(11.5, 11.5, 4.9), right = at(16.8, 14.2, 4.3), foot = y + 18.5 * k
  const start = [left.cx, foot], end = [right.cx, foot], one = crossing(left, top), two = crossing(top, right)
  return `M${n(end[0])} ${n(foot)}H${n(start[0])}${arc(left, start, one)}${arc(top, one, two)}${arc(right, two, end)}Z`
}
const line = (d, width = LINE) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`
const cloud = (x, y, k) => line(cloudPath(x, y, k))

/** A sun: a ring and eight rays. `hidden` are the rays something stands in front of, counted clockwise from the one that points right. */
function sun(cx, cy, r, from, to, hidden = []) {
  let rays = ''
  for (let i = 0; i < 8; i++) {
    if (hidden.includes(i)) continue
    const c = Math.cos(i * Math.PI / 4), s = Math.sin(i * Math.PI / 4)
    rays += `M${n(cx + c * from)} ${n(cy + s * from)}L${n(cx + c * to)} ${n(cy + s * to)}`
  }
  return line(`M${n(cx + r)} ${cy}A${r} ${r} 0 1 1 ${n(cx - r)} ${cy}A${r} ${r} 0 1 1 ${n(cx + r)} ${cy}Z${rays}`)
}
/** A crescent: the outline of a disc with a bite taken out of it by another. `turn` is where the bite is, in radians. */
function moon(cx, cy, r, turn = -0.7) {
  const disc = circle(cx, cy, r), bite = circle(cx + Math.cos(turn) * r * 0.62, cy + Math.sin(turn) * r * 0.62, r * 0.84)
  const dx = bite.cx - cx, dy = bite.cy - cy, d = Math.hypot(dx, dy)
  const along = (r * r - bite.r * bite.r + d * d) / (2 * d), half = Math.sqrt(r * r - along * along)
  const mx = cx + dx * along / d, my = cy + dy * along / d
  const a = [mx + dy * half / d, my - dx * half / d], z = [mx - dy * half / d, my + dx * half / d]
  return line(`M${n(z[0])} ${n(z[1])}A${n(r)} ${n(r)} 0 1 1 ${n(a[0])} ${n(a[1])}A${n(bite.r)} ${n(bite.r)} 0 0 0 ${n(z[0])} ${n(z[1])}Z`)
}

let masks = 0
/** Draws `behind` with a gap where the cloud at (x, y, k) passes before it, and then the cloud: two shapes that never touch. */
function before(behind, x, y, k) {
  const id = `sky-face-gap-${++masks}`, path = cloudPath(x, y, k)
  return `<mask id="${id}" maskUnits="userSpaceOnUse" x="-2" y="-2" width="28" height="28"><rect x="-2" y="-2" width="28" height="28" fill="#fff"/>`
    + `<path d="${path}" fill="#000" stroke="#000" stroke-width="${LINE + 2.7}" stroke-linejoin="round"/></mask><g mask="url(#${id})">${behind}</g>${cloud(x, y, k)}`
}
/** What falls: slanted strokes for rain, dots for drizzle and hail, and flakes for snow. */
const fall = (xs, y, length) => line(xs.map(x => `M${x} ${y}l${n(-length * 0.34)} ${length}`).join(''))
const dots = points => points.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.05" fill="currentColor"/>`).join('')
const flakes = points => line(points.map(([x, y]) => [0, 1, 2].map(i => {
  const dx = n(Math.sin(i * Math.PI / 3) * 2.3), dy = n(Math.cos(i * Math.PI / 3) * 2.3)
  return `M${n(x - dx)} ${n(y - dy)}L${n(x + dx)} ${n(y + dy)}`
}).join('')).join(''), 1.15)
const bolt = (x = 0) => line(`M${12.9 + x} 16.4l-2.5 3.5h3.3l-2 3.3`)

/** The sun or the moon, high on the left, behind a cloud that stands lower on the right. */
const lit = (day, high) => before(day ? sun(8.3, high ? 7.2 : 8.6, 3.1, 5.6, 7.3, [0, 1, 2]) : moon(8.6, high ? 7 : 8.4, 5.4, -0.55), 3.2, high ? -0.6 : 2.6, 0.84)
const RAISED = [1.2, -3.4, 0.9]

const ART = {
  clear: day => day ? sun(12, 12, 4.2, 7.4, 9.8) : moon(11.4, 12.4, 7.6),
  few: day => before(day ? sun(10.2, 10.2, 4, 7, 9.1, [0, 1, 2]) : moon(10, 10.4, 6.8, -0.6), 9.4, 8.2, 0.6),
  partly: day => lit(day, false),
  overcast: () => before(cloud(7.6, -1.4, 0.62), 0, 2.2, 0.92),
  fog: () => cloud(...RAISED) + line('M5.2 18.4h13.6M8 22h8'),
  drizzle: () => cloud(...RAISED) + dots([[8.6, 18.6], [12.2, 18.6], [15.8, 18.6], [10.2, 21.8], [13.8, 21.8]]),
  rain: () => cloud(...RAISED) + fall([8.9, 12.7, 16.5], 18.2, 3.6),
  downpour: () => cloud(...RAISED) + fall([7.6, 10.9, 14.2, 17.5], 17.9, 4.6),
  sleet: () => cloud(...RAISED) + fall([8.4, 17.6], 18.2, 3.6) + flakes([[12.4, 20.4]]),
  snow: () => cloud(...RAISED) + flakes([[8.7, 20.4], [15.6, 20.4]]),
  showers: day => lit(day, true) + fall([10.4, 14.2, 18], 18.2, 3.6),
  flurries: day => lit(day, true) + flakes([[10.6, 20.6], [17.2, 20.6]]),
  thunder: () => cloud(...RAISED) + bolt(),
  hail: () => cloud(...RAISED) + bolt(-2.4) + dots([[16, 18.8], [14.6, 22]]),
}
/** [drawing, words by day, words by night] for each WMO code a report can carry. */
const KINDS = {
  0: ['clear', 'Sunny', 'Clear'], 1: ['few', 'Mostly sunny', 'Mostly clear'], 2: ['partly', 'Partly cloudy'], 3: ['overcast', 'Overcast'],
  45: ['fog', 'Fog'], 48: ['fog', 'Freezing fog'],
  51: ['drizzle', 'Light drizzle'], 53: ['drizzle', 'Drizzle'], 55: ['drizzle', 'Heavy drizzle'], 56: ['sleet', 'Freezing drizzle'], 57: ['sleet', 'Freezing drizzle'],
  61: ['rain', 'Light rain'], 63: ['rain', 'Rain'], 65: ['downpour', 'Heavy rain'], 66: ['sleet', 'Freezing rain'], 67: ['sleet', 'Freezing rain'],
  71: ['snow', 'Light snow'], 73: ['snow', 'Snow'], 75: ['snow', 'Heavy snow'], 77: ['snow', 'Snow grains'],
  80: ['showers', 'Light showers'], 81: ['showers', 'Showers'], 82: ['showers', 'Heavy showers'],
  85: ['flurries', 'Snow showers'], 86: ['flurries', 'Heavy snow showers'],
  95: ['thunder', 'Thunderstorm'], 96: ['hail', 'Thunder and hail'], 99: ['hail', 'Thunder and hail'],
}

/** What to say and to draw for this weather, or null for a code that means nothing to us. `day` stands in when the report does not say. */
export function weatherKind({ code, isDay }, day = true) {
  const kind = KINDS[code]
  if (!kind) return null
  const sunUp = typeof isDay === 'boolean' ? isDay : day
  return { words: sunUp ? kind[1] : kind[2] ?? kind[1], svg: `<svg viewBox="0 0 24 24" aria-hidden="true">${ART[kind[0]](sunUp)}</svg>` }
}
