// The judge, the clock and the screen together, as they work in sky.js: a page that scrolls and is read, and a display, on
// screens and cards of several kinds. Time is made up, so an hour takes no time.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { makeClock, makePace } from '../src/clock.js'
import { LADDER, makeJudge } from '../src/judge.js'

globalThis.document ??= { hidden: false }
const GOOD = 6, TOP = LADDER.length - 1

/**
 * A screen with `hz` turns a second and a card that takes `one` ms for a frame of the lowest rung. A browser calls a page
 * no more while two of its frames wait for the card. `timer`: the browser has a clock on the card, which says `slack` times
 * as much while the card has little to do. `page` says at every turn whether it draws, and whether the camera moves.
 */
function setting({ hz = 60, one = 1, card = 'Apple GPU', budget = 13, every = 16.7, timer = false, stays = false, cap = 0, page, load = () => 0, stall = () => 0 }) {
  let now = 0, asked = [], busy = [], measured = null, still = 0
  const real = performance.now, turn = 1000 / hz
  const pace = makePace({ rests: stays, ask: then => asked.push(then), turnNow: () => at }), judge = makeJudge(card, budget, { now: () => now, every })
  let at = 0
  const gl = {
    getExtension: () => timer ? { TIME_ELAPSED_EXT: 1, GPU_DISJOINT_EXT: 2 } : null, createQuery: () => ({}), beginQuery() {}, endQuery() {}, deleteQuery() {}, bindFramebuffer() {}, getParameter: () => false,
    getQueryParameter: (_, what) => what === gl.QUERY_RESULT_AVAILABLE ? true : measured * 1e6, QUERY_RESULT_AVAILABLE: 3, QUERY_RESULT: 4, readPixels() { now = Math.max(now, busy.at(-1) ?? 0) },
  }
  const clock = makeClock(gl, { stays, pace }), cost = () => one * LADDER[judge.rung][2] + load(now / 1000), way = []
  let least = judge.rung
  const draw = moving => {
    still = moving ? 0 : still + 1
    clock.draw(() => { const it = cost(); measured = timer ? it * (moving && it > 6 ? 1 : 1.6) : it; busy.push(Math.max(now, busy.at(-1) ?? 0) + it); return still > 24 }, (ms, how, resting) => {
      if (resting && !stays) return
      const { rung } = judge; judge.hear(ms, false, how); if (rung !== judge.rung) { clock.forget(); still = 0; way.push([+(now / 1000).toFixed(1), judge.rung]) }
    }, moving)
  }
  return {
    judge, way, get least() { return least },
    run(seconds) {
      const end = now + seconds * 1000; performance.now = () => now; let late = 0, frames = 0
      try {
        while (now < end) {
          let next = Math.floor(at / turn + 1.001) * turn; while (next < now || (cap && next - at < cap - 1)) next += turn
          if (busy.length > 1) while (next < busy.at(-2)) next += turn
          const gap = next - at; at = now = next; now += stall(at / 1000)
          const mine = asked; asked = []; const [draws, moving] = page(at / 1000, at)
          const first = Math.floor(at / 100) % 2; if (first && draws) draw(moving); for (const one of mine) one(at); if (!first && draws) draw(moving)
          if (busy.length > 4) busy.shift(); if (draws && moving) { frames++; if (gap > Math.max(turn, 16.7) * 1.5) late++ }
          least = Math.min(least, judge.rung)
        }
      } finally { performance.now = real }
      return { rung: judge.rung, late: late / Math.max(1, frames) }
    },
  }
}
/** The landing page: with every turn while it scrolls for `scroll` s, 24 pictures a second while it is read for `read` s. */
const landing = (scroll, read) => { let last = 0; return (t, at) => { const moving = t % (scroll + read) < scroll; if (!moving && at - last < 1000 / 24) return [false, false]; last = at; return [true, moving] } }
/** The same page when it draws no more than every 30 ms while it scrolls, to give each picture more time. */
const calmly = (scroll, read) => { let last = 0; return (t, at) => { const moving = t % (scroll + read) < scroll; if (at - last < (moving ? 30 : 1000 / 24)) return [false, false]; last = at; return [true, moving] } }
/** The display: thirty a second at the most, and nothing in it moves but the sky. */
const display = () => { let due = 0; return (t, at) => { if (at < due - 4) return [false, false]; due = Math.max(due + 1000 / 30, at + 500 / 30); return [true, false] } }

