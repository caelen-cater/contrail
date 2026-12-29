// What is seen on the way down: one camera, moved by the page, and a painted world for it to look at until a real
// sky takes its place. The flight itself is flight.json. Everything here is moved with transforms and opacity only.
import flight from './flight.json'

interface Craft { distance: number; bearing: number; trail: number; tilt: number }
interface Key { at: number; height: number; pitch: number; advance: number; aircraft: Craft; tall?: { height: number; pitch: number; aircraft: Craft } }

const KEYS = flight.keys as unknown as Key[]
const RADIUS = flight.world.radius
const DECK = flight.world.deck
const CRAFT_HEIGHT = flight.world.aircraft.height
const RAD = Math.PI / 180
/** How many pixels a kilometre is, in the room the planes stand in. Only its ratio to the focal length matters. */
const KM = 64

const clamp = (value: number, low = 0, high = 1): number => Math.min(high, Math.max(low, value))
const ramp = (at: number, from: number, to: number): number => clamp((at - from) / (to - from))
const eased = (t: number): number => t * t * (3 - 2 * t)

/** A curve through the keys that never overshoots: no height below the ground between two keys. */
function curve(xs: number[], ys: number[]): (x: number) => number {
  const n = xs.length
  const slopes: number[] = []
  for (let i = 0; i < n - 1; i++) slopes.push((ys[i + 1]! - ys[i]!) / (xs[i + 1]! - xs[i]!))
  const tangents = ys.map((_, i) => (i === 0 ? slopes[0]! : i === n - 1 ? slopes[n - 2]! : slopes[i - 1]! * slopes[i]! <= 0 ? 0 : (slopes[i - 1]! + slopes[i]!) / 2))
  for (let i = 0; i < n - 1; i++) {
    const s = slopes[i]!
    if (s === 0) { tangents[i] = tangents[i + 1] = 0; continue }
    const a = tangents[i]! / s, b = tangents[i + 1]! / s, sum = a * a + b * b
    if (sum > 9) { const t = 3 / Math.sqrt(sum); tangents[i] = t * a * s; tangents[i + 1] = t * b * s }
  }
  return x => {
    if (x <= xs[0]!) return ys[0]!
    if (x >= xs[n - 1]!) return ys[n - 1]!
    let i = 0
    while (x > xs[i + 1]!) i++
    const h = xs[i + 1]! - xs[i]!, t = (x - xs[i]!) / h, t2 = t * t, t3 = t2 * t
    return (2 * t3 - 3 * t2 + 1) * ys[i]! + (t3 - 2 * t2 + t) * h * tangents[i]! + (-2 * t3 + 3 * t2) * ys[i + 1]! + (t3 - t2) * h * tangents[i + 1]!
  }
}

interface Curves { logHeight(at: number): number; pitch(at: number): number; advance(at: number): number; far(at: number): number; bearing(at: number): number; trail(at: number): number; tilt(at: number): number; first: number }

function curvesFor(tall: boolean): Curves {
  const keys = KEYS.map(key => (tall && key.tall ? { ...key, ...key.tall } : key))
  const ats = keys.map(key => key.at)
  const along = (pick: (key: Key) => number): ((at: number) => number) => curve(ats, keys.map(pick))
  return {
    logHeight: along(key => Math.log(key.height)), pitch: along(key => key.pitch), advance: along(key => key.advance),
    far: along(key => Math.log(key.aircraft.distance)), bearing: along(key => key.aircraft.bearing),
    trail: along(key => Math.log(key.aircraft.trail)), tilt: along(key => key.aircraft.tilt), first: keys[0]!.height,
  }
}

// ---- Paint: clouds and ground, each once ----

/** Noise that is the same on every visit. */
function noise(seed: number): (x: number, y: number) => number {
  const size = 256
  const table = new Float32Array(size * size)
  let state = seed
  for (let i = 0; i < table.length; i++) { state = (state * 1664525 + 1013904223) >>> 0; table[i] = state / 4294967296 }
  const at = (x: number, y: number): number => table[((y & 255) << 8) | (x & 255)]!
  const one = (x: number, y: number): number => {
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy)
    const a = at(x0, y0), b = at(x0 + 1, y0), c = at(x0, y0 + 1), d = at(x0 + 1, y0 + 1)
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
  }
  return (x, y) => {
    let sum = 0, weight = 0.5, total = 0
    for (let octave = 0; octave < 5; octave++) { sum += one(x, y) * weight; total += weight; x = x * 2.03 + 17.1; y = y * 2.03 + 9.7; weight *= 0.5 }
    return sum / total
  }
}

