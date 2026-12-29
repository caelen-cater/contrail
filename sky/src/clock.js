// How long the card works on a frame. Where the browser has a clock on the card it is asked, and is right. Elsewhere two
// fences tell when the card has passed them, and what an empty frame seems to take is taken off, since news from the card
// travel for some milliseconds.
import { passed } from './gl.js'

export function makeClock(gl) {
  const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2'), quiet = []
  let open = null, wait = null, last = 0, beats = [], beat = null
  const fence = () => gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
  /** Calls `then` with the time at which the card has passed each of these, looking as often as it can without holding the page up. */
  const watch = (syncs, then) => {
    const own = wait = {}, times = [], from = performance.now()
    beat ??= new MessageChannel(); beat.port1.onmessage = () => {
      if (wait !== own) return
      while (times.length < syncs.length && passed(gl, syncs[times.length])) { times.push(performance.now()); gl.deleteSync(syncs[times.length - 1]) }
      if (times.length < syncs.length && performance.now() - from < 700) return void beat.port2.postMessage(0)
      wait = null; then(times.length < syncs.length ? null : times)
    }
    beat.port2.postMessage(0)
  }
  /** Milliseconds from frame to frame, in the middle of the last ones. */
  const rhythm = () => beats.length > 20 ? [...beats].sort((a, b) => a - b)[beats.length >> 1] : null
  return {
    /** Around a frame that is to be measured. `heard` is told its milliseconds, some frames later, and { gap, exact }, see `weigh` in judge.js. Nothing is measured while an answer is still awaited. */
    begin() {
      if (open || wait) return false
      if (timer) { open = gl.createQuery(); gl.beginQuery(timer.TIME_ELAPSED_EXT, open) } else open = [fence(), performance.now()]
      return true
    },
    end(heard) {
      const one = open; open = null
      if (timer) { gl.endQuery(timer.TIME_ELAPSED_EXT); wait = { query: one, heard, tries: 0 }; return }
      const [before, from] = one
      watch([before, fence()], times => {
        if (!times) return heard(700, { gap: 700, exact: false })
        const took = times[1] - Math.max(from, Math.min(times[0], times[1])), gap = rhythm()
        const at = performance.now(); watch([fence()], nothing => { if (nothing) { quiet.push(nothing[0] - at); if (quiet.length > 7) quiet.shift() } const least = Math.min(...quiet, 12); heard(Math.max(0.1, took - least), { gap, exact: false }) })
      })
    },
    /**
     * Called with every frame: looks whether the card's own clock has an answer, and listens to the rhythm of the page.
     * `rests`: the camera stands still and the page draws as rarely as it likes, which says nothing of what the card can do.
     */
    tick(rests = false) {
      const now = performance.now(), gap = now - last; last = now; if (rests || gap >= 60) beats = []; else if (beats.push(gap) > 40) beats.shift()
      if (!wait?.query) return
      const { query, heard } = wait
      if (gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) { const off = gl.getParameter(timer.GPU_DISJOINT_EXT), took = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6; gl.deleteQuery(query); wait = null; if (!off && took > 0) heard(took, { gap: rhythm(), exact: true }) }
      else if (++wait.tries > 90) { gl.deleteQuery(query); wait = null }
    },
    /** The card is gone, or the sky is stopped: whatever was asked will not be answered. */
    drop() { open = wait = null; if (beat) { beat.port1.close(); beat = null } },
  }
}
