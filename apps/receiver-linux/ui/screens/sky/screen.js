import { clouds } from './clouds.js'
import { gate } from './gate.js'
import { layLine } from './line.js'
import { sign } from './sign.js'
import { STARS, skyAt } from './sky.js'
import { modelHour } from './sun.js'
import { trail } from './trail.js'

const REPAINT = 20_000   // how often the colours follow the clock

const MARKUP = `
  <div class="sky-air"></div>
  <div class="sky-stars"></div>
  <canvas class="sky-clouds"></canvas>
  <div class="sky-line">
    <div class="sky-dawn"></div>
    <div class="sky-trail"><div><canvas></canvas><canvas></canvas></div></div>
    <div class="sky-plane"><canvas></canvas><i></i></div>
  </div>
  <div class="sky-sign" data-drift>
    <div class="sky-words"><p class="sky-name"></p><div class="sky-text"></div><div class="sky-code"></div></div>
    <div class="sky-qr"></div>
  </div>
  <div class="sky-dark"></div>
  <div class="sky-line sky-gate" hidden>
    <div class="slit above"><div class="black"><i></i></div></div>
    <div class="slit below"><div class="black"><i></i></div></div>
    <div class="half above black"><i></i></div>
    <div class="half below black"><i></i></div>
    <div class="light"></div>
  </div>`

export default {
  id: 'sky',
  name: 'Sky',
  mount(root, state) {
    root.innerHTML = MARKUP
    const $ = selector => root.querySelector(selector)
    const words = sign($('.sky-sign'))
    const flights = trail($('.sky-line'))
    const doors = gate(root)
    const grain = noise()
    const light = clouds($('.sky-clouds'))
    let size = null
    let line = null
    let clock = null
    let hour = null      // set to look at a certain time of day
    let painted = null   // what the colours were last worked out for
    let tone = null
    let dark = true      // a cast has the display

    /** Costs a slow computer a few frames, so it does nothing while everything it depends on is the same. */
    function paint() {
      const { offsetTop, offsetHeight } = $('.sky-sign')
      const band = [offsetTop, offsetTop + offsetHeight].map(edge => edge / root.clientHeight)
      const now = hour ?? modelHour(new Date())
      const wanted = [now.toFixed(3), size, ...band].join()
      if (wanted === painted) return
      painted = wanted

      const sky = skyAt(now, band)
      $('.sky-air').style.background = `${grain}, ${sky.background}`
      $('.sky-stars').style.opacity = sky.stars
      root.style.setProperty('--sky-paper', sky.paper)
      root.style.setProperty('--sky-glow', sky.glow)
      flights.tint(sky.vapour, sky.stars > .5)
      light(sky.clouds)
      tone = sky.tone
      if (tone === root.dataset.tone) return
      const change = () => { root.dataset.tone = tone }
      if (dark) change()
      else words.recolour(change)
    }

    function show(next) {
      const asked = next.hour ?? new URLSearchParams(location.search).get('hour')
      hour = asked === null ? null : Number(asked)
      words.show(next, { lively: !dark })
      if (!dark) paint()
    }

    /** The page takes the screen out of the layout during a cast, so its size may only be known on arrival. */
    function measure() {
      const now = `${root.clientWidth} ${root.clientHeight}`
      if (now === size || !root.clientWidth) return
      size = now
      line = layLine(root)
      flights.measure()
      words.fit()
      painted = null
      if (!dark) paint()
    }

    function sleep() {
      dark = true
      root.dataset.dark = ''
      clearInterval(clock)
    }

    $('.sky-stars').append(...STARS.map(starElement))
    sleep()
    measure()
    show(state)
    addEventListener('resize', measure)
    document.fonts.load('640 10px "Archivo Variable"', 'K7').then(words.fit, () => {})

    return {
      update: show,
      async depart() {
        sleep()
        await doors.depart(line)
        if (dark) flights.stop()
      },
      async arrive(next) {
        show(next)
        measure()
        words.fit()
        paint()
        dark = false
        delete root.dataset.dark
        clearInterval(clock)
        clock = setInterval(paint, REPAINT)
        flights.start()
        await doors.arrive(line)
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

function starElement([x, y, magnitude]) {
  const star = document.createElement('i')
  star.style.left = `calc(30% + ${x}vmin)`
  star.style.top = `calc(11% + ${y}vmin)`
  star.style.width = star.style.height = `${(1.7 - magnitude * .22).toFixed(2)}vmin`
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
