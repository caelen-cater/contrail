import { codeElement } from '../../lib/runtime.js'
import { qrSvg } from '../../lib/qr.js'
import { drawMap } from './map.js'
import { random } from './terrain.js'

const PROBLEMS = {
  offline: ['No internet right now', 'This screen will show a code again as soon as it is back.'],
  connecting: ['Nearly ready', 'A code will be here in a moment.'],
  locked: ['Too many wrong codes', 'Scanning still works, or try typing again in 15 minutes.'],
}
const NO_WAY_IN = ['No code right now', 'This screen will show one again as soon as it can.']

const DEPART = 520
const ARRIVE = 620
const LEGS = 3
const REMIND_EVERY = 50_000

const MARK = 0.06        // size of the display's mark on the map, as a share of the display
const OVERSCAN = 1.04    // how much larger than the display the mark gets, to cover the drift
const ZOOM = OVERSCAN / MARK

const EASE_OUT = 'cubic-bezier(.16, 1, .3, 1)'

const el = (tag, className, ...children) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  node.append(...children)
  return node
}

export default {
  id: 'chart',
  name: 'Chart',
  mount,
}

function mount(root, state) {
  const map = el('div', 'paper')
  const route = el('div', 'route')
  const legs = Array.from({ length: LEGS }, () => el('i', 'leg'))
  const ping = el('i', 'ping')
  const label = el('div', 'label')
  const legend = el('div', 'legend')
  const print = el('div', 'print', route, ...legs, ping, label, legend)
  const sheet = el('div', 'sheet', map, print)
  const mark = el('div', 'mark')
  sheet.dataset.drift = mark.dataset.drift = ''
  root.append(sheet, mark)

  const calm = matchMedia('(prefers-reduced-motion: reduce)')
  const flourishes = new Set()
  let shown = {}
  let place = null
  let path = []
  let covered = false
  let flight = null      // { covering, done, animations }, while the map zooms

  const placing = new ResizeObserver(() => layOut())
  placing.observe(root)
  placing.observe(label)
  placing.observe(legend)
  const reminder = setInterval(() => {
    if (!covered && !flight && !calm.matches) trace(1500)
  }, REMIND_EVERY)

  render(state)

  /* What the sheet says */

  function render(next) {
    state = next
    const { code, problem, qr, site } = next.pairing
    const wayIn = qr || code
    const message = problem ? PROBLEMS[problem] ?? NO_WAY_IN : code ? null : wayIn ? [next.name] : NO_WAY_IN
    const now = {
      name: next.name,
      says: JSON.stringify(message ?? code),
      legend: JSON.stringify([qr, message ? null : code, site]),
      code: code?.join('') ?? '',
    }
    const before = shown
    shown = now
    if (now.legend !== before.legend) renderLegend(qr, message ? null : code, site)
    if (now.says !== before.says || now.name !== before.name) {
      const old = label.querySelector('.says')
      const says = message ? messageElement(message) : identElement(code)
      label.replaceChildren(el('div', 'name', message?.[0] === next.name ? '' : next.name), says)
      layOut()
      if (old && now.says !== before.says && !covered && !flight) replace(old, says)
    }
    layOut()
  }

  function messageElement([headline, detail]) {
    const node = el('div', 'says message', el('h1', '', headline))
    if (detail) node.append(el('p', '', detail))
    return node
  }

  function identElement(code) {
    const node = codeElement(code, 'says')
    const letters = code.join('').length
    node.style.setProperty('--ems', letters * 0.65 + 0.45)
    for (const group of node.children) {
      group.replaceChildren(...[...group.textContent].map(letter => el('span', 'letter', letter)))
    }
    return node
  }

  function renderLegend(qr, code, site) {
    const words = el('p')
    if (qr && code && site) words.append('Scan this, or go to ', el('b', '', site), ' and type the code')
    else if (qr) words.append('Scan this to share your screen')
    else if (code && site) words.append('Go to ', el('b', '', site), ' and type the code')
    else if (code) words.append('Open Contrail and type the code')
    legend.hidden = !words.hasChildNodes()
    legend.replaceChildren(words)
    if (qr) {
      const svg = qrSvg(qr)
      legend.append(svg)
      legend.style.setProperty('--modules', qr.size + 8)
    }
  }

  /* Where things are */

  function layOut() {
    const width = root.clientWidth, height = root.clientHeight
    if (!width) return
    const unit = Math.min(width, height) / 100
    const wide = width > height
    const box = node => ({
      left: node.offsetLeft / unit, top: node.offsetTop / unit,
      right: (node.offsetLeft + node.offsetWidth) / unit, bottom: (node.offsetTop + node.offsetHeight) / unit,
    })
    const W = width / unit, H = height / unit
    const legendBox = wide ? { left: W - 47, top: H - 65, right: W, bottom: H } : { left: 0, top: H - 66, right: W, bottom: H }
    const labelBox = wide ? { left: 6, top: 6, right: W - 55, bottom: 46 } : { left: 6, top: 6, right: 94, bottom: 50 }

    const key = `${state.name} ${width} ${height}`
    if (place?.key !== key) {
      const x = wide ? (W - 47) / 2 : 50
      const y = wide ? H - 29 : (labelBox.bottom + legendBox.top) / 2 + 3
      place = { key, unit, x: x * unit, y: y * unit, width, height }
      map.innerHTML = drawMap({
        name: state.name, width: W, height: H, bleed: 12 / unit,
        mark: { x, y, width: MARK * W, height: MARK * H, ring: 23 },
        clear: [labelBox, legendBox],
      })
      root.style.setProperty('--mark-x', `${place.x}px`)
      root.style.setProperty('--mark-y', `${place.y}px`)
      aim()
    }
    drawRoute(box(label), legend.hidden ? null : box(legend), wide)
  }

  /** The way in: from the legend, past two turning points that depend on the code, to the mark. */
  function drawRoute(words, start, wide) {
    const { unit } = place
    const mark = [place.x / unit, place.y / unit]
    const leader = `M${mark[0]} ${mark[1]}L${Math.min(mark[0] - 14, words.right - 8)} ${words.bottom}`
    path = []
    if (start) {
      const rnd = random(shown.code || shown.name)
      const from = wide ? [start.left, mark[1] + 8] : [72, start.top]
      const [dx, dy] = [mark[0] - from[0], mark[1] - from[1]]
      const long = Math.hypot(dx, dy)
      const side = rnd() < 0.5 ? -1 : 1
      const bend = (t, off) => [from[0] + dx * t - dy / long * off, from[1] + dy * t + dx / long * off]
      path = [from, bend(rnd(0.22, 0.34), side * rnd(4, 9)), bend(rnd(0.55, 0.66), -side * rnd(4, 9)), mark]
    }
    const turns = path.slice(1, -1).map(([x, y]) => `M${x} ${y - 1.7}l1.5 2.6h-3Z`).join('')
    route.innerHTML = `<svg viewBox="0 0 ${place.width / unit} ${place.height / unit}" aria-hidden="true">
      <path class="leader" d="${leader}"/>
      <path class="planned" d="${path.length ? `M${path.map(p => p.join(' ')).join('L')}` : ''}"/>
      <path class="turn" d="${turns}"/>
    </svg>`
    legs.forEach((leg, n) => {
      leg.hidden = !path.length
      if (leg.hidden) return
      const [a, b] = [path[n], path[n + 1]]
      const angle = Math.atan2(b[1] - a[1], b[0] - a[0])
      leg.length = Math.hypot(b[0] - a[0], b[1] - a[1])
      leg.turn = `rotate(${angle}rad)`
      Object.assign(leg.style, {
        left: `${a[0] * unit}px`, top: `${a[1] * unit}px`, width: `${leg.length * unit}px`, transform: leg.turn,
      })
    })
  }

  /* Small movements that decorate a state already on the screen. Any of them can be dropped. */

  function flourish(node, frames, options) {
    const animation = node.animate(frames, { fill: 'backwards', ...options })
    flourishes.add(animation)
    animation.onfinish = animation.oncancel = () => {
      flourishes.delete(animation)
      if (node.classList.contains('old')) node.remove()
    }
  }

  function settle() {
    for (const animation of [...flourishes]) animation.cancel()
  }

  /** Flies the route in bold, then pings the mark. */
  function trace(duration, { delay = 0, hold = 400 } = {}) {
    if (!path.length) return
    const total = legs.reduce((sum, leg) => sum + leg.length, 0)
    const whole = duration + hold + 300
    let flown = 0
    for (const leg of legs) {
      const [from, to] = [flown, (flown += leg.length)].map(length => length / total * duration / whole)
      const drawn = `${leg.turn} scaleX(1)`, undrawn = `${leg.turn} scaleX(0)`
      flourish(leg, [
        { offset: 0, transform: undrawn, opacity: 1 },
        { offset: from, transform: undrawn, opacity: 1 },
        { offset: to, transform: drawn, opacity: 1 },
        { offset: (duration + hold) / whole, transform: drawn, opacity: 1 },
        { offset: 1, transform: drawn, opacity: 0 },
      ], { duration: whole, delay })
    }
    pulse(delay + duration)
  }

  function pulse(delay) {
    flourish(ping, [{ transform: 'scale(.2)', opacity: 1 }, { transform: 'none', opacity: 0 }], { duration: 900, delay, easing: EASE_OUT })
  }

  /** New words on the label: the old ones lift off, the route is flown again, the new ones land. */
  function replace(old, says) {
    settle()
    old.classList.add('old')
    old.setAttribute('aria-hidden', 'true')
    label.append(old)
    const leave = [{ opacity: 1 }, { transform: 'translateY(-1.5vmin)', opacity: 0 }]
    flourish(old, leave, { duration: 220, easing: 'ease-in', fill: 'both' })
    const flying = path.length && !calm.matches ? 620 : 0
    if (flying) trace(flying, { delay: 160 })
    const letters = says.querySelectorAll('.letter')
    const parts = letters.length ? letters : [says]
    parts.forEach((part, n) => flourish(part, [
      { transform: calm.matches ? 'none' : 'translateY(4vmin)', opacity: 0 }, { transform: 'none', opacity: 1 },
    ], { duration: 420, delay: 200 + flying * 0.7 + n * 55, easing: EASE_OUT }))
  }

  /* The zoom */

  /** Finds the one point that stays still while the mark grows from its place on the map to the whole display. */
  function aim() {
    const { x, y, width, height } = place
    const [fx, fy] = [(ZOOM * x - width / 2) / (ZOOM - 1), (ZOOM * y - height / 2) / (ZOOM - 1)]
    const margin = (OVERSCAN - 1) / 2
    sheet.style.transformOrigin = `${fx}px ${fy}px`
    mark.style.transformOrigin = `${fx + margin * width}px ${fy + margin * height}px`
    pose(covered ? 1 : 0)
  }

  // `level` runs from 0, the whole sheet, to 1, inside the mark. Equal steps are equal zoom factors.
  const scales = level => [ZOOM ** level, ZOOM ** (level - 1)].map(scale => `scale(${scale})`)

  function pose(level) {
    [sheet.style.transform, mark.style.transform] = scales(level)
  }

  function level() {
    if (!flight) return covered ? 1 : 0
    const scale = new DOMMatrix(getComputedStyle(mark).transform).a
    return 1 + Math.log(scale) / Math.log(ZOOM)
  }

  function fly(covering, from, duration, ease) {
    flight?.stop()
    covered = covering
    root.classList.remove('covered')
    const to = covering ? 1 : 0
    pose(to)
    const steps = calm.matches ? 1 : 24
    const frames = Array.from({ length: steps + 1 }, (_, n) => scales(from + (to - from) * ease(n / steps)))
    const animations = calm.matches
      ? [mark.animate([{ transform: scales(1)[1], opacity: 1 - to }, { transform: scales(1)[1], opacity: to }], { duration: 200 })]
      : [sheet, mark].map((node, n) => node.animate(frames.map(frame => ({ transform: frame[n] })), { duration }))
    const current = flight = {
      covering,
      stop: () => animations.forEach(animation => animation.cancel()),
      done: Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
        if (flight !== current) return
        flight = null
        root.classList.toggle('covered', covering)
      }),
    }
    return current.done
  }

  return {
    update: render,

    depart() {
      if (flight?.covering) return flight.done
      const from = level()
      settle()
      if (from === 0 && !calm.matches) trace(230, { hold: DEPART })
      return fly(true, from, DEPART, t => Math.max(0, Math.min(1, (t - 0.2) / 0.78)) ** 1.6)
    },

    arrive(next) {
      if (flight && !flight.covering) return flight.done
      const from = flight ? level() : 1
      settle()
      covered = true
      render(next)
      if (!calm.matches) pulse(ARRIVE * 0.55)
      return fly(false, from, ARRIVE, t => 1 - (1 - t) ** 3)
    },

    unmount() {
      placing.disconnect()
      clearInterval(reminder)
      settle()
      flight?.stop()
    },
  }
}
