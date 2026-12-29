// Which step of quality this computer can keep up with, for quality 'auto'.

/**
 * The ladder: a step (QUALITY in sky.js), how large its picture is against what the step would give it, and what a frame
 * costs against the lowest rung, as measured on a Mac. The size of the picture goes first, because nobody sees a tenth of
 * it, and the rays and the land follow.
 */
export const LADDER = [['least', 0.62, 1], ['least', 0.8, 1.35], ['least', 1, 1.8], ['low', 0.82, 2.6], ['low', 1, 3.5], ['good', 0.84, 5], ['good', 1, 6.6], ['best', 0.84, 8.2], ['best', 1, 10.4]]
/** How much larger the picture of a camera that rests is: a new one is put together over some frames, and nobody waits for it. */
export const CALM = [['', 1, 1], ['', 1.2, 1.35], ['', 1.44, 1.85], ['', 1.72, 2.5]]
const START = { least: 2, low: 4, good: 6, best: 8 }, HEARD = 9
/** Where to begin on a card that nothing is known about: graphics that are built into a processor, and phones, begin lower. */
const guess = card => /intel|mali|adreno|powervr|videocore|vivante|radeon(\(tm\))? (r[2-7]\b|vega|graphics)|geforce (gt|mx|[6-9]\d\d\b)/i.test(card) || globalThis.matchMedia?.('(pointer: coarse)').matches ? 'low' : 'good'

/** Down at once and as far as it takes, up a rung at a time, and for a long time not again to one that was too much. */
export function makeJudge(card, budget, { now = () => performance.now(), ladder = LADDER, start = () => START[guess(card)], memory = 'contrail.sky.rung' } = {}) {
  const top = ladder.length - 1, recall = () => { try { const m = JSON.parse(localStorage.getItem(memory)); return m?.card === card && ladder[m.rung] ? m.rung : null } catch { return null } }
  let rung = recall() ?? start(), roof = top, took = [], since = 0, deaf = 0, rested = false, shut = 0, again = 1_800_000
  const go = to => { rung = to; since = 0; took = []; deaf = 2; it.cost = 0; try { localStorage.setItem(memory, JSON.stringify({ card, rung })) } catch { /* a page without a memory */ } }
  const close = under => { if (!shut || now() - shut > 600_000) again = Math.min(86_400_000, again * 2); roof = Math.max(0, under); shut = now() }
  const it = {
    get step() { return ladder[rung][0] }, get size() { return ladder[rung][1] }, get rung() { return rung }, cost: 0,
    /** The browser has taken the card away. That may have had to do with this. */
    hurt() { close(rung - 1); go(Math.max(0, rung - 2)) },
    /**
     * Told what a frame has cost, in ms. A camera that rests makes frames cheap, and says nothing of what they cost when
     * it moves on (`rests`): such frames lead to no better rung.
     */
    hear(cost, rests) {
      if (deaf-- > 0) return // the first frames after a change have more to do
      if (rests !== rested) { rested = rests; took = [] }
      took.push(cost); const sorted = [...took].sort((a, b) => a - b), middle = sorted[took.length >> 1], hopeless = took.length > 4 && sorted[1] > budget * 2
      if (took.length < HEARD && !hopeless) return
      took = []; since++; it.cost = middle
      // A page may stay open for weeks, and what was too much while something else kept the card busy need not be later. So
      // the better rungs are open again after an hour, then after two, and so on up to a day
      if (roof < top && now() - shut > again) roof = top
      if (middle > budget && rung > 0) {
        let to = rung - 1; while (to > 0 && middle * ladder[to][2] / ladder[rung][2] > budget * 0.92) to--
        close(rung - 1); go(to)
      } else if (!rests && rung < roof && since > 3 && middle < budget * 0.78) go(rung + 1) // a card with little to do slows down, so what the next one costs is only known once it was tried
    },
  }
  return it
}