interface Patch { x0: number; x1: number; z0: number; z1: number }

function canvasOf(size: number): [HTMLCanvasElement, CanvasRenderingContext2D, ImageData] {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const context = canvas.getContext('2d')!
  return [canvas, context, context.createImageData(size, size)]
}

/** The deck from above or from under: grey violet in its own shadow, and the pink of the last light on the side towards it. */
function paintDeck(size: number, patch: Patch, grain: number): HTMLCanvasElement {
  const [canvas, context, image] = canvasOf(size)
  const field = noise(7)
  const data = image.data
  const sunX = Math.sin(flight.world.sun.bearing * RAD), sunZ = -Math.cos(flight.world.sun.bearing * RAD)
  for (let j = 0; j < size; j++) {
    const z = patch.z0 + (patch.z1 - patch.z0) * (j / size)
    for (let i = 0; i < size; i++) {
      const x = patch.x0 + (patch.x1 - patch.x0) * (i / size)
      const density = field(x * grain, z * grain) * 0.78 + field(x * grain * 0.23 + 40, z * grain * 0.23 + 11) * 0.5 - 0.14
      const towards = field((x + sunX * 0.5 / grain * 0.4) * grain, (z + sunZ * 0.5 / grain * 0.4) * grain) * 0.78 + field(x * grain * 0.23 + 40, z * grain * 0.23 + 11) * 0.5 - 0.14
      const cover = eased(ramp(density, 1 - DECK.cover - 0.06, 1 - DECK.cover + 0.2))
      const lit = clamp(0.42 + (density - towards) * 9)
      const body = clamp((density - (1 - DECK.cover)) * 3.2)
      // Far away and at the sides the deck thins into the haze.
      const edge = eased(ramp(j / size, 0, 0.16)) * eased(ramp(Math.min(i, size - i) / size, 0, 0.1))
      const at = (j * size + i) * 4
      data[at] = 74 + lit * 176 - body * 10
      data[at + 1] = 78 + lit * 104 - body * 6
      data[at + 2] = 122 + lit * 44 + body * 8
      data[at + 3] = cover * edge * 250
    }
  }
  context.putImageData(image, 0, 0)
  return canvas
}

