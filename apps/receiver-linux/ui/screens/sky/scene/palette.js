// The colours of the sky, by the height of the sun. Each entry is a picture that was chosen by eye: five colours from
// the horizon to the top of the picture, the glow the sun leaves on the horizon, and the light and the shade on low
// clouds and on what is far up (thin cloud and the trails of aircraft, which stay in sunlight long after the ground).
// Everything in between is mixed in OKLab, which takes blue to orange without passing through grey.
import { clamp, mix, smooth } from './almanac.js'

//       sun   horizon    7 deg      19 deg     34 deg     55 deg       ground     glow       how much, how tall
const DAY = [
  [-18, ['#18264a', '#101c3c', '#0a132c', '#060b1e', '#030612'], '#060a16', '#3a2c40', 0.0, 0.05,
    // light and shade on low cloud, then on high cloud, the colour of the sun itself, and how many stars
    '#141c36', '#0a1024', '#1a2240', '#0e1530', '#000000', 1],
  [-12, ['#3f4266', '#20356a', '#122858', '#0a1a3e', '#060e26'], '#0b1022', '#a8503c', 0.62, 0.05,
    '#161f44', '#0d1532', '#2a3158', '#161f44', '#000000', 0.75],
  [-8, ['#7c5868', '#465c94', '#234a8a', '#122c66', '#0a1844'], '#141428', '#d05a38', 0.75, 0.06,
    '#343760', '#222c56', '#a8586a', '#252f5c', '#000000', 0.3],
  [-5, ['#c8744e', '#8e8eae', '#3f6aaa', '#1d4288', '#102862'], '#201a2e', '#f7703a', 0.9, 0.085,
    '#c8706c', '#38446e', '#f4866c', '#3c467a', '#ff5a30', 0.06],
  [-2.5, ['#e88448', '#b8948c', '#5c7cae', '#2a5096', '#193876'], '#2c2030', '#ff8440', 0.95, 0.1,
    '#ee8468', '#454a78', '#ffa070', '#5c608e', '#ff6c36', 0],
  [0, ['#ee8c44', '#cc9e80', '#6c8cb8', '#365fa2', '#204484'], '#3e2c36', '#ff9440', 1.0, 0.12,
    '#ff9c5a', '#544f7c', '#ffc890', '#847e9e', '#ff9044', 0],
  [3, ['#f0a252', '#d8b48e', '#7e9ec6', '#4272b0', '#285496'], '#5c464c', '#ffae54', 0.82, 0.14,
    '#ffd29c', '#6c6a8e', '#ffe8c0', '#aaa6c0', '#ffc474', 0],
  [8, ['#f0d6a8', '#c6d2da', '#82b2dc', '#4489cc', '#2264b2'], '#8a8a90', '#ffdc9c', 0.5, 0.17,
    '#fbe8c8', '#7e86aa', '#fff6e4', '#d0d4e2', '#ffe2b0', 0],
  [16, ['#e6e6dc', '#b0cfe8', '#6eaee4', '#3888d8', '#1b62bc'], '#a0b0c0', '#fff0d0', 0.26, 0.2,
    '#fff7e6', '#8a9abc', '#fffbf2', '#dce4f0', '#ffeec6', 0],
  [35, ['#c8dff3', '#9ac5ee', '#5a9ee4', '#2a78d2', '#1356b6'], '#9cb4cc', '#ffffff', 0.1, 0.2,
    '#ffffff', '#8ea4c6', '#ffffff', '#e0e9f5', '#fffaf0', 0],
]

