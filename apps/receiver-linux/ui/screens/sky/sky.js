/**
 * The colour of the sky through the day.
 *
 * Each entry is a moment of the model day in sun.js, with six colours from
 * overhead down to the horizon.
 * Everything in between is mixed in OKLab, which keeps blue to orange clean.
 * `glow` is the light the sun leaves low in the sky and how strong it is,
 * `clouds` their colour high up and low down, `vapour` the colour of the trail,
 * `paper` what the QR code is printed on, `stars` how clearly they show.
 *
 * Neither dark nor light words read well on a mid-grey, so at dawn and at dusk
 * two entries five minutes apart take the sky behind them across it.
 */
const DAY = [
  { at: 0,    sky: ['#040912', '#071120', '#0b1a2e', '#11253c', '#1a3148', '#233b50'], glow: ['#5b7384', .10], clouds: ['#16263a', '#2d4356'], vapour: '#6f8699', paper: '#dfe6ea', stars: 1 },
  { at: 4.6,  sky: ['#050c18', '#091628', '#0f2338', '#173149', '#244259', '#335062'], glow: ['#7d8f96', .16], clouds: ['#1b2e43', '#4a5a64'], vapour: '#93a9bb', paper: '#dfe6ea', stars: .9 },
  { at: 5.6,  sky: ['#0b1c34', '#12304f', '#1e4666', '#305b76', '#4a6470', '#7a6758'], glow: ['#e59a6c', .45], clouds: ['#48607a', '#96705f'], vapour: '#e3c3ae', paper: '#efeeea', stars: .3 },
  { at: 5.72, sky: ['#102e4d', '#1e4968', '#3c5f75', '#6b6677', '#915f5e', '#9a6247'], glow: ['#eea877', .30], clouds: ['#66778a', '#a67a66'], vapour: '#ead0ba', paper: '#f2f0eb', stars: .15 },
  { at: 5.8,  sky: ['#224d79', '#487a9c', '#758f9f', '#9c8b95', '#c3897b', '#cd9168'], glow: ['#f3b88a', .45], clouds: ['#8d9ba4', '#c39a80'], vapour: '#f1dac6', paper: '#f7f4ee', stars: .05 },
  { at: 6.5,  sky: ['#2b5f8e', '#4f86ab', '#83abbf', '#b5c6c4', '#e2cfb3', '#f2bd8d'], glow: ['#ffd9a3', .75], clouds: ['#e9ddd2', '#fff0da'], vapour: '#fff0dd', paper: '#fdf9f2', stars: 0 },
  { at: 8.5,  sky: ['#3f86c0', '#66a3d0', '#94c1de', '#bdd8e4', '#dde6e3', '#efe6d3'], glow: ['#fff4d9', .55], clouds: ['#ffffff', '#ffffff'], vapour: '#ffffff', paper: '#ffffff', stars: 0 },
  { at: 12.5, sky: ['#0f5fa8', '#2b7fc3', '#5ca5da', '#92c5e6', '#c2deec', '#dbe8ec'], glow: ['#ffffff', .30], clouds: ['#ffffff', '#ffffff'], vapour: '#ffffff', paper: '#ffffff', stars: 0 },
  { at: 15.5, sky: ['#2a72ae', '#4d92c4', '#80b4d4', '#b0cdd8', '#d9dccf', '#ecdcb9'], glow: ['#fff0c8', .45], clouds: ['#ffffff', '#fffaf0'], vapour: '#fffdf6', paper: '#ffffff', stars: 0 },
  { at: 17.4, sky: ['#3b6f9a', '#6695b0', '#9bb4b8', '#cfc4a6', '#ecc685', '#efb066'], glow: ['#ffdc94', .80], clouds: ['#f4ead9', '#fff0cf'], vapour: '#fff1d6', paper: '#fffaf0', stars: 0 },
  { at: 18.7, sky: ['#2d5680', '#5a809d', '#8b9a9f', '#c5a485', '#e6935a', '#dc6d3c'], glow: ['#ffb765', .85], clouds: ['#d8b49c', '#a8573f'], vapour: '#ffd9b0', paper: '#fdf4e8', stars: 0 },
  { at: 19,   sky: ['#2d4f75', '#587a93', '#878c92', '#ab8173', '#cd7847', '#d0673d'], glow: ['#ffa75c', .70], clouds: ['#a68f86', '#9c5440'], vapour: '#fbcda6', paper: '#f9f1e7', stars: 0 },
  { at: 19.08, sky: ['#1d3d61', '#365a77', '#5f6975', '#8a655f', '#ab5832', '#a24c2e'], glow: ['#ff9e55', .30], clouds: ['#7d7476', '#8a4c3c'], vapour: '#f7c19c', paper: '#f6eee4', stars: .05 },
  { at: 19.6, sky: ['#0c1f3a', '#143453', '#234f6c', '#3c6478', '#6c5d57', '#984529'], glow: ['#ff8a45', .65], clouds: ['#3b5264', '#6a3a35'], vapour: '#f0a98a', paper: '#f1ebe2', stars: .3 },
  { at: 20.8, sky: ['#060e1d', '#0a1a30', '#112b45', '#1b3d56', '#2f5262', '#4d5a5c'], glow: ['#c07a55', .30], clouds: ['#182b40', '#3c4a52'], vapour: '#a3b2bf', paper: '#e4e8e9', stars: .8 },
  { at: 22.5, sky: ['#040912', '#071120', '#0b1a2e', '#11253c', '#1a3148', '#233b50'], glow: ['#5b7384', .10], clouds: ['#16263a', '#2d4356'], vapour: '#6f8699', paper: '#dfe6ea', stars: 1 },
]
const HEIGHTS = [0, .27, .5, .7, .87, 1]
const STEPS = 24