/** The ground at dusk: dark land, a sea that still holds the light of the sky, and the lamps of a town on a bay. */
function paintGround(size: number, patch: Patch, without?: Patch): HTMLCanvasElement {
  const [canvas, context, image] = canvasOf(size)
  const field = noise(23)
  const data = image.data
  const perKm = size / (patch.x1 - patch.x0)
  const town = flight.world.ground.town
  for (let j = 0; j < size; j++) {
    const z = patch.z0 + (patch.z1 - patch.z0) * (j / size)
    for (let i = 0; i < size; i++) {
      const x = patch.x0 + (patch.x1 - patch.x0) * (i / size)
      // The coast: land to the right, with a bay cut into it where the town is.
      const bay = Math.exp(-(((x - town.right + 3.4) ** 2) / 14 + ((z + town.ahead - 1) ** 2) / 22))
      const land = field(x * 0.06 + 3, z * 0.06 + 8) - 0.5 + (x + 5 + z * 0.12) * 0.022 - bay * 0.32
      const shore = eased(ramp(land, -0.006, 0.012))
      const far = ramp(-z, 0, 85)
      const fields = field(x * 0.9, z * 0.9)
      const glitter = Math.exp(-(((x - (-z) * 0.25) / (3 + -z * 0.08)) ** 2)) * (0.35 + 0.65 * field(x * 3.1, z * 0.7))
      const sea = [26 + far * 96 + glitter * 120, 36 + far * 52 + glitter * 64, 72 + far * 30 + glitter * 22]
      const ground = [9 + fields * 9 + far * 26, 15 + fields * 11 + far * 24, 24 + fields * 12 + far * 34]
      const surf = (1 - Math.abs(shore - 0.5) * 2) * 26
      const edge = eased(ramp(j / size, 0, 0.14)) * eased(ramp(Math.min(i, size - i) / size, 0, 0.08))
      const at = (j * size + i) * 4
      for (let c = 0; c < 3; c++) data[at + c] = sea[c]! + (ground[c]! - sea[c]!) * shore + surf
      data[at + 3] = edge * 255
    }
  }
  context.putImageData(image, 0, 0)

  // Lamps. The same ones on every plane: their places come from one row of numbers.
  let state = 99
  const random = (): number => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296 }
  const bell = (): number => (random() + random() + random() + random() - 2) / 2
  const lamp = (x: number, z: number, bright: number, colour: string): void => {
    const px = (x - patch.x0) * perKm, py = (z - patch.z0) / (patch.z1 - patch.z0) * size
    if (px < 0 || py < 0 || px > size || py > size) return
    if (without && x > without.x0 + 2 && x < without.x1 - 2 && z > without.z0 + 4 && z < without.z1) return
    const radius = Math.max(0.7, 0.006 * perKm)
    context.globalAlpha = bright
    context.fillStyle = colour
    context.beginPath(); context.arc(px, py, radius, 0, 7); context.fill()
    context.globalAlpha = bright * 0.12
    context.beginPath(); context.arc(px, py, radius * 2.6, 0, 7); context.fill()
  }
  const WARM = ['#ffd9a0', '#ffe7c2', '#ffc57a', '#fff1dc']
  const cluster = (cx: number, cz: number, spread: number, count: number): void => {
    for (let n = 0; n < count; n++) {
      // Streets: lamps keep to a loose grid, turned a little.
      // Half of them stand along streets, the rest wherever a house is.
      const rx = bell() * spread, rz = bell() * spread
      const street = random() < 0.45
      const along = !street ? [rx, rz] : random() < 0.5 ? [rx, Math.round(rz / 0.21) * 0.21] : [Math.round(rx / 0.26) * 0.26, rz]
      const x = cx + along[0]! * 0.94 - along[1]! * 0.34, z = cz + along[0]! * 0.34 + along[1]! * 0.94
      lamp(x, z, 0.5 + random() * 0.5, random() < 0.035 ? '#2dd4bf' : WARM[Math.floor(random() * 4)]!)
    }
  }
  cluster(town.right, -town.ahead, 1.5, 620)
  cluster(town.right + 0.4, -town.ahead - 0.3, 0.6, 260)
  cluster(town.right + 9, -town.ahead - 12, 0.8, 150)
  cluster(town.right + 4, -town.ahead + 9, 0.5, 90)
  cluster(town.right + 22, -town.ahead - 30, 1.2, 160)
  // The road along the coast.
  for (let n = 0; n < 240; n++) {
    const t = n / 240
    lamp(town.right + 4 - 14 * t + Math.sin(t * 9) * 0.8 + t * t * 34, 5 - town.ahead - 10 + 30 * t - t * 62, 0.42, '#ffc57a')
  }
  context.globalAlpha = 1
  // The lamps thin out towards the edges as the ground under them does.
  context.globalCompositeOperation = 'destination-in'
  const across = context.createLinearGradient(0, 0, size, 0)
  across.addColorStop(0, 'rgba(0,0,0,0)'); across.addColorStop(0.1, '#000'); across.addColorStop(0.9, '#000'); across.addColorStop(1, 'rgba(0,0,0,0)')
  context.fillStyle = across
  context.fillRect(0, 0, size, size)
  const down = context.createLinearGradient(0, 0, 0, size)
  down.addColorStop(0, 'rgba(0,0,0,0)'); down.addColorStop(0.16, '#000'); down.addColorStop(1, '#000')
  context.fillStyle = down
  context.fillRect(0, 0, size, size)
  context.globalCompositeOperation = 'source-over'
  return canvas
}

/** Shreds of cloud going by, for the moments inside the deck. */
function paintShreds(size: number): HTMLCanvasElement {
  const [canvas, context, image] = canvasOf(size)
  const field = noise(41)
  const data = image.data
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const value = field(i / size * 5, j / size * 9)
    const edge = eased(ramp(Math.min(j, size - j) / size, 0, 0.2)) * eased(ramp(Math.min(i, size - i) / size, 0, 0.12))
    const at = (j * size + i) * 4
    data[at] = 236; data[at + 1] = 214; data[at + 2] = 222
    data[at + 3] = eased(ramp(value, 0.38, 0.62)) * edge * 190
  }
  context.putImageData(image, 0, 0)
  return canvas
}

/** The part of the ground the camera comes down over, painted finer. */
const NEAR: Patch = { x0: -13, x1: 15, z0: -30, z1: 1 }

