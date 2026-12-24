import { gate } from './gate.js'
import { sign } from './sign.js'
import { STARS, skyAt } from './sky.js'
import { trail } from './trail.js'

const REPAINT = 60_000   // how often the colours follow the clock

const MARKUP = `
  <div class="sky-air"></div>
  <div class="sky-stars"></div>
  <div class="sky-line sky-trail"><div><canvas></canvas><canvas></canvas></div></div>
  <div class="sky-sign" data-drift>
    <div class="sky-words"><p class="sky-name"></p><p class="sky-lead"></p><p class="sky-more"></p><div class="sky-code"></div></div>
    <div class="sky-qr"></div>
  </div>
  <div class="sky-dark"></div>
  <div class="sky-line sky-gate" hidden>
    <div class="glow"></div>
    <div class="slit up"><div><i></i></div></div>
    <div class="slit down"><div><i></i></div></div>
    <div class="half up"><i></i></div>
    <div class="half down"><i></i></div>
  </div>`

export default {
  id: 'sky',
  name: 'Sky',
  mount(root, state) {
    root.innerHTML = MARKUP
    const $ = selector => root.querySelector(selector)
    const words = sign($('.sky-sign'))
    const flights = trail($('.sky-trail'))
    const doors = gate(root)
    const grain = noise()
    let hour = null    // set to look at a certain time of day
    let clock = null
    let dark = true

    function paint() {
      const date = new Date()
      const sky = skyAt(hour ?? date.getHours() + date.getMinutes() / 60)
      $('.sky-air').style.background = `${grain}, ${sky.background}`
      $('.sky-stars').style.opacity = sky.stars
      root.style.setProperty('--sky-paper', sky.paper)
      root.dataset.tone = sky.tone
      flights.colour = sky.vapour
    }

    function show(next) {
      hour = next.hour ?? new URLSearchParams(location.search).get('hour')
      if (hour !== null) hour = Number(hour)
      paint()
      words.show(next, { lively: !dark })
    }

    function measure() {
      layLine(root)
      flights.measure()
    }

    function sleep() {
      dark = root.dataset.dark = true
      clearInterval(clock)
    }

    $('.sky-stars').append(...STARS.map(starElement))
    measure()
    show(state)
    sleep()
    addEventListener('resize', measure)

    return {
      update: show,
      async depart() {
        sleep()
        await doors.depart()
        if (dark) flights.stop()
      },
      async arrive(next) {
        show(next)
        dark = false
        delete root.dataset.dark
        clearInterval(clock)
        clock = setInterval(paint, REPAINT)
        flights.start()
        await doors.arrive()
      },
      unmount() {
        sleep()
        doors.stop()
        flights.stop()
        removeEventListener('resize', measure)
      },
    }
  },
}

/** The one line everything flies along, from the lower left to the upper right. */
function layLine(root) {
  const { clientWidth: width, clientHeight: height } = root
  const [low, high] = height > width ? [.44, .1] : [.5, .07]
  const [x, y] = [-.06 * width, low * height]
  const [across, up] = [1.12 * width, (high - low) * height]
  root.style.setProperty('--line-x', `${x}px`)
  root.style.setProperty('--line-y', `${y}px`)
  root.style.setProperty('--line-length', `${Math.hypot(across, up)}px`)
  root.style.setProperty('--line-angle', `${Math.atan2(up, across)}rad`)
}

function starElement([x, y, magnitude]) {
  const star = document.createElement('i')
  star.style.left = `calc(50% + ${x}vmin)`
  star.style.top = `calc(26% + ${y}vmin)`
  star.style.width = star.style.height = `${(.44 - magnitude * .07).toFixed(2)}vmin`
  star.style.opacity = (1 - magnitude * .16).toFixed(2)
  return star
}

/** A tile of faint noise. Without it, a gradient this large shows its eight-bit steps. */
function noise() {
  const size = 128
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size })
  const ctx = canvas.getContext('2d')
  const pixels = ctx.createImageData(size, size)
  for (let i = 0; i < pixels.data.length; i += 4) {
    pixels.data.fill(Math.random() < .5 ? 0 : 255, i, i + 3)
    pixels.data[i + 3] = Math.random() * 7
  }
  ctx.putImageData(pixels, 0, 0)
  return `url(${canvas.toDataURL()})`
}
