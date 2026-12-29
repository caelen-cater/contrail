// What a sky is made of, as plain values: layers of thick cloud, thin sheets high up, what falls, and what hangs in the air.
// `weather('fair')` takes a name, `weather({ code: 61, cloud: 100, … })` the numbers of a weather service, and
// `change(a, b, x)` is what lies between two of them.
import { clamp, lot, mix, smooth } from '../math.js'
import { KINDS_OF_ICE } from './ice.js'
import { KINDS } from './kinds.js'

/**
 * A layer of thick cloud. `key` names what it is made of: the same key is the same cloud. `less` shrinks it, in metres,
 * until it is gone, `rains` is how many of its tallest clouds rain. It goes with the wind of the weather, `faster` and turned `aside`.
 */
export function layer(kind, { less = 0, rains = 0, faster = 1, aside = 0, wind, ...more } = {}) {
  const body = { kind, seed: 11, base: KINDS[kind].base, living: false, ...more }
  return { ...body, less, rains, faster, aside, ...(wind ? { wind } : {}), key: JSON.stringify(body) }
}
/** A thin sheet high up. `share`: how much of it there is, 0 to 1. */
export const sheet = (kind, more = {}) => ({ kind, faster: 2.4, aside: -0.1, share: 1, ...KINDS_OF_ICE[kind], ...more })

/**
 * How far the air of a layer has come, in metres to the east and south: with a wind of its own, or with the wind of the
 * weather, a little faster and to one side. A weather whose wind changes says itself how far it has come (`way`).
 */
export function wayOf(weather, { wind, faster = 1, aside = 0 }, time) {
  if (wind) return [wind[0] * time, wind[1] * time]
  const [x, z] = weather.way ?? weather.wind.map(v => v * time), c = Math.cos(aside) * faster, s = Math.sin(aside) * faster
  return [x * c - z * s, x * s + z * c]
}