interface Plane { el: HTMLCanvasElement; patch: Patch; height: number; size: number }

export interface Flight {
  /** Moves the camera to where the page is. */
  paint(scrollY: number): void
  measure(): void
}

export function startFlight(): Flight | null {
  const air = document.querySelector<HTMLElement>('.air')
  const cam = air?.querySelector<HTMLElement>('.air-cam')
  const room = air?.querySelector<HTMLElement>('.air-room')
  const ground = document.querySelector<HTMLElement>('.ground')
  const last = document.querySelector<HTMLElement>('.last')
  const sentences = [...document.querySelectorAll<HTMLElement>('.descent h2 span')]
  if (!air || !cam || !room || !ground || !last) return null
  const layer = (name: string): HTMLElement => air.querySelector<HTMLElement>(`.air-${name}`)!
  const stars = [...air.querySelectorAll<HTMLElement>('.air-stars')]
  const blue = layer('blue'), dusk = layer('dusk'), night = layer('night'), glow = layer('glow'), limb = layer('limb')
  const low = layer('low'), haze = layer('haze'), fog = layer('fog'), shade = layer('shade'), craft = layer('craft'), trail = layer('trail'), light = layer('light')

  let width = 1, height = 1, tall = 1, focal = 1, groundTop = 1, lastTop = 1, small = false, blueHeight = 1, hazeHeight = 1, rim = 4.45
  let curves = curvesFor(false)
  const portrait = matchMedia('(orientation: portrait)')
  const heroIn = document.querySelector<HTMLElement>('.hero-in')
  const down = document.querySelector<HTMLElement>('.down')
  const planes: Plane[] = []
  let shreds: HTMLCanvasElement | null = null
  const written = new Map<HTMLElement, Map<string, string>>()
  /** Writes only what has changed. */
  const set = (el: HTMLElement, name: 'transform' | 'opacity' | 'visibility' | 'width' | 'height', value: string): void => {
    let own = written.get(el)
    if (!own) written.set(el, own = new Map())
    if (own.get(name) === value) return
    own.set(name, value)
    el.style[name] = value
  }
  const fade = (el: HTMLElement, opacity: number): void => {
    set(el, 'opacity', opacity.toFixed(3))
    set(el, 'visibility', opacity < 0.004 ? 'hidden' : 'visible')
  }

  function measure(): void {
    width = innerWidth
    // The first screen is set out in the window as a phone shows it with its bars, and stays so when they go.
    if (Math.abs(innerHeight - height) > 120 || height === 1) height = innerHeight
    tall = air!.clientHeight || height
    small = width < 700
    focal = height / 2 / Math.tan(flight.camera.fovVertical / 2 * RAD)
    curves = curvesFor(portrait.matches)
    rim = portrait.matches ? 2.4 : 4.45
    blueHeight = blue.offsetHeight
    hazeHeight = haze.offsetHeight
    groundTop = ground!.offsetTop
    lastTop = last!.offsetTop
    room!.style.perspective = `${focal.toFixed(1)}px`
    written.clear()
    paint(scrollY)
  }

  /** The planes of cloud and ground, made when the page is at rest. A phone gets them at half the size. */
  function build(): void {
    if (planes.length) return
    const size = small ? 512 : 1024
    const add = (el: HTMLCanvasElement, patch: Patch, level: number): void => {
      el.style.left = el.style.top = `${-el.width / 2}px`
      el.style.visibility = 'hidden'
      cam!.append(el)
      planes.push({ el, patch, height: level, size: el.width })
    }
    const steps: (() => void)[] = [
      () => add(paintGround(size, { x0: -70, x1: 70, z0: -100, z1: 6 }, NEAR), { x0: -70, x1: 70, z0: -100, z1: 6 }, 0),
      () => add(paintGround(size * 2, NEAR), NEAR, 0.004),
      () => add(paintDeck(size, { x0: -110, x1: 110, z0: -190, z1: 4 }, 0.045), { x0: -110, x1: 110, z0: -190, z1: 4 }, DECK.top - 0.1),
      () => add(paintDeck(size, { x0: -22, x1: 22, z0: -42, z1: 3 }, 0.045), { x0: -22, x1: 22, z0: -42, z1: 3 }, DECK.top),
      () => {
        shreds = paintShreds(256)
        shreds.className = 'air-shreds'
        air!.insertBefore(shreds, shade)
        written.clear()
        paint(scrollY)
      },
    ]
    const next = (): void => {
      steps.shift()?.()
      if (steps.length) setTimeout(next, 30)
    }
    next()
  }

  function paint(y: number): void {
    const end = lastTop - height * 1.15
    const landed = groundTop - height * 0.04
    if (y > landed && y < end) { air!.classList.add('away'); return }
    air!.classList.remove('away')
    if (y >= end) return paintEnd(ramp(y, end, lastTop))
    air!.classList.remove('end')

    const at = clamp(y / (groundTop - height * 0.94))
    const h = Math.exp(curves.logHeight(at))
    const pitch = curves.pitch(at) * RAD
    const advance = curves.advance(at)
    const dip = Math.acos(RADIUS / (RADIUS + h))
    const horizon = height / 2 + focal * Math.tan(dip + pitch)
    // The edge of the world is an arc of the radius it has at the first key, made flatter by stretching it sideways.
    const stretch = Math.sqrt(focal / (Math.tan(dip) * rim * height))
    set(limb, 'transform', `translate3d(0,${horizon.toFixed(1)}px,0) scaleX(${Math.max(1, stretch).toFixed(3)})`)
    set(low, 'transform', `translate3d(0,${horizon.toFixed(1)}px,0) scaleX(${Math.max(1, stretch).toFixed(3)})`)
    const thick = clamp(Math.pow(curves.first / h, 0.8), 1, 9)
    set(glow, 'transform', `translate3d(0,${horizon.toFixed(1)}px,0) scale(${Math.max(1, stretch).toFixed(3)},${thick.toFixed(3)})`)
    fade(glow, 1 - ramp(Math.log(h), Math.log(34), Math.log(15)))

    const under = ramp(h, DECK.base + 0.7, DECK.base - 0.3)
    fade(stars[0]!, 1 - ramp(Math.log(h), Math.log(70), Math.log(24)))
    fade(stars[1]!, 1 - ramp(Math.log(h), Math.log(70), Math.log(24)))
    fade(blue, ramp(Math.log(h), Math.log(95), Math.log(20)) * (1 - under))
    set(blue, 'transform', `translate3d(0,${(horizon - blueHeight).toFixed(1)}px,0)`)
    fade(low, ramp(Math.log(h), Math.log(100), Math.log(42)) * (1 - under))
    if (under > 0) dusk.classList.add('lit')
    fade(dusk, under)
    // The picture of the evening has its horizon near its foot: that is laid on the camera's horizon.
    set(dusk, 'transform', `translate3d(0,${Math.min(0, horizon + tall * 0.03 - tall).toFixed(1)}px,0) scale(${(1 + (1 - at) * 0.2).toFixed(3)})`)
    fade(night, 0)
    fade(haze, ramp(Math.log(h), Math.log(40), Math.log(14)) * (0.9 - 0.3 * under))
    set(haze, 'transform', `translate3d(0,${(horizon - hazeHeight / 2).toFixed(1)}px,0) scaleY(${(1 - 0.45 * under).toFixed(3)})`)

    // Inside the deck nothing is seen but the cloud itself.
    const inCloud = Math.min(ramp(h, DECK.top + 1, DECK.top + 0.05), 1 - ramp(h, DECK.base + 0.2, DECK.base - 1))
    fade(fog, eased(inCloud))
    if (shreds) {
      fade(shreds, eased(ramp(inCloud, 0.15, 0.8)))
      set(shreds, 'transform', `translate3d(0,${((h - DECK.top + 0.6) * 1.5 * height).toFixed(1)}px,0)`)
    }

    // The planes.
    set(cam!, 'transform', `translateZ(${focal.toFixed(1)}px) rotateX(${(pitch / RAD).toFixed(3)}deg)`)
    for (const plane of planes) {
      const { patch } = plane
      const drop = (h - plane.height) * KM
      const isDeck = plane.height > 1
      const seen = isDeck ? ramp(Math.log(h), Math.log(44), Math.log(24)) * (1 - 0.55 * ramp(at, 0.74, 0.98)) : under
      // A plane the camera is nearly level with is a line across the picture, and is left out.
      const flat = isDeck ? ramp(Math.abs(h - plane.height), 0.02, 0.3) : 1
      fade(plane.el, seen * flat)
      if (seen * flat < 0.004) continue
      const sx = (patch.x1 - patch.x0) * KM / plane.size, sz = (patch.z1 - patch.z0) * KM / plane.size
      const cx = (patch.x0 + patch.x1) / 2 * KM, cz = ((patch.z0 + patch.z1) / 2 + advance) * KM
      set(plane.el, 'transform', `translate3d(${cx.toFixed(1)}px,${drop.toFixed(1)}px,${cz.toFixed(1)}px) rotateX(90deg) scale(${sx.toFixed(3)},${sz.toFixed(3)})`)
    }

    // The aircraft, a light with its trail, where the camera sees it.
    const far = Math.exp(curves.far(at))
    const rise = Math.atan2(CRAFT_HEIGHT - h - far * far / (2 * RADIUS), far)
    const cx = width / 2 + focal * Math.tan(curves.bearing(at) * RAD), cy = height / 2 - focal * Math.tan(rise - pitch)
    const long = Math.min(width * 1.6, focal * Math.exp(curves.trail(at)) / far)
    const stroke = clamp(focal * 0.03 / far, 2, 4)
    set(craft, 'transform', `translate3d(${cx.toFixed(1)}px,${cy.toFixed(1)}px,0) rotate(${curves.tilt(at).toFixed(2)}deg)`)
    set(trail, 'width', `${long.toFixed(1)}px`)
    set(trail, 'height', `${stroke.toFixed(1)}px`)
    set(trail, 'transform', at > 0.02 ? 'translate3d(0,-50%,0)' : '')
    set(light, 'transform', `scale(${(stroke / 2).toFixed(2)})`)
    craft.classList.toggle('near', at > 0.02)
    fade(craft, 1 - eased(inCloud))

    // The two sentences, each while the sky behind it is quiet.
    const said = [Math.min(ramp(at, 0.2, 0.27), 1 - ramp(at, 0.36, 0.42)), Math.min(ramp(at, 0.78, 0.84), 1 - ramp(at, 0.93, 0.98))]
    sentences.forEach((el, i) => {
      const value = said[i] ?? 0
      el.style.setProperty('--said', value.toFixed(3))
      el.style.setProperty('--shift', `${((1 - value) * (at < [0.3, 0.88][i]! ? 16 : -16)).toFixed(1)}px`)
    })
    fade(shade, Math.max(said[0]!, said[1]!) * 0.55)
    if (at > 0.2) build()
    // The first screen leaves a little faster than the page, and is gone before the first sentence.
    if (heroIn) {
      const gone = ramp(y, height * 0.05, height * 0.62)
      set(heroIn, 'opacity', (1 - eased(gone)).toFixed(3))
      set(heroIn, 'transform', `translate3d(0,${(-gone * height * 0.12).toFixed(1)}px,0)`)
      if (down) set(down, 'opacity', (1 - ramp(y, 0, height * 0.2)).toFixed(3))
    }
  }

  /** The last screen: the ground has let go, and the camera looks up into the night. */
  function paintEnd(at: number): void {
    air!.classList.add('end')
    night.classList.add('lit')
    for (const el of [blue, dusk, glow, low, haze, fog, shade, limb, ...planes.map(plane => plane.el)]) fade(el, 0)
    if (shreds) fade(shreds, 0)
    fade(night, 1)
    set(night, 'transform', `translate3d(0,${((1 - at) * height * 0.08).toFixed(1)}px,0) scale(1.1)`)
    fade(stars[0]!, 0.7)
    fade(stars[1]!, 0.5)
    const craftEnd = flight.end.aircraft
    set(craft, 'transform', `translate3d(${(width * (0.5 + craftEnd.bearing / 60) + at * width * 0.16).toFixed(1)}px,${(height * (0.3 - at * 0.06)).toFixed(1)}px,0) rotate(${craftEnd.tilt}deg)`)
    set(trail, 'width', `${Math.min(width * 0.6, 520).toFixed(0)}px`)
    set(trail, 'height', '3px')
    set(trail, 'transform', 'translate3d(0,-50%,0)')
    set(light, 'transform', 'scale(1.3)')
    craft.classList.add('near')
    fade(craft, 0.9)
  }

  const idle = (window as Window & { requestIdleCallback?: (run: () => void, options?: { timeout: number }) => void }).requestIdleCallback
  const later = (): void => { if (idle) idle(build, { timeout: 4000 }); else setTimeout(build, 1500) }
  if (document.readyState === 'complete') later()
  else addEventListener('load', later, { once: true })
  measure()
  return { paint, measure }
}
