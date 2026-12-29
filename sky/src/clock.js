// How long the card works on a picture, and whether the pictures come when the screen wants them.

/**
 * The screen's own account. A page draws as often as it likes, with every turn of the screen while it moves and with every
 * second or fourth while it rests, so the time from one picture to the next says nothing by itself. What counts is how much
 * longer it was than that many turns of the screen take when nothing holds them up.
 * `ask` calls back at the next turn, `turnNow` is the time of the turn that is going on. `rests`: the camera of this page never
 * moves. Otherwise only pictures of a camera on its way count, because a page that rests may take its time.
 */
export function makePace({ rests = false, ask = then => requestAnimationFrame(then), turnNow = () => document.timeline?.currentTime ?? performance.now() } = {}) {
  const middle = (list, share) => [...list].sort((a, b) => a - b)[Math.floor((list.length - 1) * share)], keep = (list, one, most) => { list.push(one); if (list.length > most) list.shift() }
  let last = null, asked = false, drew = false, soon = false, counts = false, since = 0, turns = 0, turn = null, free = [], all = [], took = []
  const picture = () => { if (turns && counts) keep(took, [since, turns], 40); drew = true; since = turns = 0 }
  const listen = () => { if (!asked) { asked = true; ask(next) } }
  const next = now => {
    asked = false; const gap = now - last; last = now; since += gap; turns++
    if (gap > 1000 || since > 700) { last = null; soon = false; return } // the page was away, or draws no more
    keep(all, gap, 60); if (!drew) keep(free, gap, 40)
    // How long a turn is, one shows best in which nothing was drawn. A page that never rests shows it in its quickest.
    if (free.length > 5) turn = middle(free, 0.25); else if (all.length > 19) turn = Math.min(turn ?? 1e3, middle(all, 0.1))
    drew = false; if (soon) picture()
    soon = false; listen()
  }
  return {
    /** Called with every picture, and whether the camera has moved since the last. */
    drawn(moves = false) {
      const now = turnNow(); counts = rests || moves
      if (last === null) { last = now; drew = true; soon = false; since = turns = 0 } else if (now > last + 0.5) soon = true; else if (!drew) picture() // soon: the page came first in this turn
      listen()
    },
    /** gap: ms from picture to picture. due: what so many turns take when nothing holds them up. Nothing until enough is known. One in ten may be late for a reason of its own. */
    get now() {
      if (took.length < 12 || turn === null) return null
      const most = middle(took.map(([ms]) => ms), 0.9), some = took.filter(([ms]) => ms <= most), sum = f => some.reduce((s, one) => s + f(one), 0) / some.length
      return { gap: sum(([ms]) => ms), due: sum(([, n]) => n * turn) }
    },
    /** Something has changed, and what was before says nothing of it. */
    forget() { took = [] },
  }
}

/**
 * Measures some of the pictures. Where the browser has a clock on the card, that is asked. Where it has none, a camera that
 * always rests has time to wait now and then until the card is done. Elsewhere there is only the screen's account: fences
 * are news from far away, and in Safari they say nothing at all.
 */
export function makeClock(gl, { stays = false, pace = makePace({ rests: stays }) } = {}) {
  const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2'), exact = !!timer || stays, every = timer || !stays ? 7 : 23, pixel = new Uint8Array(4)
  const wait = () => { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel) }
  let count = 0, asked = null
  const answer = () => {
    const { query, heard, note } = asked
    if (gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) { const off = gl.getParameter(timer.GPU_DISJOINT_EXT), took = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6; gl.deleteQuery(query); asked = null; if (!off && took > 0) heard(took, { ...pace.now, exact }, note) }
    else if (++asked.tries > 90) { gl.deleteQuery(query); asked = null }
  }
  return {
    /** Draws a picture. Sometimes `heard` is told, maybe some pictures later, how many ms it took the card, { gap, due, exact } (see `weigh` in judge.js), and what `make` gave back. */
    draw(make, heard, moves = false) {
      if (asked) answer()
      const measured = count++ % every === 0 && !asked && !document.hidden; pace.drawn(moves)
      if (!measured) return void make()
      if (timer) { const query = gl.createQuery(); gl.beginQuery(timer.TIME_ELAPSED_EXT, query); const note = make(); gl.endQuery(timer.TIME_ELAPSED_EXT); asked = { query, heard, note, tries: 0 } }
      else if (stays) { wait(); const from = performance.now(), note = make(); wait(); heard(performance.now() - from, { ...pace.now, exact }, note) }
      else { const note = make(); heard(0, { ...pace.now, exact }, note) }
    },
    /** The sky takes another step from here on. */
    forget: () => pace.forget(),
    /** The card is gone, or the sky is stopped: whatever was asked will not be answered. */
    drop() { asked = null },
  }
}