for (const hz of [50, 60, 75, 120, 144]) for (const timer of [true, false]) {
  const name = `${hz} Hz, ${timer ? 'with' : 'without'} a clock on the card`
  test(`a page that is scrolled a little and read gives nothing up on a fast card: ${name}`, () => {
    for (const [scroll, read] of [[0.6, 4], [1, 3], [0.4, 2.5], [1.5, 6]]) {
      const it = setting({ hz, timer, one: 1, page: landing(scroll, read) }); it.run(180)
      assert.ok(it.least >= GOOD && it.judge.rung >= GOOD, `after ${scroll} and ${read} s: ${JSON.stringify(it.way)}`); assert.ok(it.judge.cost < 13 * 1.6)
    }
  })
  test(`a display climbs to what its card bears and stays there: ${name}`, () => {
    const fast = setting({ hz, timer, one: 0.8, card: 'Intel UHD', budget: 16, every: 33.4, stays: true, page: display() }); fast.run(300)
    assert.ok(fast.least >= 4 && fast.judge.rung >= GOOD, JSON.stringify(fast.way))
    const slow = setting({ hz, timer, one: 5, card: 'Intel UHD', budget: 16, every: 33.4, stays: true, page: display() }); slow.run(300)
    assert.ok(slow.judge.rung >= 1 && slow.judge.rung <= 4, JSON.stringify(slow.way)); assert.ok(slow.judge.cost < 30)
  })
  test(`a card that is too slow comes down within seconds of scrolling, and tries for more become rare: ${name}`, () => {
    const it = setting({ hz, timer, one: 5, page: landing(3, 1) }); it.run(12); assert.ok(it.least <= 2, JSON.stringify(it.way)); it.run(48)
    const { late } = it.run(300); assert.ok(late < 0.05, `${late} are late: ${JSON.stringify(it.way)}`)
  })
}
test('a page that scrolls with thirty pictures a second on purpose is judged by those', () => {
  for (const timer of [true, false]) for (const hz of [60, 120]) {
    const how = { timer, hz, budget: 20, every: 33.4 }, fast = setting({ ...how, one: 1.5, page: calmly(2, 2) }), slow = setting({ ...how, one: 11, page: calmly(3, 1) })
    fast.run(120); assert.ok(fast.least >= GOOD, JSON.stringify(fast.way)); slow.run(60); const { late } = slow.run(200); assert.ok(slow.least <= 3 && late < 0.06, `${late} ${JSON.stringify(slow.way)}`)
  }
})
test('a page that is always moving stays smooth: few frames are late, and tries for more become rare', () => {
  for (const timer of [true, false]) {
    const it = setting({ timer, one: 2.6, page: () => [true, true] }); it.run(120); const { late, rung } = it.run(600)
    assert.ok(rung >= 4 && rung <= 6, `rung ${rung}`); assert.ok(late < 0.035, `${timer ? 'with' : 'without'} a clock ${late} are late`)
  }
})
test('a browser that draws thirty times a second to spare the battery is not taken for a slow card', () => {
  const moving = setting({ cap: 33.3, one: 1.2, page: () => [true, true] }); moving.run(60); assert.ok(moving.judge.rung >= GOOD, JSON.stringify(moving.way))
  const read = setting({ cap: 33.3, one: 1.2, page: landing(1, 3) }); read.run(120); assert.ok(read.least >= GOOD, JSON.stringify(read.way))
})
test('hiccups of the page itself are not the card\'s fault', () => {
  const it = setting({ timer: true, one: 1.2, page: landing(2, 2), stall: t => Math.floor(t * 60) % 45 === 0 ? 60 : 0 }); it.run(120); assert.ok(it.least >= GOOD, JSON.stringify(it.way))
})
test('what was given up while the computer was busy is back within a minute or two', () => {
  for (const timer of [true, false]) {
    let load = 0; const it = setting({ timer, one: 1.2, page: landing(2, 2), load: () => load }); it.run(30); const was = it.judge.rung
    load = 60; it.run(12); if (timer) assert.ok(it.judge.rung <= 1, JSON.stringify(it.way)); load = 0; it.run(120); assert.ok(it.judge.rung >= was - 1, `${timer} ${was} ${JSON.stringify(it.way)}`)
  }
})
