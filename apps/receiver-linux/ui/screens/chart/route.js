import { el } from './dom.js'
import { random } from './terrain.js'

const LEGS = 3
const EASE_OUT = 'cubic-bezier(.16, 1, .3, 1)'

const at = points => points.map(point => point.map(n => n.toFixed(2)).join(' ')).join('L')

/**
 * The way in: a line from the legend to the station by way of two turning points, and the leader
 * that ties the label to the station. Lengths are hundredths of the shorter side of the display.
 * What stays on the sheet goes into `printed`, what moves over it into `flown`.
 */
export function createRoute({ printed, flown }, flourish) {
  const leader = el('div', 'leader')
  const planned = el('div', 'planned')
  const ping = el('i', 'ping')
  const legs = Array.from({ length: LEGS }, () => ({ node: el('i', 'leg'), length: 0, turn: '' }))
  printed.append(leader, planned)
  flown.append(...legs.map(leg => leg.node), ping)

  function show(node, box, content) {
    const [left, top, width, height] = box
    node.innerHTML = `<svg viewBox="${box.join(' ')}" aria-hidden="true">${content}</svg>`
    for (const [side, length] of Object.entries({ left, top, width, height })) node.style[side] = `${length}vmin`
  }

  function around(points) {
    const [xs, ys] = [0, 1].map(axis => points.map(point => point[axis]))
    const [left, top] = [Math.min(...xs) - 2, Math.min(...ys) - 2]
    return [left, top, Math.max(...xs) + 2 - left, Math.max(...ys) + 2 - top]
  }

  return {
    leader,
    planned,

    /** `from` is null when there is no way in. The turning points follow from `seed`, and stay above `floor`. */
    draw({ from, station, label, floor, seed }) {
      const foot = [Math.max(label.left + 5, Math.min(station[0] - 14, label.right - 8)), label.bottom]
      const reach = 1 - 9 / Math.hypot(station[0] - foot[0], station[1] - foot[1])
      const end = foot.map((start, axis) => start + (station[axis] - start) * reach)
      show(leader, around([foot, end]), `<path d="M${at([foot, end])}"/>`)

      planned.hidden = !from
      for (const leg of legs) leg.node.hidden = !from
      if (!from) return

      const rnd = random(seed)
      const [dx, dy] = [station[0] - from[0], station[1] - from[1]]
      const length = Math.hypot(dx, dy)
      const side = rnd() < 0.5 ? -1 : 1
      const turning = (t, off) => [from[0] + dx * t - dy * off, Math.min(floor, from[1] + dy * t + dx * off)]
      const turns = [
        turning(rnd(0.18, 0.4), side * rnd(0.06, 0.2)),
        turning(rnd(0.52, 1 - 14 / length), -side * rnd(0.04, 0.2)),
      ]
      const points = [from, ...turns, station]
      show(planned, around(points), `<path d="M${at(points)}"/>
        ${turns.map(([x, y]) => `<path class="turn" d="M${at([[x, y - 1.7]])}l1.5 2.6h-3Z"/>`).join('')}
        <circle cx="${from[0]}" cy="${from[1]}" r="1"/>`)

      legs.forEach((leg, n) => {
        const [[ax, ay], [bx, by]] = points.slice(n)
        leg.length = Math.hypot(bx - ax, by - ay)
        leg.turn = `rotate(${Math.atan2(by - ay, bx - ax)}rad)`
        leg.node.style.cssText = `left:${ax}vmin;top:${ay}vmin;width:${leg.length}vmin;transform:${leg.turn}`
      })
    },

    /** Flies the route in bold, keeps it for `hold`, then lets it go. */
    fly({ duration, delay = 0, hold = 400 }) {
      if (planned.hidden) return
      const total = legs.reduce((sum, leg) => sum + leg.length, 0)
      const whole = duration + hold + 300
      let covered = 0
      for (const { node, length, turn } of legs) {
        const start = covered / total * duration / whole
        covered += length
        const end = covered / total * duration / whole
        const drawn = `${turn} scaleX(1)`, undrawn = `${turn} scaleX(0)`
        flourish(node, [
          { offset: 0, transform: undrawn, opacity: 1 },
          { offset: start, transform: undrawn, opacity: 1 },
          { offset: end, transform: drawn, opacity: 1 },
          { offset: (duration + hold) / whole, transform: drawn, opacity: 1 },
          { offset: 1, transform: drawn, opacity: 0 },
        ], { duration: whole, delay })
      }
    },

    ping(delay) {
      flourish(ping, [{ transform: 'scale(.3)', opacity: 1 }, { transform: 'none', opacity: 0 }],
        { duration: 900, delay, easing: EASE_OUT })
    },
  }
}