const rain = amount => ({ kind: 'rain', amount }), snow = amount => ({ kind: 'snow', amount })
/** By name: what a person would call it. `o` are options for its clouds, such as `seed`, `amount`, `living` and `hero`. */
const NAMES = {
  clear: o => ({ sheets: [sheet('hooks', { seed: o.seed, share: 0.3, cover: 0.14 })] }),
  scraps: o => ({ layers: [layer('cumulus', { base: 1500, amount: 0.02, tall: 0.6, ...o })], sheets: [sheet('hooks', { seed: o.seed, share: 0.8 })] }),
  fair: o => ({ layers: [layer('cumulus', { amount: 0.55, tall: 1.12, ...o })], sheets: [sheet('hooks', { seed: o.seed, share: 0.35, cover: 0.3 })] }),
  heaped: o => ({ layers: [layer('cumulus', { amount: 0.75, tall: 2.1, ...o })], sheets: [sheet('threads', { seed: o.seed, share: 0.35, cover: 0.4 })] }),
  broken: o => ({ layers: [layer('stratocumulus', { amount: 0.5, ...o })], sheets: [sheet('threads', { seed: o.seed, share: 0.4, cover: 0.45 })] }),
  rolls: o => ({ layers: [layer('stratocumulus', { amount: 0.9, ...o })] }),
  overcast: o => ({ layers: [layer('stratus', { base: 620, ...o })], haze: 3 }),
  mackerel: o => ({ layers: [layer('altocumulus', { amount: 0.85, faster: 1.8, aside: -0.4, ...o })], sheets: [sheet('threads', { seed: o.seed, share: 0.25 })] }),
  hooks: o => ({ sheets: [sheet('hooks', { seed: o.seed })] }),
  threads: o => ({ sheets: [sheet('threads', { seed: o.seed })] }),
  halo: o => ({ sheets: [sheet('veil', { seed: o.seed }), sheet('threads', { seed: o.seed, share: 0.4 })] }),
  glass: o => ({ layers: [layer('scud', { base: 1150, amount: 0.2, ...o })], sheets: [sheet('glass', { seed: o.seed })], haze: 2 }),
  mist: o => ({ layers: [layer('cumulus', { base: 1500, amount: 0.02, tall: 0.6, ...o })], sheets: [sheet('threads', { seed: o.seed, share: 0.4, cover: 0.5 })], fog: { top: 26, uneven: 22, sight: 420, patchy: 0.8 }, haze: 5, still: 0.25 }),
  fog: o => ({ sheets: [sheet('glass', { seed: o.seed, share: 0.5, even: 0.85, threads: 0.25 })], fog: { top: 104, uneven: 46, sight: 300, patchy: 0.1 }, haze: 7, still: 0.25 }),
  drizzle: o => ({ layers: [layer('stratus', { base: 380, ...o })], falls: [{ kind: 'drizzle', amount: 0.7 }], veil: { sight: 6000, curtains: 0.4, from: 420 }, haze: 4, wet: 0.7 }),
  rain: o => ({ layers: [layer('stratocumulus', { amount: 1.1, ...o, faster: 1.4, aside: 0.15, leaks: 0.55 }), layer('nimbostratus', { base: 1500, ...o, leaks: 0.45 })], falls: [rain(0.6)], veil: { sight: 30000, curtains: 1, from: 900 }, haze: 2.4, wet: 1 }),
  downpour: o => ({ layers: [layer('scud', { amount: 0.8, ...o, faster: 1.6, aside: 0.15 }), layer('nimbostratus', { base: 620, ...o })], falls: [rain(1)], veil: { sight: 5000, curtains: 1, from: 700 }, haze: 3, wet: 1 }),
  showers: o => ({ layers: [layer('cumulus', { base: 1000, amount: 0.85, tall: 2.6, rains: 0.6, ...o })], sheets: [sheet('threads', { seed: o.seed, share: 0.4, cover: 0.36 })], wet: 0.6 }),
  snow: o => ({ layers: [layer('scud', { amount: 0.8, ...o, faster: 1.4, aside: 0.15 }), layer('nimbostratus', { base: 700, ...o, form: { deep: 8.5 }, leaks: 0.38 })], falls: [snow(0.7)], veil: { sight: 18000, curtains: 1, from: 800, white: 1 }, haze: 2, lying: 1 }),
  flurries: o => ({ layers: [layer('cumulus', { base: 900, amount: 0.8, tall: 1.7, rains: 0.7, ...o })], sheets: [sheet('threads', { seed: o.seed, share: 0.4, cover: 0.36 })], falls: [snow(0.2)], lying: 0.8 }),
  storm: o => ({ layers: [layer('storm', { ...o, faster: 0.3, rains: 3 })], sheets: [], haze: 1.7 }),
  deck: o => ({ layers: [layer('deck', o)], sheets: [sheet('threads', { seed: o.seed, share: 0.45, cover: 0.9 })] }),
}
// Older names, and the clouds of the film's flights.
Object.assign(NAMES, { grey: o => ({ layers: [layer('stratocumulus', { amount: 1, ...o })] }), large: NAMES.fair })
export const WEATHERS = Object.keys(NAMES).filter(name => !['grey', 'large'].includes(name))

const known = new Map()
const BASIS = { layers: [], sheets: [], falls: [], fog: null, veil: null, haze: 1, wet: 0, lying: 0, lightning: 1 }
/** A weather with everything that the sky asks for, from one that says only a part: `{ scene: 'fair', seed: 28 }`. */
export function complete(weather = {}, seed = 7) {
  if (weather.layers) return { wind: [8, 1.5], ...BASIS, ...weather }
  const { scene = 'fair', wind = [8, 1.5], living = false, hero = null, seed: own = seed, ice, ...rest } = weather, key = JSON.stringify([scene, living, hero, own])
  if (!known.has(key)) { if (known.size > 40) known.clear(); known.set(key, NAMES[scene]({ seed: own, living, ...(hero ? { hero } : {}) })) }
  const made = known.get(key)
  return { wind: wind.map(v => v * (made.still ?? 1)), ...BASIS, ...made, ...(ice === undefined ? {} : { sheets: ice > 0 ? [sheet('hooks', { share: ice, seed: own })] : [] }), ...rest }
}

