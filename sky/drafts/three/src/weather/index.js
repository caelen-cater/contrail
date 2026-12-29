// What a sky is made of, as plain values: layers of thick cloud, thin sheets of ice, what falls, and what hangs in the air.
import { KINDS } from './kinds.js'

const layer = (kind, more = {}) => {
  const { wind = [8, 1.5], less = 0, ...rest } = more, body = { kind, seed: 11, base: KINDS[kind].base, living: false, ...rest }
  return { ...body, wind, less, key: JSON.stringify(body) }
}

/** Thin sheets: height, optical thickness, how even they are, whether they are ice, and what they are made of (ice.js). */
const SHEET = {
  hooks: { high: 9400, thick: 0.9, even: 0, ice: 1, hooks: 1, fibres: 0.16, waves: 0, cover: 0.55 },
  threads: { high: 8800, thick: 0.75, even: 0.02, ice: 1, hooks: 0.12, fibres: 1, waves: 0, cover: 0.7 },
  veil: { high: 8200, thick: 0.42, even: 0.8, ice: 1, hooks: 0, fibres: 0.35, waves: 0.4, cover: 1 },
  glass: { high: 3600, thick: 4.4, even: 0.75, ice: 0, hooks: 0, fibres: 0.3, waves: 0.8, cover: 1 },
}
const sheet = (kind, { wind = [20, -4], ...more } = {}) => ({ ...SHEET[kind], wind, ...more })

export const NAMES = {
  scraps: o => ({ layers: [layer('cumulus', { base: 1500, amount: 0.02, tall: 0.6, ...o })] }),
  fair: o => ({ layers: [layer('cumulus', { amount: 0.5, ...o })] }),
  heaped: o => ({ layers: [layer('cumulus', { amount: 0.75, tall: 2.1, ...o })] }),
  rolls: o => ({ layers: [layer('stratocumulus', { amount: 0.9, ...o })], cover: 0.75 }),
  broken: o => ({ layers: [layer('stratocumulus', { amount: 0.5, ...o })], cover: 0.4 }),
  grey: o => ({ layers: [layer('stratus', o)], cover: 1 }),
  rain: o => ({ layers: [layer('scud', { ...o, wind: [13, 3] }), layer('nimbostratus', o)], cover: 1 }),
  mackerel: o => ({ layers: [layer('altocumulus', { ...o, wind: [14, -3] })], cover: 0.1 }),
  hooks: o => ({ layers: [], sheets: [sheet('hooks', o)] }),
  threads: o => ({ layers: [], sheets: [sheet('threads', o)] }),
  veil: o => ({ layers: [], sheets: [sheet('veil', o)] }),
  glass: o => ({ layers: [], sheets: [sheet('glass', o)], cover: 0.7 }),
  storm: o => ({ layers: [layer('storm', { ...o, wind: [2, 0] })], cover: 0.2 }),
  deck: o => ({ layers: [layer('deck', o)] }),
  large: o => ({ layers: [layer('cumulus', o)] }),
  two: o => ({ layers: [layer('cumulus', { amount: 0.35, ...o }), layer('altocumulus', { ...o, wind: [16, -5] })] }),
}
export const weather = (name, options = {}) => ({ name, cover: 0, sheets: [], ...NAMES[name](options) })
