// The weather in a word or two and one drawing, from a WMO code. The drawings are solid, in the colour of the words
// beside them, on a grid of 48: a cloud, a sun or a moon, and round-ended strokes of one weight for everything that falls.
// The words here are the only ones the face has for weather.
const n = value => Math.round(value * 100) / 100
/** Nothing drawn is thinner than this: 0.33vmin at the size the face shows a drawing. */
const WEIGHT = 3
const strokes = (d, width = WEIGHT) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round"/>`

const CLOUD = '<circle cx="13.5" cy="31" r="7"/><circle cx="23.5" cy="24.5" r="10"/><circle cx="34" cy="29.5" r="8.5"/><rect x="13.5" y="27" width="20.5" height="11"/>'
const cloud = (x = 0, y = 0, scale = 1) => `<g transform="translate(${x} ${y}) scale(${scale})">${CLOUD}</g>`

/** A sun with eight rays. `hidden` are the rays a cloud stands in front of, counted clockwise from the one that points right. */
function sun(cx, cy, r, from, to, hidden = []) {
  let rays = ''
  for (let i = 0; i < 8; i++) {
    if (hidden.includes(i)) continue
    const c = Math.cos(i * Math.PI / 4), s = Math.sin(i * Math.PI / 4)
    rays += `M${n(cx + c * from)} ${n(cy + s * from)}L${n(cx + c * to)} ${n(cy + s * to)}`
  }
  return `<circle cx="${cx}" cy="${cy}" r="${r}"/>${strokes(rays)}`
}

/** A crescent: a disc with a bite taken out of it by another disc. */
function moon(cx, cy, r, turn = -0.6) {
  const bite = r * 0.86, away = r * 0.62
  const along = (r * r - bite * bite + away * away) / (2 * away), half = Math.sqrt(r * r - along * along)
  const mx = cx + Math.cos(turn) * along, my = cy + Math.sin(turn) * along
  const ax = mx + Math.sin(turn) * half, ay = my - Math.cos(turn) * half, zx = mx - Math.sin(turn) * half, zy = my + Math.cos(turn) * half
  return `<path d="M${n(ax)} ${n(ay)}A${r} ${r} 0 1 0 ${n(zx)} ${n(zy)}A${n(bite)} ${n(bite)} 0 0 1 ${n(ax)} ${n(ay)}z"/>`
}

const star = (cx, cy, r) => `<path d="M${cx} ${cy - r}Q${cx} ${cy} ${cx + r} ${cy}Q${cx} ${cy} ${cx} ${cy + r}Q${cx} ${cy} ${cx - r} ${cy}Q${cx} ${cy} ${cx} ${cy - r}z"/>`
const flake = (cx, cy, r = 3.4) => strokes(`M${cx - r} ${cy}h${2 * r}M${n(cx - r / 2)} ${n(cy - r * 0.87)}l${r} ${n(r * 1.74)}M${n(cx + r / 2)} ${n(cy - r * 0.87)}l${-r} ${n(r * 1.74)}`, 2.5)
const fall = (xs, y, length) => strokes(xs.map(x => `M${x} ${y}l${n(-length * 0.36)} ${length}`).join(''))

let masks = 0
/** Draws `behind` with a gap where `front` passes before it, and then `front`: two shapes that never touch. */
function layered(behind, front) {
  const id = `sky-face-gap-${++masks}`
  return `<mask id="${id}" maskUnits="userSpaceOnUse" x="-2" y="-2" width="52" height="52"><rect x="-2" y="-2" width="52" height="52" fill="#fff"/>`
    + `<g fill="#000" stroke="#000" stroke-width="5.4" stroke-linejoin="round">${front}</g></mask><g mask="url(#${id})">${behind}</g>${front}`
}
const lit = (day, high) => layered(day ? sun(15.5, high ? 12 : 16, 6.2, 10, 13.2, [0, 1, 2]) : moon(15, high ? 11.5 : 15.5, 10, -0.9), cloud(3.5, high ? -5 : 4))
const BOLT = '<path d="M27 30l-8.6 9.6h5.2l-2.8 8 9.8-11h-5.4l3.4-6.6z"/>'

const ART = {
  clear: day => day ? sun(24, 24, 9, 14.6, 19.2) : moon(22, 25, 14) + star(38, 12, 5.2) + star(42.5, 24.5, 3),
  few: day => layered(day ? sun(20, 20, 8, 12.6, 16.6, [1, 2]) : moon(19, 20, 12.5), cloud(18.5, 15.5, 0.62)),
  partly: day => lit(day, false),
  overcast: () => layered(cloud(19, -1.5, 0.6), cloud(0, 4)),
  fog: () => cloud(0, -8) + strokes('M9 37.5h30M14 44.5h20'),
  drizzle: () => cloud(0, -8) + fall([15.5, 24.5, 33.5], 36.5, 3) + fall([20, 29], 42.5, 3),
  rain: () => cloud(0, -8) + fall([15.5, 24.5, 33.5], 37, 7),
  downpour: () => cloud(0, -8) + fall([13, 20.5, 28, 35.5], 36.5, 9),
  sleet: () => cloud(0, -8) + fall([15.5, 33.5], 37, 7) + flake(23.5, 41.5),
  snow: () => cloud(0, -8) + flake(15, 39) + flake(32.5, 39) + flake(23.8, 44.6),
  showers: day => lit(day, true) + fall([19, 28, 37], 36.5, 7),
  flurries: day => lit(day, true) + flake(19, 38.6) + flake(35, 38.6) + flake(27, 44.6),
  thunder: () => cloud(0, -9) + BOLT,
  hail: () => cloud(0, -9) + BOLT.replace('<path', '<path transform="translate(-5 0)"') + '<circle cx="35.5" cy="36" r="2.4"/><circle cx="31.5" cy="43.5" r="2.4"/>',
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
  return { words: sunUp ? kind[1] : kind[2] ?? kind[1], svg: `<svg viewBox="0 0 48 48" fill="currentColor" aria-hidden="true">${ART[kind[0]](sunUp)}</svg>` }
}
