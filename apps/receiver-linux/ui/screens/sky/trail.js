const FLIGHT = 20_000   // the aeroplane crosses
const FADE = 170_000    // its trail spreads and goes
const REST = 60_000     // empty sky until the next one

/**
 * The trail of an aeroplane too small to see. It is painted once per flight,
 * into two canvases: fresh, and after the wind has had it. Ageing only fades
 * from one to the other and stretches them, one small step a second, because
 * an animation would keep the display redrawing at full rate for minutes.
 */
export function trail(box) {
  const sheet = box.firstElementChild
  const [old, fresh] = sheet.children
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let timer = null
  let crossing = []

  function start() {
    stop()
    paint()
    age()
  }

  function stop() {
    clearInterval(timer)
    clearTimeout(timer)
    for (const animation of crossing) animation.cancel()
  }

  function fly() {
    paint()
    look(0)
    if (!reduced.matches) {
      // The window slides in while the sheet stays put, which uncovers it from the left.
      crossing = [
        box.animate({ translate: ['-100%', '0'] }, FLIGHT),
        sheet.animate({ translate: ['100%', '0'] }, FLIGHT),
      ]
    }
    timer = setTimeout(age, FLIGHT)
  }

  function age() {
    const born = performance.now()
    look(0)
    timer = setInterval(() => {
      const spent = (performance.now() - born) / FADE
      look(Math.min(spent, 1))
      if (spent < 1) return
      clearInterval(timer)
      timer = setTimeout(fly, REST)
    }, 1000)
  }

  function look(spent) {
    fresh.style.opacity = (1 - spent) ** 2.4
    fresh.style.transform = `scaleY(${1 + spent * 1.2})`
    old.style.opacity = Math.sin(Math.PI * Math.min(1, .12 + spent * .88)) ** 1.2
    old.style.transform = `scaleY(${.45 + spent * .9})`
  }

  function measure() {
    const { clientWidth: width, clientHeight: height } = box
    const scale = Math.min(1, 2200 / width)
    for (const [canvas, detail] of [[fresh, scale], [old, scale / 2]]) {
      canvas.width = width * detail
      canvas.height = height * detail
    }
    paint()
  }

  function paint() {
    const dot = softDot(api.colour)
    paintFresh(fresh, dot)
    paintOld(old, dot)
  }

  const api = { colour: '#ffffff', measure, start, stop }
  return api
}

// The aeroplane flies to the right, so the right end is the youngest.

function paintFresh(canvas, dot) {
  const { ctx, width, height } = clear(canvas)
  const random = seeded(7)
  const middle = height / 2
  for (const side of [-1, 1]) {
    let puff = 0
    for (let x = 0; x < width; x += height * .012) {
      const age = 1 - x / width
      const gap = height * (.045 + .06 * age)
      const size = height * (.022 + .085 * age ** 1.4)
      puff += (random() - .5 - puff) * .18
      const y = middle + side * gap + puff * height * .05 * age
      ctx.globalAlpha = (.62 - .4 * age) * (.75 + random() * .25)
      ctx.drawImage(dot, x - size, y - size, size * 2, size * 2)
    }
  }
}

function paintOld(canvas, dot) {
  const { ctx, width, height } = clear(canvas)
  const random = seeded(19)
  for (let x = 0; x < width; x += height * .035) {
    const age = 1 - x / width
    const wave = Math.sin(x / height * 1.9) * .06 + Math.sin(x / height * .7 + 1) * .05
    const spread = .10 + .12 * age
    const y = height * (.5 + wave * age + (random() + random() - 1) * spread)
    const size = height * (.07 + random() * .16 * (.5 + age * .5))
    ctx.globalAlpha = .05 + random() * .11
    ctx.drawImage(dot, x - size * 1.7, y - size, size * 3.4, size * 2)
  }
}

function clear(canvas) {
  const ctx = canvas.getContext('2d')
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  return { ctx, width: canvas.width, height: canvas.height }
}

function softDot(colour) {
  const size = 64
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size })
  const ctx = canvas.getContext('2d')
  const light = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
  light.addColorStop(0, colour)
  light.addColorStop(.35, `${colour}99`)
  light.addColorStop(1, `${colour}00`)
  ctx.fillStyle = light
  ctx.fillRect(0, 0, size, size)
  return canvas
}

/** The same trail every time, so no two screenshots of one hour differ. */
function seeded(n) {
  return () => (n = n * 16807 % 2147483647) / 2147483647
}
