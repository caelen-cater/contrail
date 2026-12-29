// What a sky is made of, as plain values: layers of thick cloud, thin sheets high up, what falls, and what hangs in the air.
import { smooth } from '../math.js'
import { KINDS } from './kinds.js'

/** A layer of thick cloud. `key` names what it is made of: the same key is the same cloud. `less` shrinks it, in metres, until it is gone. */
export function layer(kind, { less = 0, faster = 1, aside = 0, wind, ...more } = {}) {
  const body = { kind, seed: 11, base: KINDS[kind].base, living: false, ...more }
  return { ...body, less, faster, aside, ...(wind ? { wind } : {}), key: JSON.stringify(body) }
}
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
  scraps: o => ({ layers: [layer('cumulus', { base: 1500, amount: 0.02, tall: 0.6, ...o })], ice: 0.6 }),
  fair: o => ({ layers: [layer('cumulus', { amount: 0.5, ...o })] }),
  large: o => ({ layers: [layer('cumulus', { amount: 0.5, ...o })] }),
  heaped: o => ({ layers: [layer('cumulus', { amount: 0.75, tall: 2.1, ...o })] }),
  rolls: o => ({ layers: [layer('stratocumulus', { amount: 0.9, ...o })] }),
  grey: o => ({ layers: [layer('stratocumulus', { amount: 1, ...o })] }),
  broken: o => ({ layers: [layer('stratocumulus', { amount: 0.5, ...o })] }),
  overcast: o => ({ layers: [layer('stratus', o)], ice: 0 }),
  rain: o => ({ layers: [layer('scud', { ...o, faster: 1.6, aside: 0.15 }), layer('nimbostratus', o)], ice: 0 }),
  mackerel: o => ({ layers: [layer('altocumulus', { ...o, faster: 1.8, aside: -0.4 })] }),
  storm: o => ({ layers: [layer('storm', { ...o, faster: 0.3 })], ice: 0 }),
  deck: o => ({ layers: [layer('deck', o)] }),
}

const known = new Map()
/** A weather with everything that the sky asks for, from one that says only a part: `{ scene: 'fair', seed: 28 }`. */
export function complete(weather = {}, seed = 7) {
  if (weather.layers) return { wind: [8, 1.5], ice: 0, haze: 1, falls: [], ...weather }
  const { scene = 'fair', wind = [8, 1.5], living = false, hero = null, seed: own = seed, ...rest } = weather, key = JSON.stringify([scene, living, hero, own])
  if (!known.has(key)) { if (known.size > 40) known.clear(); known.set(key, NAMES[scene]({ seed: own, living, ...(hero ? { hero } : {}) })) }
  return { wind, ice: 0.3, haze: 1, falls: [], ...known.get(key), ...rest }
}

/**
 * What the cover does to the light below it: how closed it is, how much seeps through, how much sun the thin sheets leave, how
 * high its underside is, and `mean`, how much of the sky is cloud.
 */
export function coverOf({ layers }) {
  let open = 1, leaks = 1, low = 1e5, mean = 0
  for (const it of layers) {
    const { cover, base, form } = KINDS[it.kind], [closed, through] = cover(it), there = closed * (1 - smooth(0, 380 * form.size, it.less ?? 0))
    open *= 1 - there; leaks *= 1 - there * (1 - through); mean = Math.max(mean, KINDS[it.kind].mean(it) * (1 - smooth(0, 380 * form.size, it.less ?? 0))); if (there > 0.05) low = Math.min(low, it.base ?? base)
  }
  const closed = 1 - open
  return { closed, leaks: closed > 0.01 ? Math.max(0.05, (leaks - open) / closed) : 1, sun: 1, low, mean }
}