// Under a closed sky, for each kind of one, by day and by night: the same five heights, then the light on the sheet
// and its dark. By day the light is what comes through where the sheet is thin, and the dark is the underside of its
// bellies. By night the light is what a town throws up at the cloud from below, and the dark is what lies out of
// its reach.
const GREY = {
  overcast: { day: ['#c4c8cc', '#adb3ba', '#979ea7', '#89919b', '#808893', '#dfe2e5', '#4b535f'], night: ['#4a4246', '#37353f', '#282a38', '#1f2233', '#191d2e', '#6b5a52', '#12151f'] },
  drizzle: { day: ['#c6cace', '#b9bec4', '#a9b0b8', '#9ea6af', '#98a0aa', '#d9dde0', '#858e99'], night: ['#4c4548', '#3d3a42', '#2f3039', '#272a36', '#222633', '#5f524e', '#1a1d28'] },
  rain: { day: ['#7f868d', '#737a82', '#69717a', '#616973', '#5b636d', '#959ca4', '#454d58'], night: ['#4a4144', '#3b373c', '#2b2a31', '#1f2029', '#191b25', '#5f514b', '#0e1018'] },
  storm: { day: ['#757c82', '#616971', '#4e5761', '#404853', '#38404b', '#c4c8c0', '#262d37'], night: ['#2f2d34', '#24242c', '#1a1c25', '#14161f', '#10121b', '#5e5653', '#08090f'] },
  snow: { day: ['#d9d8d7', '#c9cacd', '#b9bcc1', '#adb1b7', '#a6aab1', '#ebeae9', '#93989f'], night: ['#625352', '#544a4d', '#464048', '#3d3a45', '#373541', '#7a6862', '#2a2934'] },
  fog: { day: ['#bcc1c4', '#bdc2c5', '#bfc4c7', '#c2c6c9', '#c4c8cb', '#d8dbdc', '#9ea4a9'], night: ['#5a504d', '#564d4b', '#514948', '#4c4546', '#474143', '#5e534e', '#2c2a2e'] },
}

const lab = hex => {
  const [r, g, b] = [1, 3, 5].map(i => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 })
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]
}
/** Back to what the display is sent: red, green and blue from 0 to 1. */
const shown = ([L, a, b]) => {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
    .map(v => { const c = clamp(v); return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055 })
}
const blend = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)]
const scale = (c, k) => [c[0] * k, c[1], c[2]]

const KEYS = DAY.map(([at, sky, ground, glow, glowAmount, glowHeight, lowLit, lowShade, highLit, highShade, sun, stars]) =>
  ({ at, sky: sky.map(lab), ground: lab(ground), glow: lab(glow), glowAmount, glowHeight, lowLit: lab(lowLit), lowShade: lab(lowShade), highLit: lab(highLit), highShade: lab(highShade), sun: lab(sun), stars }))
const GREYS = Object.fromEntries(Object.entries(GREY).map(([name, { day, night }]) => [name, { day: day.map(lab), night: night.map(lab) }]))
const MOONLIGHT = lab('#8fa6d8')

function at(height) {
  const next = KEYS.findIndex(key => key.at >= height)
  if (next === 0) return KEYS[0]
  if (next < 0) return KEYS[KEYS.length - 1]
  const a = KEYS[next - 1], b = KEYS[next], t = (height - a.at) / (b.at - a.at), out = {}
  for (const name of Object.keys(a)) out[name] = typeof a[name] === 'number' ? mix(a[name], b[name], t) : Array.isArray(a[name][0]) ? a[name].map((c, i) => blend(c, b[name][i], t)) : blend(a[name], b[name], t)
  return out
}

/**
 * Every colour the painters need for a sky, as red, green and blue from 0 to 1.
 * @param sky what almanac.js worked out
 */
