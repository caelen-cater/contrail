// Which step of quality this computer can keep up with, for quality 'auto'.

/**
 * The ladder: a step (QUALITY in sky.js), how large its picture is against what the step would give it, and what a frame
 * costs against the lowest rung, as measured on a Mac. The size of the picture goes first, because nobody sees a tenth of
 * it, and the rays and the land follow.
 */
export const LADDER = [['least', 0.62, 1], ['least', 0.8, 1.35], ['least', 1, 1.8], ['low', 0.82, 2.6], ['low', 1, 3.5], ['good', 0.84, 5], ['good', 1, 6.6], ['best', 0.84, 8.2], ['best', 1, 10.4]]
/** How much larger the picture of a camera that rests is: a new one is put together over some frames, and nobody waits for it. */
export const CALM = [['', 1, 1], ['', 1.2, 1.35], ['', 1.44, 1.85], ['', 1.72, 2.5]]
const START = { least: 2, low: 4, good: 6, best: 8 }, FIRST = 20_000, DAY = 86_400_000
/** Where to begin on a card that nothing is known about: graphics that are built into a processor, and phones, begin lower. */
const guess = card => /intel|mali|adreno|powervr|videocore|vivante|radeon(\(tm\))? (r[2-7]\b|vega|graphics)|geforce (gt|mx|[6-9]\d\d\b)/i.test(card) || globalThis.matchMedia?.('(pointer: coarse)').matches ? 'low' : 'good'

const inTime = (gap, want) => gap !== null && gap < want * 1.04

/**
 * What to make of a measurement. While the pictures come as often as the page and the screen want them (`gap`, ms from one
 * to the next, against `due`, what so many turns of the screen take), a little too much on the card's own clock is no
 * reason to give anything up: a card with little to do slows down and takes its time. Where nothing but the screen speaks
 * (not `exact`), it has the word: pictures that come in time are cheap enough, and late ones cost as long as they took.
 */
export function weigh(cost, { gap = null, due = 0, exact = true, every, budget }) {
  const want = Math.max(due, every), smooth = inTime(gap, want)
  if (exact) return smooth && cost < budget + 0.45 * (want - budget) ? Math.min(cost, budget) : cost
  return gap === null ? null : smooth ? budget * 0.7 : Math.max(gap, budget * 1.01)
}

/** Down at once and as far as it takes, up a rung at a time, and not again to one that was too much, for a time that doubles with every try. */
export function makeJudge(card, budget, { now = () => performance.now(), ladder = LADDER, start = () => START[guess(card)], memory = 'contrail.sky.rung', every = 16.7 } = {}) {
  const top = ladder.length - 1, recall = () => { try { const m = JSON.parse(localStorage.getItem(memory)); return m?.card === card && ladder[m.rung] ? m.rung : null } catch { return null } }
  // A page may have been left while something else kept the card busy, so the memory of a poor day does not go all the way down.
  let rung = Math.max(recall() ?? start(), Math.min(start(), START.low) - 2), kept = rung, went = now(), roof = top, took = [], since = 0, deaf = 0, rested = false, shut = 0, again = 0, failed = top + 1, late = 0, excused = 0
  const go = to => { rung = to; since = 0; took = []; deaf = 2; it.cost = 0; went = now() }
  const keep = () => { kept = rung; try { localStorage.setItem(memory, JSON.stringify({ card, rung })) } catch { /* a page without a memory */ } }
  const close = (under, least = FIRST) => { again = Math.min(DAY, Math.max(least, rung >= failed ? again * 2 : 0)); failed = rung; roof = Math.max(0, under); shut = now() }
  const it = {
    get step() { return ladder[rung][0] }, get size() { return ladder[rung][1] }, get rung() { return rung }, cost: 0,
    /** The browser has taken the card away. That may have had to do with this. */
    hurt() { close(rung - 1, 1_800_000); go(Math.max(0, rung - 2)); keep() },
    /**
     * Told what a frame has cost, in ms, and how the pictures come (see `weigh`). A camera that rests makes frames cheap, and
     * says nothing of what they cost when it moves on (`rests`): such frames lead to no better rung.
     */
    hear(cost, rests = false, { gap = null, due = 0, exact = true } = {}) {
      if (deaf-- > 0) return // the first frames after a change have more to do
      if (gap !== null && gap < excused * 0.75) excused = 0
      due = Math.max(due, excused); cost = weigh(cost, { gap, due, exact, every, budget }); if (cost === null) return
      if (rests !== rested) { rested = rests; took = [] }
      took.push(cost); const sorted = [...took].sort((a, b) => a - b), middle = sorted[took.length >> 1], hopeless = took.length > 4 && sorted[1] > budget * 2
      if (took.length < (exact ? 9 : 4) && !hopeless) return // without a clock each of them is a mean already
      took = []; since++; it.cost = middle
      if (rung !== kept && now() - went > FIRST) keep()
      if (roof < top && now() - shut > again) roof = top
      if (rung >= failed && now() - went > 60_000) failed = top + 1 // it bears that one after all
      if (middle > budget) {
        // Where a fall has made nothing quicker, it is not the card: the browser draws no more often, to spare a battery, or the page has other things to do.
        if (!exact && late && gap > late * 0.9) { excused = gap; late = 0; roof = top; failed = top + 1; if (rung < START.good) go(Math.min(top, START.good, rung + 3)); return }
        late = exact ? 0 : gap; if (!rung) return
        let to = rung - 1; while (to > 0 && middle * ladder[to][2] / ladder[rung][2] > budget * 0.92) to--
        // Late pictures say what the other rungs would take at the least: some screens only show one at a whole turn. Otherwise the next rung down is tried again some time.
        const want = Math.max(due, every), least = gap === null || inTime(gap, want) ? 0 : Math.max(middle - want, want)
        let under = rung - 1; while (under > to && least * ladder[under][2] / ladder[rung][2] > want * 0.95) under--
        close(under); go(to)
      } else if (!rests && rung < roof && since > 2 && middle < budget * 0.95 && (inTime(gap, Math.max(due, every)) || middle * ladder[rung + 1][2] / ladder[rung][2] < budget * 0.92)) { late = 0; go(rung + 1) } // what the next one costs is only known once it was tried
    },
  }
  return it
}
