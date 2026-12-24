import { qrSvg } from '../../lib/qr.js'
import { el, shrinkToFit } from './dom.js'
import { drawMap, polygon } from './map.js'
import { createRoute } from './route.js'
import { fitAddress, labelWords, legendWords } from './words.js'
import { createZoom } from './zoom.js'

const MARK = 0.06               // the display's mark on the map, as a share of the display
const BLEED = 12                // pixels of paper past the edges, more than the runtime's drift
const FLY_AGAIN_EVERY = 50_000  // a small sign of life on a screen that is on all day
const DAY = { from: 7, to: 19 } // hours of light paper. The night edition is kinder to eyes and to OLED

export default { id: 'chart', name: 'Chart', mount }

function mount(root, first) {
  const label = el('div', 'label')
  const legend = el('div', 'legend')
  const print = el('div', 'print')
  let map = el('canvas', 'map')
  const sheet = el('div', 'sheet', map, print)
  const station = el('div', 'station')
  const mark = el('div', 'mark')
  for (const node of [sheet, station, mark]) node.dataset.drift = ''
  root.append(sheet, station, mark)

  const calm = matchMedia('(prefers-reduced-motion: reduce)')
  const zoom = createZoom({ sheet, station, mark }, { size: MARK, calm })
  const route = createRoute({ printed: print, flown: sheet }, flourish)
  print.append(label, legend)

  const flourishes = new Set()
  let shown = {}               // what the sheet says now, as strings to compare
  let drawn = null             // what the map was last drawn for
  let fitted = null            // what the code and the address were last fitted for
  let hour = null              // a time of day to show in place of the clock's

  const resized = new ResizeObserver(layOut)
  for (const node of [root, label, legend]) resized.observe(node)
  const again = setInterval(() => {
    if (!zoom.still) return
    turnEdition()
    if (calm.matches) return
    route.fly({ duration: 1500 })
    route.ping(1500)
  }, FLY_AGAIN_EVERY)

  render(first)
  // What was measured before the fonts came was measured in other letters.
  Promise.all(['520 10px "Mona Sans"', '640 10px "Mona Sans Mono"'].map(font => document.fonts.load(font))).then(() => {
    fitted = null
    layOut()
  }, () => {})

  /* What the sheet says */

  function render(state) {
    const { name, pairing } = state
    const { problem, qr, code, site } = pairing
    const named = state.show?.name !== false
    const before = shown
    shown = {
      name,
      code: code?.join('') ?? '',
      label: JSON.stringify([name, named, code, problem, Boolean(qr)]),
      legend: JSON.stringify([qr, Boolean(code), site, problem, named]),
    }
    hour = state.hour ?? null
    turnEdition()
    if (shown.label === before.label && shown.legend === before.legend) return

    const old = [route.leader, route.planned, label, legend].filter(node => !node.hidden).map(node => [node, node.cloneNode(true)])
    const wasEmpty = legend.hidden
    label.replaceChildren(...labelWords(state))
    renderLegend(pairing, named)
    layOut()
    if (zoom.still) changeOver(old, { landing: shown.label !== before.label, fresh: wasEmpty })
  }

  function renderLegend(pairing, named) {
    const words = legendWords(pairing, named)
    legend.hidden = !words.length
    legend.replaceChildren(el('p', '', ...words))
    legend.classList.toggle('with-qr', Boolean(pairing.qr))
    if (!pairing.qr) return
    legend.append(qrSvg(pairing.qr))
    legend.style.setProperty('--modules', pairing.qr.size)
  }

  /** Light paper by day and dark by night. One dissolves into the other. */
  function turnEdition() {
    const time = hour ?? new Date().getHours()
    const edition = time >= DAY.from && time < DAY.to ? 'day' : 'night'
    const last = root.dataset.edition
    if (edition === last) return
    root.dataset.edition = edition
    if (last && zoom.still) {
      const old = [sheet, station].map(node => [node, node.cloneNode(true)])
      // A copied canvas is blank, so the copy gets the drawn one and the sheet goes on with the blank.
      const blank = old[0][1].querySelector('.map')
      blank.replaceWith(map)
      sheet.prepend(map = blank)
      for (const [node, copy] of old) {
        copy.dataset.edition = last
        node.after(copy)
        fadeOut(copy, 1600)
      }
    }
    layOut()
  }

  /** The stylesheet sizes the code by counting its letters, and letters differ: an M is wider than a 7. */
  function fitType() {
    const code = label.querySelector('.code')
    if (code) shrinkToFit(code, parseFloat(getComputedStyle(label).maxWidth))
    const site = legend.querySelector('.site')
    if (site) fitAddress(site)
  }

  /* Where things are, in hundredths of the shorter side */

  function layOut() {
    const { clientWidth, clientHeight } = root
    if (!clientWidth) return
    const words = [shown.label, shown.legend, clientWidth, clientHeight].join()
    if (fitted !== words) {
      fitted = words
      fitType()
    }
    const unit = Math.min(clientWidth, clientHeight) / 100
    const [width, height] = [clientWidth / unit, clientHeight / unit]
    const wide = width > height
    const legendWidth = wide ? 61 : 0.36 * height
    const legendRoom = { left: width - legendWidth, top: height - 1.52 * legendWidth, right: width, bottom: height }
    const labelRoom = wide
      ? { left: 6, top: 6, right: legendRoom.left - 2, bottom: 47 }
      : { left: 6, top: 6, right: 94, bottom: 60 }
    // Whole pixels, because the zoom makes seventeen out of any that is rounded off.
    const whole = n => Math.round(n * unit) / unit
    const x = whole(legendRoom.left / 2 + (wide ? 0 : 1.5))
    const y = whole(wide ? height - 27 : Math.max(legendRoom.top, labelRoom.bottom + 17) + 1)
    const ring = wide ? 21 : 14

    const wanted = [shown.name, clientWidth, clientHeight, root.dataset.edition].join()
    if (drawn !== wanted) {
      drawn = wanted
      const colours = getComputedStyle(root)
      drawMap(map, {
        name: shown.name, unit, width, height, bleed: BLEED / unit,
        mark: { x, y, ring }, clear: [labelRoom, legendRoom],
        ink: colour => colours.getPropertyValue(`--${colour}`),
      })
      station.innerHTML = drawStation(MARK * width, MARK * height)
      const aim = { x: x * unit, y: y * unit, width: clientWidth, height: clientHeight }
      root.style.setProperty('--mark-x', `${aim.x}px`)
      root.style.setProperty('--mark-y', `${aim.y}px`)
      zoom.aim(aim)
    }

    const [legendLeft, legendTop] = [legend.offsetLeft / unit, legend.offsetTop / unit]
    route.draw({
      from: legend.hidden ? null : wide ? [legendLeft, Math.max(y + 8, legendTop + 4)] : [84, legendTop],
      station: [x, y],
      label: {
        left: label.offsetLeft / unit,
        right: (label.offsetLeft + label.offsetWidth) / unit,
        bottom: (label.offsetTop + label.offsetHeight) / unit,
      },
      floor: wide ? height : legendTop - 4,
      seed: shown.code || shown.name,
    })
  }

  /* Small movements over a sheet that is already right. Any of them can be dropped. */

  function flourish(node, frames, options) {
    const animation = node.animate(frames, options)
    flourishes.add(animation)
    animation.onfinish = animation.oncancel = () => {
      flourishes.delete(animation)
      if (node.matches('.old')) node.remove()
    }
  }

  function settle() {
    for (const animation of [...flourishes]) animation.cancel()
  }

  function fadeOut(node, duration) {
    node.classList.add('old')
    node.setAttribute('aria-hidden', 'true')
    flourish(node, [{ opacity: 1 }, { opacity: 0 }], { duration, fill: 'forwards' })
  }

  function fadeIn(node, delay) {
    flourish(node, [{ opacity: 0 }, { opacity: 1 }], { duration: 240, delay, fill: 'backwards' })
  }

  /** The old words and the old route fade, the new route is flown, and the new words land beside it. */
  function changeOver(old, { landing, fresh }) {
    settle()
    for (const [node, copy] of old) {
      node.after(copy)
      fadeOut(copy, 240)
    }
    if (fresh) fadeIn(legend, 200)
    if (!legend.hidden && !calm.matches) {
      route.fly({ duration: 620, delay: 160 })
      route.ping(780)
      fadeIn(route.planned, 780)
    }
    if (!landing) return
    fadeIn(route.leader, 0)
    fadeIn(label.querySelector('hr'), 0)
    const letters = label.querySelectorAll('.letter')
    const parts = letters.length ? letters : label.querySelectorAll('h1, p')
    parts.forEach((part, n) => flourish(part, [
      { transform: calm.matches ? 'none' : 'translateY(5vmin)', opacity: 0 },
      { transform: 'none', opacity: 1 },
    ], { duration: 420, delay: 260 + n * 80, easing: 'cubic-bezier(.16, 1, .3, 1)', fill: 'backwards' }))
  }

  return {
    update: render,

    depart() {
      if (zoom.still && !calm.matches) route.fly({ duration: 230, hold: 600 })
      return zoom.cover()
    },

    arrive(state) {
      settle()
      return zoom.reveal({
        prepare: () => render(state),
        leaving: fromBlack => {
          if (calm.matches) return
          // The mark comes back from the size of the display. The words wait until it is past them.
          if (fromBlack) fadeIn(print, 220)
          route.ping(300)
        },
      })
    },

    unmount() {
      resized.disconnect()
      clearInterval(again)
      settle()
      zoom.stop()
    },
  }
}

/** The mark's own drawing: a display on its foot, in the six-sided sign of a place you fly to. */
function drawStation(width, height) {
  const [x, y] = [width / 2 + 0.6, height / 2 + 0.6]
  return `<svg viewBox="-10 -10 20 20" aria-hidden="true">
    <path class="sign" d="${polygon([0, 0], 6, 9.4)}"/>
    <path class="frame" d="M${-x} ${-y}H${x}V${y}H${-x}ZM0 ${y}v1M-2.4 ${y + 1}h4.8"/></svg>`
}