export function coloursOf(sky) {
  const key = { ...at(sky.sun.height) }
  // the two ends of the day are not the same picture: a morning is clearer and rosier, an evening warmer
  const low = 1 - smooth(5, 16, Math.abs(sky.sun.height)), turn = sky.sun.rising ? [0.014, -0.03] : [0.004, 0.012]
  const tint = (c, k = 1) => [c[0], c[1] + turn[0] * low * k, c[2] + turn[1] * low * k]
  for (const name of ['glow', 'lowLit', 'highLit', 'sun']) key[name] = tint(key[name])
  key.sky = key.sky.map((c, i) => tint(c, [1, 0.7, 0.25, 0, 0][i]))
  const daylight = smooth(-9, 6, sky.sun.height)
  const dark = 1 - smooth(-16, -6, sky.sun.height)
  // the moon lifts a clear night from navy to a blue that has light in it
  const moonlight = dark * smooth(-2, 8, sky.moon.height) * sky.moon.lit
  const closed = Math.max(sky.closed, sky.fog * 0.9)
  // Which closed sky it is (painted.js reads the same amounts): thin and flat in drizzle, heavy in rain, and each
  // kind takes over from the ones before it.
  const kinds = [['drizzle', smooth(0.1, 0.3, sky.rain) * (1 - smooth(0.4, 0.62, sky.rain))], ['rain', smooth(0.4, 0.62, sky.rain)], ['storm', sky.storm], ['snow', smooth(0, 0.35, sky.snow)], ['fog', sky.fog]]
  const grey = GREYS.overcast.day.map((_, i) => {
    const at = name => blend(GREYS[name].night[i], GREYS[name].day[i], daylight)
    const c = kinds.reduce((c, [name, share]) => blend(c, at(name), share), at('overcast'))
    // the heaviest rain is darker again, and a moon behind the sheet lifts all of it a little
    return blend(scale(c, 1 - 0.1 * smooth(0.7, 1, sky.rain) * (1 - sky.storm)), MOONLIGHT, moonlight * 0.07)
  })
  // a little of the hour still shows through a closed sky by day: warm at its ends
  const stops = key.sky.map((clear, i) => {
    const lit = blend(clear, MOONLIGHT, moonlight * 0.06)
    lit[0] += moonlight * 0.02
    const tinted = blend(grey[i], [grey[i][0], clear[1], clear[2]], [0.22, 0.18, 0.1, 0.06, 0.05][i] * (1 - dark))
    return blend(lit, tinted, closed)
  })
  const overLit = blend(grey[5], [grey[5][0], key.lowLit[1], key.lowLit[2]], 0.15 * (1 - dark)), overShade = grey[6]
  const lowLit = blend(blend(key.lowLit, MOONLIGHT, moonlight * 0.5), overLit, closed)
  const lowShade = blend(blend(key.lowShade, MOONLIGHT, moonlight * 0.08), overShade, closed)
  // under a closed sky the land is dark against the bright foot of the sheet, and fog is the colour of that foot
  const land = blend(scale(grey[4], 0.7), blend(stops[0], overLit, 0.5), sky.fog * 0.9)
  const highLit = blend(key.highLit, MOONLIGHT, moonlight * 0.35)

  const out = {
    sky: stops.map(shown), ground: shown(blend(key.ground, land, closed)),
    glow: shown(key.glow), glowAmount: key.glowAmount * (1 - closed * 0.86), glowHeight: key.glowHeight,
    lowLit: shown(lowLit), lowShade: shown(lowShade), highLit: shown(highLit), highShade: shown(key.highShade),
    sun: shown(key.sun), stars: key.stars, moonlight, daylight, dark, closed,
  }
  // what the lower third of the picture comes to, for whoever puts words in front of it
  const ground = [0, 1, 2].map(i => (out.sky[0][i] * 0.3 + out.sky[1][i] * 0.45 + out.sky[2][i] * 0.25) * (1 - 0.2 * out.glowAmount) + out.glow[i] * 0.2 * out.glowAmount)
  const cloudy = clamp(sky.cover * 0.5 * (1 - closed)), haze = [0, 1, 2].map(i => mix(out.lowShade[i], out.lowLit[i], 0.6))
  out.ground3 = ground.map((v, i) => mix(v, haze[i], cloudy * 0.35))
  out.light = 0.2126 * out.ground3[0] + 0.7152 * out.ground3[1] + 0.0722 * out.ground3[2]
  return out
}

export const css = c => `rgb(${c.map(v => Math.round(clamp(v) * 255)).join(' ')})`
