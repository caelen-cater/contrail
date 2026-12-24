const FLIGHT = 36_000   // the aeroplane crosses
const STEP = 1000 / 12  // in steps of a few pixels, which nobody sees from a sofa
const FADE = 170_000    // its trail spreads and goes
const REST = 34_000     // empty sky until the next one
const LANDED = .14      // how far gone the trail is that a landing leaves behind

/** The canvases, in hundredths of the display's shorter side. `middle` is where the line runs. */
const TRAIL = { height: 18, middle: 8 }
const WAKE = { height: 4, middle: 2 }

/**
 * The trail of an aeroplane too small to see. It is painted once: fresh, after
 * the wind has had it, and the first stretch behind the aeroplane. Ageing only
 * fades from fresh to old and stretches both, one small step a second. All of it
 * moves by timer, because an animation would redraw the display at full rate.
 */
export function trail(line) {
  const box = line.querySelector('.sky-trail')
  const plane = line.querySelector('.sky-plane')
  const sheet = box.firstElementChild
  const [old, fresh] = sheet.children
  const [wake, glint] = plane.children
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let timer = null
  let night = false

  function start() {
    stop()
    age(performance.now() - LANDED * FADE)
  }

  function stop() {
    clearTimeout(timer)
    uncover(1)
    plane.classList.remove('up')
  }

  function takeOff() {
    look(0)
    plane.classList.toggle('up', !reduced.matches)
    fly(performance.now())
  }

  function fly(since) {
    const done = Math.min((performance.now() - since) / FLIGHT, 1)
    uncover(done)
    if (done < 1) {
      timer = setTimeout(fly, STEP, since)
    } else {
      plane.classList.remove('up')
      age(performance.now())
    }
  }

  /** Shows the trail up to the aeroplane, which is `done` of the way along. */
  function uncover(done) {
    if (reduced.matches) {
      box.style.opacity = done
      return
    }
    // The window slides in while the sheet stays put, which uncovers it from the left.
    const hidden = (1 - done) * 100
    box.style.transform = `translateX(${-hidden}%)`
    sheet.style.transform = `translateX(${hidden}%)`
    plane.style.transform = `translateX(calc(${done} * var(--line-length)))`
    wake.style.transform = `scaleY(${gapAt(1 - done) / gapAt(0)})`
    // By day it catches the sun, most of all halfway. By night it carries a light that flashes.
    glint.style.opacity = night ? (performance.now() % 1400 < 130 ? 1 : .4) : .55 + .45 * Math.sin(Math.PI * done)
  }

  function age(since) {
    const spent = Math.min((performance.now() - since) / FADE, 1)
    look(spent)
    timer = spent < 1 ? setTimeout(age, 1000, since) : setTimeout(takeOff, REST)
  }

  function look(spent) {
    fresh.style.opacity = (1 - spent) ** 2.4
    fresh.style.transform = `scaleY(${1 + spent * 1.2})`
    old.style.opacity = Math.sin(Math.PI * spent) ** .8
    old.style.transform = `scaleY(${.5 + spent * .8})`
  }

  function measure() {
    const detail = Math.min(1, 2200 / box.clientWidth)
    paintFresh(sized(fresh, detail))
    paintOld(sized(old, detail / 2))
    paintWake(sized(wake, detail))
  }

  function sized(canvas, detail) {
    canvas.width = canvas.offsetWidth * detail
    canvas.height = canvas.offsetHeight * detail
    return canvas
  }

  /** Colours what is already painted. */
  function tint(colour, isNight) {
    night = isNight
    for (const canvas of [fresh, old, wake]) {
      const ctx = canvas.getContext('2d')
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-in'
      ctx.fillStyle = colour
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
  }

  return { measure, tint, start, stop }
}

// The aeroplane flies to the right, so the right end is the youngest. Lengths
// below are in hundredths of the display's shorter side, and `age` goes from 0
// at the aeroplane to 1 at the far end.

/** How far each of the two lines is from the middle. */
const gapAt = age => .34 + .5 * age

function paintFresh(canvas) {
  paintPair(canvas, TRAIL, along => {
    const age = 1 - along
    const sway = Math.sin(along * 31) * .16 + Math.sin(along * 74 + 2) * .07
    return { gap: gapAt(age), size: .17 + .26 * age, alpha: .5, sway: sway * age }
  })
}

/** From nothing, a little way behind the aeroplane, to where the fresh trail takes over. */
function paintWake(canvas) {
  paintPair(canvas, WAKE, along => {
    const left = Math.max(0, 1 - along / .86)
    return { gap: gapAt(0) * left ** .6, size: .19 * left ** .4, alpha: .7 * left ** .9 * Math.min(1, along * 8), sway: 0 }
  })
}

function paintPair(canvas, { height, middle }, shapeAt) {
  const ctx = canvas.getContext('2d')
  const unit = canvas.height / height
  const dot = softDot()
  const random = seeded(7)
  for (let x = -unit; x < canvas.width; x += unit * .16) {
    const { gap, size, alpha, sway } = shapeAt(Math.max(0, x / canvas.width))
    for (const side of [-1, 1]) {
      const h = size * unit * (.75 + random() * .5)
      const y = (middle + sway + side * gap) * unit + (random() - .5) * h * .5
      ctx.globalAlpha = alpha * (.5 + random() * .5)
      ctx.drawImage(dot, x - h * 2, y - h, h * 4, h * 2)
    }
  }
}

function paintOld(canvas) {
  const { width, height } = canvas
  const ctx = canvas.getContext('2d')
  const dot = softDot()
  const random = seeded(19)
  for (let x = 0; x < width; x += height * .02) {
    const age = 1 - x / width
    const wave = Math.sin(x / height * 1.9) * .04 + Math.sin(x / height * .7 + 1) * .05
    const fall = random() ** 1.6 * (.12 + .34 * age)
    const size = height * (.03 + random() * .1 * (.4 + age * .6))
    ctx.globalAlpha = (.04 + random() * .1) * (1 - fall)
    ctx.drawImage(dot, x - size * 4, height * (.42 + wave * age + fall) - size, size * 8, size * 2)
  }
}

function softDot() {
  const size = 64
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size })
  const ctx = canvas.getContext('2d')
  const light = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
  light.addColorStop(0, '#fff')
  light.addColorStop(.35, '#fff9')
  light.addColorStop(1, '#fff0')
  ctx.fillStyle = light
  ctx.fillRect(0, 0, size, size)
  return canvas
}

/** The same trail every time, so no two screenshots of one hour differ. */
function seeded(n) {
  return () => (n = n * 16807 % 2147483647) / 2147483647
}
