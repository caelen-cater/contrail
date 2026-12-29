// Which step of quality this computer can keep up with, for quality 'auto'.

/** How a page's own frames say whether this step is too dear: down at once, up slowly, and for a long time not again to one that was too much. */
const ORDER = ['least', 'low', 'good', 'best'], MEMORY = 'contrail.sky.step'
/** Where to begin on a card that nothing is known about: graphics that are built into a processor, and phones, begin lower. */
const guess = card => /intel|mali|adreno|powervr|videocore|vivante|radeon(\(tm\))? (r[2-7]\b|vega|graphics)|geforce (gt|mx|[6-9]\d\d\b)/i.test(card) || globalThis.matchMedia?.('(pointer: coarse)').matches ? 'low' : 'good'
export function makeJudge(card, budget, now = () => performance.now()) {
  const recall = () => { try { const m = JSON.parse(localStorage.getItem(MEMORY)); return m?.card === card ? m : null } catch { return null } }
  let step = ORDER.indexOf(recall()?.step ?? guess(card)), roof = ORDER.length - 1, took = [], since = 0, deaf = 0, rested = false, shut = 0, again = 1_800_000
  if (step < 0) step = 2
  const keep = () => { try { localStorage.setItem(MEMORY, JSON.stringify({ card, step: ORDER[step] })) } catch { /* a page without a memory */ } }
  return {
    get step() { return ORDER[step] }, cost: 0,
    /** The browser has taken the card away. That may have had to do with this. */
    hurt() { if (step > 0) step--; roof = step; shut = now(); took = []; since = 0; deaf = 3; this.cost = 0; keep() },
    /**
     * Told what a frame has cost, in ms. Gives the step to go on with. A camera that rests makes frames cheap, and says
     * nothing of what they cost when it moves on (`rests`): such frames lead to no better step.
     */
    hear(cost, rests) {
      if (deaf-- > 0) return ORDER[step] // the first frames after a change have more to do
      if (rests !== rested) { rested = rests; took = [] }
      took.push(cost); if (took.length < 14) return ORDER[step]
      const middle = [...took].sort((a, b) => a - b)[7]; took = []; since++; this.cost = middle
      const was = step
      // A page may stay open for weeks, and what was too much while something else kept the card busy need not be later. So
      // the better steps are open again after an hour, then after two, and so on up to a day
      if (roof < ORDER.length - 1 && now() - shut > again) roof = ORDER.length - 1
      if (middle > budget && step > 0) { step -= middle > budget * 2.2 && step > 1 ? 2 : 1; if (!shut || now() - shut > 600_000) again = Math.min(86_400_000, again * 2); roof = step; shut = now() }
      else if (!rests && middle < budget * 0.42 && step < roof && since > 6) step++
      if (step !== was) { since = 0; deaf = 3; this.cost = 0; keep() }
      return ORDER[step]
    },
  }
}
