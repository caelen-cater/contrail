/**
 * The colour of the sky through the day.
 *
 * Each entry is a moment, with six colours from overhead down to the horizon.
 * Everything in between is mixed in OKLab, which keeps blue to orange clean.
 * `glow` is the light the sun leaves low in the sky, `vapour` the colour of the
 * trail, `paper` what the QR code is printed on, `stars` how clearly they show.
 */
const DAY = [
  { at: 0,    sky: ['#040912', '#071120', '#0b1a2e', '#11253c', '#1a3148', '#233b50'], glow: ['#5b7384', .10], vapour: '#8fa6ba', paper: '#dfe6ea', stars: 1 },
  { at: 4.6,  sky: ['#050c18', '#091628', '#0f2338', '#173149', '#244259', '#335062'], glow: ['#7d8f96', .16], vapour: '#93a9bb', paper: '#dfe6ea', stars: .9 },
  { at: 5.7,  sky: ['#0d2038', '#163454', '#264e70', '#3d6983', '#6b8388', '#a58f7e'], glow: ['#f0b48a', .62], vapour: '#e3c3ae', paper: '#efeeea', stars: .25 },
  { at: 6.5,  sky: ['#2b5f8e', '#4f86ab', '#83abbf', '#b5c6c4', '#e2cfb3', '#f2bd8d'], glow: ['#ffd9a3', .75], vapour: '#fff0dd', paper: '#fdf9f2', stars: 0 },
  { at: 8.5,  sky: ['#3f86c0', '#66a3d0', '#94c1de', '#bdd8e4', '#dde6e3', '#efe6d3'], glow: ['#fff4d9', .55], vapour: '#ffffff', paper: '#ffffff', stars: 0 },
  { at: 12.5, sky: ['#0f5fa8', '#2b7fc3', '#5ca5da', '#92c5e6', '#c2deec', '#dbe8ec'], glow: ['#ffffff', .30], vapour: '#ffffff', paper: '#ffffff', stars: 0 },
  { at: 15.5, sky: ['#2a72ae', '#4d92c4', '#80b4d4', '#b0cdd8', '#d9dccf', '#ecdcb9'], glow: ['#fff0c8', .45], vapour: '#fffdf6', paper: '#ffffff', stars: 0 },
  { at: 17.4, sky: ['#3b6f9a', '#6695b0', '#9bb4b8', '#cfc4a6', '#ecc685', '#efb066'], glow: ['#ffdc94', .80], vapour: '#fff1d6', paper: '#fffaf0', stars: 0 },
  { at: 18.7, sky: ['#2d5680', '#557b98', '#8b9a9f', '#c5a485', '#e6935a', '#dc6d3c'], glow: ['#ffb765', .85], vapour: '#ffd9b0', paper: '#fdf4e8', stars: 0 },
  { at: 19.7, sky: ['#0c1f3a', '#143453', '#234f6c', '#40697a', '#7a6a60', '#a9532f'], glow: ['#ff8a45', .75], vapour: '#f0a98a', paper: '#f1ebe2', stars: .3 },
  { at: 20.8, sky: ['#060e1d', '#0a1a30', '#112b45', '#1b3d56', '#2f5262', '#4d5a5c'], glow: ['#c07a55', .30], vapour: '#a3b2bf', paper: '#e4e8e9', stars: .8 },
  { at: 22.5, sky: ['#040912', '#071120', '#0b1a2e', '#11253c', '#1a3148', '#233b50'], glow: ['#5b7384', .10], vapour: '#8fa6ba', paper: '#dfe6ea', stars: 1 },
]
const HEIGHTS = [0, .27, .5, .7, .87, 1]
const STEPS = 24