/**
 * A weather by a name (see WEATHERS) or from the numbers of a service such as Open-Meteo.
 * @param what a name, or { code (WMO), cloud, low, mid, high (per cent of the sky), wind: { speed km/h, from degrees }, temp, unit,
 *   rain, snow (mm in an hour), depth (metres of snow on the ground), sight (metres) }; everything but `code` may be left out
 * @param options seed; living: clouds that come and go; wind: metres a second to the east and south, instead of the service's;
 *   above: the same day as it is seen from over the clouds
 */
export function weather(what, { seed = 7, living = typeof what !== 'string', wind, above = false, ...more } = {}) {
  if (above) return over(weather(what, { seed, living, wind, ...more }), { seed, living })
  if (typeof what === 'string') return complete({ scene: what, seed, living, ...(wind ? { wind } : {}), ...more }, seed)
  const { code = 0, cloud = [5, 20, 50, 100][code] ?? 95, wind: blows, temp, unit = 'C' } = what, celsius = temp === undefined ? 12 : unit === 'F' ? (temp - 32) / 1.8 : temp
  const speed = (blows?.speed ?? 14) / 3.6 * 1.5, from = (blows?.from ?? 260) * Math.PI / 180, own = { seed, living }   // the wind of the clouds is stronger than that of the streets
  const it = kindOf(what, code, cloud, celsius, own, lot(seed, 5)), made = { ...BASIS, ...it }
  if (what.sight > 0 && !made.fog) made.haze = Math.max(made.haze, clamp(90 / (what.sight / 1000), 1, 14))
  if (what.depth !== undefined) made.lying = Math.max(made.lying, smooth(0.005, 0.06, what.depth))
  return { ...made, wind: wind ?? [-Math.sin(from) * speed * (made.still ?? 1), Math.cos(from) * speed * (made.still ?? 1)], ...more }
}

/** The same day from over its clouds: a broken deck with high tops, or a sea of cloud where the sky below is closed. What falls, falls below. */
function over(made, o) {
  const { mean, closed } = coverOf(made), shut = Math.max(mean, closed), sheets = made.sheets.filter(it => it.high > 7000)
  const layers = shut > 0.8 ? [layer('stratocumulus', { base: 2600, amount: 1, ...o }), layer('cumulus', { base: 2500, amount: 0.15, tall: 1.9, ...o })] : shut > 0.17 ? [layer('deck', o)] : [layer('cumulus', { base: 1900, amount: 0.7, tall: 1.6, ...o })]
  return { ...made, layers, sheets: sheets.length ? sheets : [sheet('hooks', { share: 0.35 })], falls: [], fog: null, veil: null, haze: 1 }
}

