// What a sky is made of, as plain values: layers of thick cloud, thin sheets high up, what falls, and what hangs in the air.
import { smooth } from '../math.js'
import { KINDS_OF_ICE } from './ice.js'
import { KINDS } from './kinds.js'

/** A layer of thick cloud. `key` names what it is made of: the same key is the same cloud. `less` shrinks it, in metres, until it is gone. */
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

/** By name: what a person would call it. */
const NAMES = {
  scraps: o => ({ layers: [layer('cumulus', { base: 1500, amount: 0.02, tall: 0.6, ...o })], sheets: [sheet('hooks', { share: 0.8 })] }),
  fair: o => ({ layers: [layer('cumulus', { amount: 0.5, ...o })] }),
  large: o => ({ layers: [layer('cumulus', { amount: 0.5, ...o })] }),
  heaped: o => ({ layers: [layer('cumulus', { amount: 0.75, tall: 2.1, ...o })] }),
  rolls: o => ({ layers: [layer('stratocumulus', { amount: 0.9, ...o })] }),
  grey: o => ({ layers: [layer('stratocumulus', { amount: 1, ...o })] }),
  broken: o => ({ layers: [layer('stratocumulus', { amount: 0.5, ...o })] }),
  overcast: o => ({ layers: [layer('stratus', o)], sheets: [] }),
  rain: o => ({ layers: [layer('scud', { ...o, faster: 1.6, aside: 0.15 }), layer('nimbostratus', o)], sheets: [] }),
  showers: o => ({ layers: [layer('cumulus', { base: 1000, amount: 0.85, tall: 2.6, rains: 0.6, ...o })], sheets: [sheet('threads', { share: 0.5 })] }),
  mackerel: o => ({ layers: [layer('altocumulus', { ...o, faster: 1.8, aside: -0.4 })] }),
  hooks: () => ({ layers: [], sheets: [sheet('hooks')] }),
  threads: () => ({ layers: [], sheets: [sheet('threads')] }),
  halo: () => ({ layers: [], sheets: [sheet('veil'), sheet('threads', { share: 0.4 })] }),
  glass: () => ({ layers: [], sheets: [sheet('glass')] }),
  storm: o => ({ layers: [layer('storm', { ...o, faster: 0.3, rains: 0.2 })], sheets: [] }),
  deck: o => ({ layers: [layer('deck', o)] }),
}

const known = new Map()
/** A weather with everything that the sky asks for, from one that says only a part: `{ scene: 'fair', seed: 28 }`. */
export function complete(weather = {}, seed = 7) {
  if (weather.layers) return { wind: [8, 1.5], sheets: [], haze: 1, falls: [], ...weather }
  const { scene = 'fair', wind = [8, 1.5], living = false, hero = null, seed: own = seed, ...rest } = weather, key = JSON.stringify([scene, living, hero, own])
  if (!known.has(key)) { if (known.size > 40) known.clear(); known.set(key, NAMES[scene]({ seed: own, living, ...(hero ? { hero } : {}) })) }
  const { ice, ...more } = rest
  return { wind, haze: 1, falls: [], sheets: ice === 0 ? [] : [sheet('hooks', { share: ice ?? 0.5 })], ...known.get(key), ...more }
}

/**
 * What the cover does to the light below it: how closed it is, how much seeps through, how much sun the thin sheets leave, how
 * high its underside is, and `mean`, how much of the sky is cloud.
 */
export function coverOf({ layers, sheets }) {
  let open = 1, leaks = 1, low = 1e5, mean = 0
  for (const it of layers) {
    const { cover, base, form } = KINDS[it.kind], [closed, through] = cover(it), there = closed * (1 - smooth(0, 380 * form.size, it.less ?? 0))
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