/** @param {number} hour local time, 0 to 24, fractions welcome */
export function skyAt(hour) {
  const t = ((hour % 24) + 24) % 24
  const next = DAY.findIndex(moment => moment.at > t)
  const to = DAY[next] ?? { ...DAY[0], at: 24 }
  const from = DAY[next - 1] ?? DAY.at(-1)
  const k = (t - from.at) / (to.at - from.at)
  const colours = from.sky.map((colour, i) => mixLab(lab(colour), lab(to.sky[i]), k))
  const blend = (a, b) => hex(mixLab(lab(a), lab(b), k))
  const number = (a, b) => a + (b - a) * k

  const stops = Array.from({ length: STEPS + 1 }, (_, i) => `${hex(along(colours, i / STEPS))} ${(i / STEPS * 100).toFixed(1)}%`)
  const glow = blend(from.glow[0], to.glow[0])
  const alpha = Math.round(number(from.glow[1], to.glow[1]) * 255).toString(16).padStart(2, '0')
  return {
    background: `radial-gradient(75% 46% at 76% 104%, ${glow}${alpha}, ${glow}00), linear-gradient(${stops.join(', ')})`,
    vapour: blend(from.vapour, to.vapour),
    paper: blend(from.paper, to.paper),
    stars: number(from.stars, to.stars),
    // Words sit on the lower half, so that is where light or dark is decided.
    tone: along(colours, .74)[0] > .56 ? 'day' : 'night',
  }
}

/** A smooth curve through the six colours: straight segments would show as bands on a large display. */
function along(colours, height) {
  let i = HEIGHTS.findIndex(h => h >= height)
  i = Math.max(i, 1)
  const [y0, y1] = [HEIGHTS[i - 1], HEIGHTS[i]]
  const u = (height - y0) / (y1 - y0)
  const slope = (j, c) => {
    const [a, b] = [Math.max(j - 1, 0), Math.min(j + 1, colours.length - 1)]
    return (colours[b][c] - colours[a][c]) / (HEIGHTS[b] - HEIGHTS[a]) * (y1 - y0)
  }
  return [0, 1, 2].map(c =>
    (2 * u ** 3 - 3 * u ** 2 + 1) * colours[i - 1][c] + (u ** 3 - 2 * u ** 2 + u) * slope(i - 1, c) +
    (3 * u ** 2 - 2 * u ** 3) * colours[i][c] + (u ** 3 - u ** 2) * slope(i, c))
}

const mixLab = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k)

function lab(colour) {
  const [r, g, b] = [1, 3, 5].map(i => {
    const v = parseInt(colour.slice(i, i + 2), 16) / 255
    return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4
  })
  const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b)
  const m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b)
  const s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b)
  return [
    .2104542553 * l + .7936177850 * m - .0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + .4505937099 * s,
    .0259040371 * l + .7827717662 * m - .8086757660 * s,
  ]
}

function hex([L, a, b]) {
  const l = (L + .3963377774 * a + .2158037573 * b) ** 3
  const m = (L - .1055613458 * a - .0638541728 * b) ** 3
  const s = (L - .0894841775 * a - 1.2914855480 * b) ** 3
  return '#' + [
    4.0767416621 * l - 3.3077115913 * m + .2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s,
    -.0041960863 * l - .7034186147 * m + 1.7076147010 * s,
  ].map(v => {
    const e = v <= .0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - .055
    return Math.round(Math.min(1, Math.max(0, e)) * 255).toString(16).padStart(2, '0')
  }).join('')
}

/**
 * The Plough and the stars around it, as they stand in the northern sky: across
 * and down from the middle in hundredths of the display's shorter side, and
 * magnitude (smaller is brighter).
 */
export const STARS = [
  [21.5, -7.4, 1.8], [25.6, 2.2, 2.4], [13.1, 11, 2.4], [6.4, 5.4, 3.3], [-3.8, 7.7, 1.8], [-12.1, 8.8, 2.2], [-21.2, 18, 1.9],
  [-16.6, -31.9, 2.1], [-22.8, -30.4, 3], [-17.3, -11.3, 3.7], [31.1, 25, 3], [49.8, 20.4, 3.4], [49.4, 23.8, 3.1],
  [52.5, -2.9, 3.2], [51.1, -28.2, 3.4], [37.9, -20.5, 3.7], [-45.9, -24.2, 2.7], [-38.5, -10.6, 3.3], [-44.7, -37.4, 3.2],
  [-52, 25, 3.5], [65.9, -4.9, 3.1], [-77.5, -36.8, 2.2], [-72.3, -29.4, 2.8], [-79.3, 24, 2.2],
]
