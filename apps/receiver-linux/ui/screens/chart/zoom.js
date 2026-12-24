const DEPART = 520
const ARRIVE = 590        // --motion-arrive, less the two frames of waiting in reveal()
const COVERAGE = 1.04     // the mark at full size, against the display. The rest covers the drift
const STEPS = 24

// WebKit paints only the part of a layer it expects to need, so a sheet that starts at full zoom
// comes back with holes in it. From this scale all of it is wanted from the start.
const RETURN_FROM = 1.6

const finished = animations => Promise.allSettled(animations.map(animation => animation.finished))
const twoFrames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))

/**
 * Flies into the display's own mark on the map until its black is all there is, and back out.
 * The sheet, the station and the mark are separate layers that grow about the same still point.
 * The mark is as large as the display and drawn small, so that it is sharp when it counts.
 * `size` is the size of the mark on the map as a share of the display.
 */
export function createZoom({ sheet, station, mark }, { size, calm }) {
  const nodes = [sheet, station, mark]
  const power = COVERAGE / size
  const resting = [1, 1, 1 / power]
  const covering = [power, power, 1]
  const behind = [1, 1, 1]
  let covered = true       // a new screen starts black
  let flight = null       // { animations, done }

  const pose = scales => nodes.forEach((node, n) => { node.style.transform = `scale(${scales[n]})` })
  const scalesNow = () => nodes.map(node => new DOMMatrix(getComputedStyle(node).transform).a)
  const stop = () => flight?.animations.forEach(animation => animation.cancel())

  /** The black at rest. What is behind it is only drawn when it is about to be seen. */
  function black(drawn) {
    pose(behind)
    for (const node of [sheet, station]) node.style.visibility = drawn ? '' : 'hidden'
  }

  /** Steps of equal ratio, which the eye reads as steady flight. */
  function animate(from, to, duration, ease) {
    const times = Array.from({ length: STEPS + 1 }, (_, n) => ease(n / STEPS))
    return nodes.map((node, n) => node.animate(
      times.map(t => ({ transform: `scale(${from[n] * (to[n] / from[n]) ** t})` })), { duration }))
  }

  function fade(from, to) {
    return [mark.animate([from, to].map(opacity => ({ transform: 'none', opacity })), { duration: 200 })]
  }

  function fly(covers, run) {
    stop()
    covered = covers
    const own = flight = { animations: [] }
    own.done = run(own).then(() => {
      if (flight === own) flight = null
    })
    return own.done
  }

  return {
    get still() { return !flight && !covered },

    /** Puts the mark at `x`, `y` on a display of `width` by `height`, all in pixels. */
    aim({ x, y, width, height }) {
      const still = [(power * x - width / 2) / (power - 1), (power * y - height / 2) / (power - 1)]
      for (const node of nodes) {
        node.style.transformOrigin = `${still[0] - node.offsetLeft}px ${still[1] - node.offsetTop}px`
      }
      if (!flight) pose(covered ? behind : resting)
    },

    cover() {
      if (covered) return flight?.done ?? Promise.resolve()
      const from = flight ? scalesNow() : resting
      return fly(true, async own => {
        pose(covering)
        own.animations = calm.matches ? fade(0, 1)
          : animate(from, covering, DEPART, t => Math.min(1, Math.max(0, t - 0.2) / 0.78) ** 1.6)
        await finished(own.animations)
        if (flight === own) black(false)
      })
    },

    /**
     * `prepare` puts the sheet in order, out of sight unless this turns a flight round.
     * `leaving` is called when the zoom sets off, with whether it sets off from black.
     */
    reveal({ prepare, leaving }) {
      if (flight && !covered) return flight.done
      const from = flight && scalesNow()
      return fly(false, async own => {
        prepare()
        if (!from) {
          black(true)
          await twoFrames()    // long enough to paint the sheet, however slow that is
          if (flight !== own) return
        }
        pose(resting)
        own.animations = calm.matches ? fade(1, 0)
          : animate(from ?? [RETURN_FROM, power, 1], resting, ARRIVE, t => 1 - (1 - t) ** 3)
        leaving(!from)
        await finished(own.animations)
      })
    },

    stop,
  }
}