/**
 * @param {number} hour of the model day, 0 to 24, fractions welcome
 * @param {[number, number]} words where the words start and stop, as parts of the height
 */
export function skyAt(hour, words) {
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
    background: `radial-gradient(50% 44% at 92% 104%, ${glow}${alpha}, ${glow}00), linear-gradient(${stops.join(', ')})`,
    clouds: [blend(from.clouds[0], to.clouds[0]), blend(from.clouds[1], to.clouds[1])],
    glow,
    vapour: blend(from.vapour, to.vapour),
    paper: blend(from.paper, to.paper),
    stars: number(from.stars, to.stars),
    tone: toneFor(words.map(height => lightness(along(colours, height)))),
  }
}

/** Whether dark or light words read better against the lightest and the darkest sky behind them. */
function toneFor(behind) {
  const [ink, white] = [.009, .924]    // how light --colour-ink and --colour-text-on-ink are
  const dark = (Math.min(...behind) + .05) / (ink + .05)
  const light = (white + .05) / (Math.max(...behind) + .05)
  return dark > light ? 'day' : 'night'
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

const hex = colour => '#' + rgb(colour).map(v => {
  const e = v <= .0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - .055
  return Math.round(e * 255).toString(16).padStart(2, '0')
}).join('')

/** Relative luminance, as contrast is reckoned. */
function lightness(colour) {
  const [r, g, b] = rgb(colour)
  return .2126 * r + .7152 * g + .0722 * b
}

/** Linear light, 0 to 1. */
function rgb([L, a, b]) {
  const l = (L + .3963377774 * a + .2158037573 * b) ** 3
  const m = (L - .1055613458 * a - .0638541728 * b) ** 3
  const s = (L - .0894841775 * a - 1.2914855480 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + .2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s,
    -.0041960863 * l - .7034186147 * m + 1.7076147010 * s,
  ].map(v => Math.min(1, Math.max(0, v)))
}

/**
 * The Plough and the stars around it, as they stand in the northern sky: across
 * and down from the middle in hundredths of the display's shorter side, and
 * magnitude (smaller is brighter).
 */
export const STARS = [
  [16.6, -5.7, 1.8], [19.8, 1.7, 2.4], [10.1, 8.5, 2.4], [5, 4.2, 3.3], [-2.9, 5.9, 1.8], [-9.3, 6.8, 2.2],
  [-16.4, 13.9, 1.9], [-12.8, -24.7, 2.1], [-17.6, -23.5, 3], [-13.3, -8.7, 3.7], [-4.8, 32.5, 2.9], [24.1, 19.3, 3],
  [38.5, 15.8, 3.4], [38.2, 18.4, 3.1], [40.6, -2.2, 3.2], [39.5, -21.8, 3.4], [-35.5, -18.7, 2.7], [-29.8, -8.2, 3.3],
  [-34.5, -28.9, 3.2], [-33.3, 26.2, 3], [-40.2, 19.3, 3.5], [50.9, -3.8, 3.1], [29.2, -15.8, 3.7], [-59.9, -28.4, 2.2],
  [-55.8, -22.7, 2.8], [90.1, -10, 1.6], [94.1, -2.2, 1.2], [57.9, 19.7, 3.1], [91.1, 30.3, 3.9], [63.7, 37.7, 3],
  [61.2, 17.1, 3.1],
]