/** Which of the skies a report means. `luck` lets two days with the same numbers differ. */
function kindOf({ low, mid, high }, code, cloud, celsius, o, luck) {
  const named = (name, more = {}) => ({ ...NAMES[name](o), ...more })
  if (code === 45 || code === 48) return named(cloud < 60 ? 'mist' : 'fog', code === 48 ? { lying: 0.25 } : {})
  if (code >= 51 && code <= 57) return named('drizzle', { falls: [{ kind: 'drizzle', amount: [0.4, 0.4, 0.7, 0.7, 1, 0.5, 0.9][code - 51] }] })
  if (code === 61 || code === 66) return named('rain', { falls: [rain(0.28)], veil: { sight: 22000, curtains: 1, from: 900 } })
  if (code === 63) return named('rain')
  if (code === 65 || code === 67) return named('downpour')
  if (code >= 71 && code <= 77) { const much = [0.35, 0, 0.7, 0, 1, 0, 0.45][code - 71] || 0.5; return named('snow', { falls: [snow(much)], veil: { sight: mix(30000, 13000, much), curtains: 1, from: 800, white: 1 }, lying: celsius > 2 ? 0.45 : 1 }) }
  if (code >= 80 && code <= 82) { const much = (code - 79) / 3; return { ...named('showers'), layers: [layer('cumulus', { base: 1000, amount: 0.75 + 0.2 * much, tall: 2.2 + 0.7 * much, rains: much, ...o })], falls: code > 80 ? [rain(0.12 * much)] : [] } }
  if (code === 85 || code === 86) return named('flurries', { falls: [snow(code === 86 ? 0.5 : 0.2)], lying: celsius > 2 ? 0.4 : 0.9 })
  if (code >= 95) return named('storm', { falls: code > 95 ? [rain(0.3)] : [], wet: 0.6 })
  // Dry weather: from what lies at which height, if the service says so.
  const layers = [], sheets = [], some = low !== undefined || mid !== undefined || high !== undefined, l = some ? low ?? 0 : cloud > 85 ? cloud : cloud * 0.75, m = some ? mid ?? 0 : luck > 0.7 && cloud < 80 ? cloud * 0.6 : 0, h = some ? high ?? 0 : cloud > 85 ? 0 : (6 + 26 * luck * luck) * clamp(cloud / 30, 0.1, 1)
  if (l > 92) layers.push(luck < 0.35 ? layer('stratus', { base: 620, ...o }) : layer('stratocumulus', { amount: l > 97 ? 1.2 : 1, ...o }))
  else if (l > 55) layers.push(layer('stratocumulus', { amount: mix(0.45, 0.95, (l - 55) / 37), ...o }))
  else if (l > 4) layers.push(layer('cumulus', { base: Math.round(clamp(900 + 45 * celsius, 700, 1900) / 100) * 100, amount: Math.round(clamp(l / 55) * 9) / 10, tall: celsius > 14 && l > 30 ? 1.3 : 0.9, ...o }))
  if (m > 80) sheets.push(sheet('glass', { seed: o.seed })); else if (m > 12) layers.push(layer('altocumulus', { amount: Math.round(mix(0.35, 0.9, m / 80) * 10) / 10, ...o, faster: 1.8, aside: -0.4 }))
  if (m <= 80) { if (h > 75) sheets.push(sheet('veil', { seed: o.seed }), sheet('threads', { seed: o.seed, share: 0.4 })); else if (h > 40) sheets.push(sheet('threads', { seed: o.seed, share: mix(0.45, 1, (h - 40) / 35), cover: mix(0.45, 0.8, (h - 40) / 35) })); else if (h > 3) sheets.push(sheet('hooks', { seed: o.seed, share: mix(0.3, 0.8, h / 40), cover: mix(0.12, 0.6, h / 40) })) }
  return { layers, sheets, haze: l > 92 ? 3 : cloud < 12 ? 1.6 : 1 }   // an empty sky has the dust of a dry day, and the colour that it gives the horizon
}

const GONE = 430 // metres after which a cloud of size 1 is no more
/**
 * What lies between two weathers: at 0 it is `a`, at 1 it is `b`. Clouds dissolve while others form, sheets and rain fade,
 * fog rises. In minutes nobody sees it happen, in seconds it is a film. For a wind that turns give `way` as well.
 */
export function change(a, b, x) {
  a = complete(a); b = complete(b); if (x <= 0) return a; if (x >= 1) return b
  const gone = smooth(0.08, 0.85, x), come = 1 - smooth(0.15, 0.92, x), has = (list, it) => list.some(o => o.key === it.key), size = it => KINDS[it.kind].form.size, less = (it, by) => ({ ...it, less: Math.max(it.less ?? 0, by * GONE * size(it)) })
  const both = (one, two, by) => two ? { ...two, less: mix(one.less ?? 0, two.less ?? 0, by), rains: mix(one.rains ?? 0, two.rains ?? 0, by) } : null
  const layers = [...a.layers.map(it => both(it, b.layers.find(o => o.key === it.key), x) ?? less(it, gone)), ...b.layers.filter(it => !has(a.layers, it)).map(it => less(it, come))].filter(it => (it.less ?? 0) < GONE * size(it) - 1)
  const same = (one, two) => one.kind === two.kind, sheets = [...a.sheets.map(it => ({ ...it, share: mix(it.share, b.sheets.find(o => same(o, it))?.share ?? 0, x) })), ...b.sheets.filter(it => !a.sheets.some(o => same(o, it))).map(it => ({ ...it, share: it.share * x }))]
  const falls = [...a.falls.map(it => ({ ...it, amount: mix(it.amount, b.falls.find(o => same(o, it))?.amount ?? 0, x) })), ...b.falls.filter(it => !a.falls.some(o => same(o, it))).map(it => ({ ...it, amount: it.amount * smooth(0.6, 1, x) }))]
  // How far one sees changes as the light that is lost in a metre does.
  const hang = (one, two) => !one && !two ? null : { ...(two ?? one), ...Object.fromEntries(Object.keys(two ?? one).filter(k => k !== 'sight' && one && two).map(k => [k, mix(one[k] ?? 0, two[k] ?? 0, x)])), sight: 1 / ((one?.sight ? 1 / one.sight : 1e-6) * (one && two ? 1 - x : 1 - smooth(0, 0.6, x)) + (two?.sight ? 1 / two.sight : 1e-6) * (one && two ? x : smooth(0.45, 1, x))) }
  const part = k => mix(a[k] ?? BASIS[k], b[k] ?? BASIS[k], x)
  return { ...b, layers, sheets, falls, fog: hang(a.fog, b.fog), veil: hang(a.veil, b.veil), haze: part('haze'), wet: part('wet'), lying: part('lying'), lightning: part('lightning'), wind: [0, 1].map(i => mix(a.wind[i], b.wind[i], x)) }
}

/** How much a sky differs from the one of a moment ago, for whoever gathers pictures: 1 is as much as one can just see happen. */
export function paceOf(before, now) {
  if (!before || before === now) return 0
  const was = new Map(before.layers.map(it => [it.key, it.less ?? 0])), shares = new Map(before.sheets.map(it => [it.kind, it.share])); let most = 0
  for (const it of now.layers) if (was.has(it.key)) most = Math.max(most, Math.abs((it.less ?? 0) - was.get(it.key)) / KINDS[it.kind].form.size)
  for (const it of now.sheets) most = Math.max(most, Math.abs(it.share - (shares.get(it.kind) ?? 0)) * 300)
  return most
}

/**
 * What the cover does to the light below it: how closed it is, how much seeps through, how much sun the thin sheets leave, how
 * high its underside is, and `mean`, how much of the sky is cloud.
 */
export function coverOf({ layers, sheets }) {
  let open = 1, leaks = 1, low = 1e5, mean = 0
  for (const it of layers) {
    const { cover, base, form } = KINDS[it.kind], [closed, leaks_] = cover(it), through = it.leaks ?? leaks_, there = closed * (1 - smooth(0, 380 * form.size, it.less ?? 0))
    open *= 1 - there; leaks *= 1 - there * (1 - through); mean = Math.max(mean, KINDS[it.kind].mean(it) * (1 - smooth(0, 380 * form.size, it.less ?? 0))); if (there > 0.05) low = Math.min(low, it.base ?? base)
  }
  let sun = 1
  for (const it of sheets) {
    const thick = it.thick * it.share * (it.even + (1 - it.even) * 0.3 * it.cover), there = it.even * (1 - Math.exp(-0.4 * thick)); sun *= Math.exp(-0.4 * thick)
    open *= 1 - there; leaks *= 1 - there * 0.35; if (there > 0.3) low = Math.min(low, it.high)
  }
  const closed = 1 - open
  return { closed, leaks: closed > 0.01 ? Math.max(0.05, (leaks - open) / closed) : 1, sun, low, mean }
}
