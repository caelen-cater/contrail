// A stand-in for the sky of the landing page, painted on a flat canvas: air, the rim of the world, a deck of cloud
// seen from above, from inside and from below, the sea, a shore, a town and a house with one window lit. The real
// sky takes its place. It is given the same State (flight.ts) and has to keep what flight.json asks for.
import type { State } from './flight.ts'

type Rgb = readonly [number, number, number]
interface Air { zen: Rgb; mid: Rgb; hor: Rgb; lit: Rgb; shade: Rgb; sea: Rgb; land: Rgb }

const hex = (text: string): Rgb => [parseInt(text.slice(0, 2), 16), parseInt(text.slice(2, 4), 16), parseInt(text.slice(4, 6), 16)]
/** The colours of the air by the hour: overhead, half way down, at the horizon, a cloud in the light and in its own shade, the sea and the land. */
const DAY: readonly (readonly [number, Air])[] = ([
  [4.6, '050812 0a1230 16295a 1b2748 0e1630 060c1c 05080f'],
  [5.35, '04060f 07102c 1b3877 2c3a62 10172f 060b1a 05080f'],
  [5.95, '0c1c4a 28488e c98a70 d99a8e 2a3562 0c1830 0a1220'],
  [6.55, '1a3c82 4670b4 f0b08a ffd6c0 56618c 1c3050 1a2430'],
  [7.3, '28579f 5a86c0 e8d2c2 f6ece4 7f8eae 2a4a78 2a3a3a'],
  [10.6, '1b55b4 3a7cd0 a9c9e8 ffffff 93a6c2 2f5f92 546a5c'],
  [13, '2166c6 418adb b0d2f0 ffffff a0b2cc 34679c 5a7060'],
  [17.25, '2f5a96 6c90ba efc088 ffe0ae 8a8698 4c6a8a 5c5a44'],
  [18.95, '182a62 3f568e e07846 ee966a 363760 1a2a4e 10162a'],
  [19.75, '0b1532 19295a 4c4a7a 3c3f6e 141a3a 0c1630 070b16'],
  [20.4, '070b1c 0c1328 172445 1b2748 0e1630 060c1c 05080f'],
] as const).map(([hour, text]) => {
  const [zen, mid, hor, lit, shade, sea, land] = text.split(' ').map(hex) as [Rgb, Rgb, Rgb, Rgb, Rgb, Rgb, Rgb]
  return [hour, { zen, mid, hor, lit, shade, sea, land }] as const
})

const mix = (a: number, b: number, t: number): number => a + (b - a) * t
const clamp = (v: number, lo = 0, hi = 1): number => Math.min(hi, Math.max(lo, v))
const step = (lo: number, hi: number, v: number): number => { const t = clamp((v - lo) / (hi - lo)); return t * t * (3 - 2 * t) }
const blend = (a: Rgb, b: Rgb, t: number): Rgb => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)]
const css = (c: Rgb, alpha = 1): string => `rgb(${c[0] | 0} ${c[1] | 0} ${c[2] | 0} / ${alpha.toFixed(3)})`

function airAt(hour: number): Air {
  let i = 0
  while (i < DAY.length - 2 && DAY[i + 1]![0] <= hour) i++
  const [h0, a] = DAY[i]!
  const [h1, b] = DAY[i + 1]!
  const t = clamp((hour - h0) / (h1 - h0))
  return { zen: blend(a.zen, b.zen, t), mid: blend(a.mid, b.mid, t), hor: blend(a.hor, b.hor, t), lit: blend(a.lit, b.lit, t), shade: blend(a.shade, b.shade, t), sea: blend(a.sea, b.sea, t), land: blend(a.land, b.land, t) }
}

/** Numbers that look random and are the same every time. */
function hash(n: number): number {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b)
  x ^= x >>> 13
  x = Math.imul(x, 0xc2b2ae35)
  x ^= x >>> 16
  return (x >>> 0) / 4294967296
}
/** Soft noise over a plane that repeats every `period` cells across. */
function noise(x: number, y: number, period: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y)
  const fx = x - xi, fy = y - yi
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy)
  const at = (i: number, j: number): number => hash((((i % period) + period) % period) * 7919 + j * 104729 + seed * 1299721)
  return mix(mix(at(xi, yi), at(xi + 1, yi), ux), mix(at(xi, yi + 1), at(xi + 1, yi + 1), ux), uy)
}

const STRIP_W = 640
const STRIP_H = 168
/** A strip is drawn with a little of itself again at each end, so that a row of them has no seam. */
const EDGE = 4
interface Strip { shape: HTMLCanvasElement; light: HTMLCanvasElement; tinted: HTMLCanvasElement }

/** A bank of heaped cloud, side on: discs heaped on a flat base, their edges torn by noise. Its shape, and where the light falls on it. */
function makeStrip(seed: number, cover: number): Strip {
  const canvas = (): HTMLCanvasElement => Object.assign(document.createElement('canvas'), { width: STRIP_W, height: STRIP_H })
  const shape = canvas(), light = canvas(), tinted = Object.assign(document.createElement('canvas'), { width: STRIP_W + 2 * EDGE, height: STRIP_H })
  const base = STRIP_H * 0.8
  const discs: [number, number, number][] = []
  const count = Math.round(34 * cover)
  for (let i = 0; i < count; i++) {
    const group = Math.floor(hash(seed * 31 + i * 3) * 4)
    const cx = ((group + 0.5) / 4 + (hash(seed * 77 + i) - 0.5) * 0.3 * cover) * STRIP_W
    const r = 16 + hash(seed * 131 + i) * 40
    discs.push([cx, base - r * (0.25 + hash(seed * 191 + i) * 0.75), r])
  }
  const a = new ImageData(STRIP_W, STRIP_H), l = new ImageData(STRIP_W, STRIP_H)
  for (let y = 0; y < STRIP_H; y++) {
    for (let x = 0; x < STRIP_W; x++) {
      const n = noise(x / 40, y / 28, 16, seed) * 0.6 + noise(x / 16, y / 12, 40, seed + 5) * 0.4 - 0.5
      const px = x + n * 16, py = y + n * 22
      let inside = 0, lit = 0
      for (const [cx, cy, r] of discs) {
        let dx = Math.abs(px - cx)
        if (dx > STRIP_W / 2) dx = STRIP_W - dx
        const d = Math.hypot(dx, py - cy) / r
        if (d < 1.15) {
          const s = 1 - step(0.78, 1.12, d)
          if (s > inside) inside = s
          const up = clamp((cy - py) / r * 0.8 + 0.42 - dx / r * 0.12) * s
          if (up > lit) lit = up
        }
      }
      const flat = 1 - step(base - 4, base + 12, py + n * 10)
      const at = (y * STRIP_W + x) * 4
      a.data[at] = a.data[at + 1] = a.data[at + 2] = l.data[at] = l.data[at + 1] = l.data[at + 2] = 255
      a.data[at + 3] = 255 * inside * flat
      l.data[at + 3] = 255 * inside * flat * clamp(lit * (0.85 + n * 0.5))
    }
  }
  shape.getContext('2d')!.putImageData(a, 0, 0)
  light.getContext('2d')!.putImageData(l, 0, 0)
  return { shape, light, tinted }
}

interface Patch { x: number; z: number; w: number; d: number; tone: number }
interface Block { x: number; z: number; w: number; h: number; seed: number }

export interface Painter {
  /** Draws the sky for `state`. Returns where the aircraft is in the window, for whoever draws it. */
  paint(state: State): { x: number; y: number; horizon: number; radius: number }
  resize(): void
}

const SHORE_TURNS = 72000
const TOWN = { z: 89000, x: 420 }
const HOUSE = { z: 90000, x: 0, wide: 11, wall: 5.2, peak: 8.4 }
const WINDOW = { x: 0, y: 1.65, w: 1.5, h: 1.5 }

/** How far to the right of the track the shore is at `z` metres along it. */
function shoreAt(z: number): number {
  const along = -300 + 90 * Math.sin(z / 700) + 40 * Math.sin(z / 230)
  const coming = 5200 - (z - 60000) * 0.458 + 620 * Math.sin(z / 2100) + 240 * Math.sin(z / 760 + 1)
  const k = 500
  return along + Math.log1p(Math.exp(clamp((coming - along) / k, -30, 30))) * k
}

export function makePainter(canvas: HTMLCanvasElement): Painter {
  const ctx = canvas.getContext('2d', { alpha: false })!
  const strips = [makeStrip(3, 0.62), makeStrip(11, 0.8), makeStrip(27, 1), makeStrip(41, 0.45)]
  let W = 1, H = 1, scale = 1

  const stars: [number, number, number][] = []
  for (let i = 0; i < 260; i++) stars.push([hash(i * 3 + 1), hash(i * 3 + 2), hash(i * 3 + 3)])
  const patches: Patch[] = []
  for (let i = 0; i < 420; i++) {
    const z = 71000 + hash(i * 5 + 900) * 19500
    patches.push({ z, x: shoreAt(z) + 80 + hash(i * 5 + 901) ** 1.6 * 3400, w: 120 + hash(i * 5 + 902) * 300, d: 160 + hash(i * 5 + 903) * 420, tone: hash(i * 5 + 904) })
  }
  const blocks: Block[] = []
  for (let i = 0; i < 110; i++) {
    const r = hash(i * 7 + 500) ** 0.7 * 620, t = hash(i * 7 + 501) * Math.PI * 2
    blocks.push({ x: TOWN.x + Math.cos(t) * r, z: TOWN.z + Math.sin(t) * r * 0.9, w: 8 + hash(i * 7 + 502) * 14, h: 5 + hash(i * 7 + 503) ** 2 * 13, seed: i })
  }
  // A few houses along the last lane, and the trees beside the one the flight ends at.
  for (let i = 0; i < 9; i++) blocks.push({ x: (i % 2 ? 1 : -1) * (26 + hash(i + 70) * 40), z: 89640 + i * 38 + hash(i + 80) * 20, w: 9 + hash(i + 90) * 4, h: 6 + hash(i + 60) * 2.5, seed: 300 + i })
  blocks.sort((p, q) => q.z - p.z)

  function resize(): void {
    const box = canvas.getBoundingClientRect()
    const w = Math.max(1, box.width), h = Math.max(1, box.height)
    scale = Math.min(devicePixelRatio || 1, Math.sqrt(1_300_000 / (w * h)), 2)
    W = canvas.width = Math.round(w * scale)
    H = canvas.height = Math.round(h * scale)
  }

  function tint(strip: Strip, lit: Rgb, shade: Rgb): void {
    const t = strip.tinted.getContext('2d')!
    t.globalCompositeOperation = 'copy'
    t.fillStyle = css(shade)
    t.fillRect(0, 0, STRIP_W + 2 * EDGE, STRIP_H)
    t.globalCompositeOperation = 'destination-in'
    t.drawImage(strip.shape, EDGE, 0)
    t.globalCompositeOperation = 'source-over'
    const l = strip.light.getContext('2d')!
    l.globalCompositeOperation = 'source-in'
    l.fillStyle = css(lit)
    l.fillRect(0, 0, STRIP_W, STRIP_H)
    t.drawImage(strip.light, EDGE, 0)
    // The ends are filled from the other end. Until then they are the shade alone, which is close enough to hide.
    t.drawImage(t.canvas, STRIP_W, 0, EDGE, STRIP_H, 0, 0, EDGE, STRIP_H)
    t.drawImage(t.canvas, EDGE, 0, EDGE, STRIP_H, STRIP_W + EDGE, 0, EDGE, STRIP_H)
  }

  /** Rows of cloud at the height of the deck, in perspective. `over` is how far the camera is above them (below, if negative). */
  function rows(state: State, air: Air, yh: number, f: number, over: number, alpha: number): void {
    if (alpha <= 0.01) return
    const below = over < 0
    const N = 15, R = 1.42, D0 = 700
    const march = state.travel / 2600
    const whole = Math.floor(march), part = march - whole
    for (let i = N - 1; i >= 0; i--) {
      const d = D0 * R ** (i + 1 - part)
      const id = i + whole
      if (hash(id * 13 + 7) > state.deck.cover * 1.25) continue
      const y = yh + (f * over) / d
      const tile = Math.max(5200, d * 1.5) * (0.8 + hash(id * 13 + 1) * 0.5)
      const w = (tile * f) / d
      const h = w * (STRIP_H / STRIP_W) * (below ? 0.5 : 0.8)
      if (below ? y + h < 0 : y - h > H) continue
      const strip = strips[Math.floor(hash(id * 13 + 2) * strips.length)]!
      const far = step(9000, 90000, d)
      const near = 1 - step(D0 * R ** 0.15, D0 * R, d)
      ctx.globalAlpha = alpha * (1 - far * 0.75) * (1 - near)
      let x = ((hash(id * 13 + 3) * w - state.side * (f / d)) % w) - w
      // The flat base of a bank lies at the height of the deck.
      const top = y - h * 0.8
      for (; x < W; x += w) ctx.drawImage(strip.tinted, EDGE, 0, STRIP_W, STRIP_H, x, top, w, h)
    }
    ctx.globalAlpha = 1
  }

  function paint(state: State): { x: number; y: number; horizon: number; radius: number } {
    const air = airAt(state.hour)
    const tall = H > W
    const f = H / (2 * Math.tan((25 * Math.PI) / 180))
    const yh = H * (0.5 + state.pitch / 50)
    const sunUp = 58 * Math.sin((Math.PI * (state.hour - 6.2)) / 12.4)
    const night = 1 - step(-9, -1, sunUp)
    const sx = W * (tall ? 0.7 : 0.72)
    const sy = yh - f * Math.tan((sunUp * Math.PI) / 180)
    const low = step(-8, -2, sunUp) * (1 - step(6, 24, sunUp))

    // The air, from overhead down to the horizon, and what is under the horizon in the horizon's own colour.
    const sky = ctx.createLinearGradient(0, yh - H * 1.05, 0, yh)
    sky.addColorStop(0, css(air.zen))
    sky.addColorStop(0.55, css(air.mid))
    sky.addColorStop(0.86, css(blend(air.mid, air.hor, 0.55)))
    sky.addColorStop(1, css(air.hor))
    ctx.fillStyle = sky
    ctx.fillRect(0, 0, W, H)

    if (night > 0.02) {
      for (const [a, b, c] of stars) {
        const y = (b * 1.25 - 0.1) * H + (yh - H * 0.8) * 0.25
        if (y > yh - 8 * scale) continue
        ctx.globalAlpha = night * (0.25 + c * 0.75) * clamp((yh - y) / (H * 0.35))
        ctx.fillStyle = c > 0.9 ? '#fff' : '#cdd9f5'
        const r = (c > 0.93 ? 1.5 : c > 0.6 ? 1.05 : 0.75) * scale
        ctx.fillRect(a * W - r / 2, y - r / 2, r, r)
      }
      ctx.globalAlpha = 1
    }

    // The light of a low sun, spread along the horizon, and the sun itself once it is up.
    if (low > 0.01 && state.curve < 0.02) {
      const glow = ctx.createRadialGradient(sx, Math.min(sy, yh), 0, sx, Math.min(sy, yh), W * 0.62)
      const warm = blend(air.hor, [255, 226, 190], 0.5)
      glow.addColorStop(0, css(warm, 0.85 * low))
      glow.addColorStop(0.25, css(warm, 0.38 * low))
      glow.addColorStop(1, css(warm, 0))
      ctx.save(); ctx.translate(0, yh); ctx.scale(1, 0.42); ctx.translate(0, -yh)
      ctx.fillStyle = glow
      ctx.fillRect(0, yh - H * 3, W, H * 6)
      ctx.restore()
    }
    if (sunUp > -1 && sy > -40 * scale) {
      const r = 15 * scale
      const disc = ctx.createRadialGradient(sx, sy, 0, sx, sy, r * 7)
      disc.addColorStop(0, 'rgb(255 250 236 / 1)')
      disc.addColorStop(0.13, 'rgb(255 246 224 / .96)')
      disc.addColorStop(0.2, 'rgb(255 236 200 / .42)')
      disc.addColorStop(1, 'rgb(255 230 190 / 0)')
      ctx.fillStyle = disc
      ctx.fillRect(sx - r * 7, sy - r * 7, r * 14, r * 14)
    }

    const over = state.height - state.deck.top
    const under = state.deck.base - state.height
    const inCloud = clamp(1 - Math.max(over, under, 0) / 260)
    const lowAir = step(900, 150, state.height)
    for (const strip of strips) tint(strip, blend(air.lit, air.hor, 0.12), under > 0 ? blend(air.shade, air.zen, 0.25) : air.shade)

    let radius = 0
    if (state.curve > 0.003) {
      // The world from very high: a disc with its rim in the first light.
      const span = tall ? W * (0.55 + 0.45 * Math.min(1, W / H / 1.6)) : W
      const R = radius = span / (8 * state.curve)
      const cy = yh + R
      const shown = step(0.003, 0.02, state.curve)
      ctx.save()
      ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.arc(W / 2, cy, R, 0, Math.PI * 2, true); ctx.clip('evenodd')
      // The thin blue of the air all along it, and the dawn where the sun will come up.
      const thin = ctx.createRadialGradient(W / 2, cy, R, W / 2, cy, R + H * 0.2)
      thin.addColorStop(0, css([120, 190, 255], 0.55 * shown))
      thin.addColorStop(0.1, css([60, 130, 235], 0.3 * shown))
      thin.addColorStop(0.45, css([40, 90, 200], 0.1 * shown))
      thin.addColorStop(1, css([30, 70, 180], 0))
      ctx.fillStyle = thin
      ctx.fillRect(0, 0, W, H)
      const dawnY = cy - Math.sqrt(Math.max(0, R * R - (sx - W / 2) ** 2))
      const k = (0.5 + 0.5 * step(-13, -3, sunUp)) * shown
      const dawn = ctx.createRadialGradient(sx, dawnY, 0, sx, dawnY, W * 0.5)
      dawn.addColorStop(0, css([255, 214, 150], 0.9 * k))
      dawn.addColorStop(0.07, css([255, 150, 84], 0.6 * k))
      dawn.addColorStop(0.2, css([226, 96, 86], 0.26 * k))
      dawn.addColorStop(0.42, css([60, 170, 190], 0.12 * k))
      dawn.addColorStop(1, css([40, 120, 200], 0))
      ctx.translate(sx, dawnY); ctx.scale(1, 0.3); ctx.translate(-sx, -dawnY)
      ctx.fillStyle = dawn
      ctx.fillRect(sx - W, dawnY - W * 2, W * 2, W * 4)
      ctx.restore()
      // The world itself, dark, a little paler towards its edge where the cloud tops catch the sky.
      const world = ctx.createRadialGradient(W / 2, cy, R - H * 0.3, W / 2, cy, R)
      world.addColorStop(0, css(blend(air.sea, [3, 6, 14], 0.5)))
      world.addColorStop(0.8, css(air.sea))
      world.addColorStop(1, css(blend(air.sea, air.hor, 0.5)))
      ctx.fillStyle = world
      ctx.beginPath(); ctx.arc(W / 2, cy, R, 0, Math.PI * 2); ctx.fill()
      // And the bright line of the rim, brightest over the dawn.
      const line = ctx.createLinearGradient(sx - W * 0.6, 0, sx + W * 0.6, 0)
      line.addColorStop(0, css([110, 170, 255], 0.0))
      line.addColorStop(0.3, css([120, 200, 240], 0.5 * shown))
      line.addColorStop(0.5, css([255, 236, 200], shown))
      line.addColorStop(0.7, css([120, 200, 240], 0.5 * shown))
      line.addColorStop(1, css([110, 170, 255], 0.0))
      ctx.strokeStyle = line
      for (const [width, alpha] of [[5, 0.16], [2.4, 0.4], [1, 1]] as const) {
        ctx.globalAlpha = alpha
        ctx.lineWidth = width * scale
        ctx.beginPath(); ctx.arc(W / 2, cy, R, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke()
      }
      ctx.globalAlpha = 1
    }

    const flat = 1 - step(0.006, 0.075, state.curve)
    if (flat > 0.01 && over > -40) {
      ctx.save()
      // While the horizon is still a curve, what lies on the world stays inside it.
      if (radius) { ctx.beginPath(); ctx.arc(W / 2, yh + radius, radius, 0, Math.PI * 2); ctx.clip() }
      // Above the deck: the sea far below, in haze, and the tops of the clouds over it.
      ctx.globalAlpha = flat
      const deep = ctx.createLinearGradient(0, yh, 0, yh + H * 0.7)
      deep.addColorStop(0, css(blend(air.hor, air.sea, 0.35)))
      deep.addColorStop(0.2, css(blend(air.hor, air.sea, 0.75)))
      deep.addColorStop(1, css(air.sea))
      ctx.fillStyle = deep
      ctx.fillRect(0, yh, W, H - yh)
      ctx.globalAlpha = 1
      rows(state, air, yh, f, Math.max(over, 1), flat * (1 - inCloud * 0.6))
      ctx.restore()
    }

    if (under > -40) {
      const out = 1 - inCloud
      // Under the deck: the sea and the land, and the bases of the clouds overhead.
      const sea = ctx.createLinearGradient(0, yh, 0, yh + H * 0.6)
      sea.addColorStop(0, css(blend(air.hor, air.sea, 0.25)))
      sea.addColorStop(0.12, css(blend(air.hor, air.sea, 0.62)))
      sea.addColorStop(1, css(blend(air.sea, air.zen, 0.35)))
      ctx.fillStyle = sea
      ctx.fillRect(0, yh, W, H - yh)
      // The path of a low sun on the water.
      if (low > 0.05 && sunUp > -3) {
        const path = ctx.createLinearGradient(0, yh, 0, yh + H * 0.5)
        path.addColorStop(0, css([255, 232, 190], 0.55 * low))
        path.addColorStop(1, css([255, 232, 190], 0))
        ctx.fillStyle = path
        ctx.beginPath(); ctx.moveTo(sx - 26 * scale, yh); ctx.lineTo(sx + 26 * scale, yh); ctx.lineTo(sx + W * 0.16, yh + H * 0.5); ctx.lineTo(sx - W * 0.16, yh + H * 0.5); ctx.fill()
      }
      rows(state, air, yh, f, -Math.max(under, 1), out * 0.92)
      // Long swells, closer together the further away they are.
      for (let i = 0; i < 26; i++) {
        const d = 160 * 1.32 ** (i + 1 - ((state.travel / 90) % 1))
        const y = yh + (f * state.height) / d
        if (y > H) continue
        ctx.fillStyle = css(i % 2 ? air.lit : air.zen, 0.032 * (1 - night * 0.6) * (1 - step(20000, 90000, d)))
        ctx.fillRect(0, y, W, Math.max(1, (f * state.height) / (d * 5.5)))
      }
      ground(state, air, yh, f, night, lowAir)
      const far = ctx.createLinearGradient(0, yh, 0, yh + H * 0.24)
      far.addColorStop(0, css(air.hor, 0.78 * (1 - lowAir)))
      far.addColorStop(0.3, css(air.hor, 0.34 * (1 - lowAir)))
      far.addColorStop(1, css(air.hor, 0))
      ctx.fillStyle = far
      ctx.fillRect(0, yh, W, H * 0.24)
    }

    // The haze that every far thing goes into.
    const haze = ctx.createLinearGradient(0, yh - H * 0.07, 0, yh + H * 0.1)
    haze.addColorStop(0, css(air.hor, 0))
    haze.addColorStop(0.42, css(air.hor, 0.8 * (1 - step(0.004, 0.03, state.curve)) * (1 - step(400, 20, state.height))))
    haze.addColorStop(1, css(air.hor, 0))
    ctx.fillStyle = haze
    ctx.fillRect(0, yh - H * 0.07, W, H * 0.17)

    if (inCloud > 0.01) {
      // Inside: the cloud's own grey, lighter where the sun is, and its ragged stuff going by.
      const fog = ctx.createRadialGradient(sx, H * 0.3, 0, sx, H * 0.3, Math.hypot(W, H))
      fog.addColorStop(0, css(blend(air.shade, air.lit, 0.5), inCloud))
      fog.addColorStop(0.22, css(blend(air.shade, air.zen, 0.3), inCloud))
      fog.addColorStop(0.6, css(blend(air.shade, air.zen, 0.68), inCloud))
      fog.addColorStop(1, css(blend(air.shade, air.zen, 0.9), inCloud))
      ctx.fillStyle = fog
      ctx.fillRect(0, 0, W, H)
      for (let i = 0; i < 5; i++) {
        const strip = strips[i % strips.length]!
        const w = W * (2.2 + i * 0.5), h = H * (0.7 + i * 0.12)
        const run = state.travel / (9 - i * 1.2) + state.height * (1.5 + i * 0.4)
        const x = -(((run * scale * 0.5 + i * 733) % w) + w) % w
        const y = H * (0.1 + 0.17 * i) + ((state.height * (2 + i)) % (H * 0.5)) - H * 0.4
        ctx.globalAlpha = inCloud * 0.2
        ctx.drawImage(strip.tinted, EDGE, 0, STRIP_W, STRIP_H, x, y, w, h)
        ctx.drawImage(strip.tinted, EDGE, 0, STRIP_W, STRIP_H, x + w, y, w, h)
      }
      ctx.globalAlpha = 1
    }

    const room = step(6.6, 6.92, state.at)
    if (room > 0) {
      const wall = ctx.createRadialGradient(W / 2, H * 0.44, 0, W / 2, H * 0.44, Math.hypot(W, H) * 0.62)
      wall.addColorStop(0, css([26, 34, 48], room))
      wall.addColorStop(0.5, css([15, 21, 32], room))
      wall.addColorStop(1, css([8, 12, 20], room))
      ctx.fillStyle = wall
      ctx.fillRect(0, 0, W, H)
    }

    return { x: W * (0.5 + state.aircraft.bearing / 50) / scale, y: (yh - (H * state.aircraft.elevation) / 50) / scale, horizon: yh / scale, radius: radius / scale }
  }

  /** The shore, the fields, the town and the house, in perspective from the camera. */
  function ground(state: State, air: Air, yh: number, f: number, night: number, lowAir: number): void {
    const cam = state.travel
    const at = (x: number, z: number, y = 0): [number, number, number] => {
      const d = Math.max(0.5, z - cam)
      const s = f / d
      return [W / 2 + (x - state.side) * s, yh + (state.height - y) * s, s]
    }
    const dusk = step(17.6, 19.2, state.hour)
    const haze = (c: Rgb, d: number): Rgb => blend(c, blend(air.hor, air.sea, 0.3), step(1500, 60000, d) * 0.85)

    // The land: everything to the right of the shore.
    const shore: [number, number][] = []
    for (let i = 0; i <= 56; i++) {
      const d = 6 * 1.2 ** i
      if (d > 140000) break
      const [x, y] = at(shoreAt(cam + d), cam + d)
      shore.push([x, y])
    }
    const land = ctx.createLinearGradient(0, yh, 0, yh + H * 0.55)
    land.addColorStop(0, css(haze(air.land, 70000)))
    land.addColorStop(0.07, css(haze(air.land, 30000)))
    land.addColorStop(0.3, css(haze(air.land, 6000)))
    land.addColorStop(1, css(blend(air.land, [0, 0, 0], 0.18)))
    ctx.fillStyle = land
    ctx.beginPath()
    ctx.moveTo(Math.min(shore[0]![0], -W), H * 3)
    ctx.lineTo(shore[0]![0], H * 3)
    for (const [x, y] of shore) ctx.lineTo(x, y)
    ctx.lineTo(W * 3, yh); ctx.lineTo(W * 3, H * 3)
    ctx.closePath(); ctx.fill()
    // Where the water breaks on it.
    ctx.lineJoin = 'round'
    for (const [width, alpha, sand] of [[9, 0.16, 0.6], [4, 0.2, 0.3], [1.4, 0.34, 0]] as const) {
      ctx.strokeStyle = css(blend(blend(air.lit, [255, 255, 255], 0.3), [214, 196, 150], sand), alpha * (1 - night * 0.7))
      ctx.lineWidth = width * scale
      ctx.beginPath()
      shore.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
      ctx.stroke()
    }

    // Far hills behind it.
    for (let layer = 0; layer < 2; layer++) {
      const shownFrom = at(shoreAt(cam + 60000), cam + 60000)[0]
      ctx.fillStyle = css(blend(haze(air.land, 30000 + layer * 30000), air.hor, 0.35 + layer * 0.2))
      ctx.beginPath(); ctx.moveTo(W * 1.2, yh + 1)
      for (let i = 0; i <= 60; i++) {
        const x = W * 1.2 - (i / 60) * W * 1.6
        const fade = step(shownFrom - W * 0.05, shownFrom + W * 0.3, x)
        const h = (noise(i / 7 + layer * 9, layer, 64, 5) * 0.7 + noise(i / 2.3, layer + 3, 64, 9) * 0.3) * H * (0.045 - layer * 0.016) * fade
        ctx.lineTo(x, yh - h)
      }
      ctx.lineTo(W * -0.4, yh + 1); ctx.closePath(); ctx.fill()
    }

    // Fields.
    for (const p of patches) {
      const d = p.z - cam
      if (d < 40 || d > 30000) continue
      const c = blend(blend(air.land, p.tone > 0.5 ? [170, 160, 110] : [24, 44, 36], Math.abs(p.tone - 0.5) * 0.5), air.land, dusk * 0.6)
      ctx.fillStyle = css(haze(c, d), 1 - step(16000, 30000, d))
      const a = at(p.x, p.z), b = at(p.x + p.w, p.z), c2 = at(p.x + p.w, p.z + p.d), e = at(p.x, p.z + p.d)
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.lineTo(c2[0], c2[1]); ctx.lineTo(e[0], e[1]); ctx.fill()
    }

    // The town and the lane: dark blocks, and their windows and lamps once it gets dark.
    const lamp = dusk * (0.55 + night * 0.45)
    for (const b of blocks) {
      const d = b.z - cam
      if (d < 3 || d > 30000) continue
      const [x, y, s] = at(b.x, b.z)
      const w = b.w * s, h = b.h * s
      if (x + w < 0 || x - w > W) continue
      if (w > 1.2 * scale) {
        ctx.fillStyle = css(haze(blend(air.land, [10, 14, 26], 0.6), d))
        ctx.fillRect(x - w / 2, y - h, w, h)
        ctx.beginPath(); ctx.moveTo(x - w * 0.56, y - h); ctx.lineTo(x, y - h - w * 0.3); ctx.lineTo(x + w * 0.56, y - h); ctx.fill()
      }
      if (lamp > 0.02) {
        const windows = 1 + Math.floor(hash(b.seed * 3 + 1) * 3)
        for (let i = 0; i < windows; i++) {
          if (hash(b.seed * 17 + i) > 0.62) continue
          const wx = x + (hash(b.seed * 5 + i) - 0.5) * w * 0.7, wy = y - h * (0.3 + hash(b.seed * 9 + i) * 0.5)
          const r = Math.max(0.9 * scale, 0.5 * s)
          ctx.fillStyle = css([255, 206, 140], lamp * (1 - step(12000, 30000, d)) * (0.6 + hash(b.seed + i) * 0.4))
          ctx.fillRect(wx - r, wy - r, r * 2, r * 2)
        }
      }
    }

    // The house at the end of the lane.
    const d = HOUSE.z - cam
    if (d > 0.4 && d < 4000) {
      const [x, y, s] = at(HOUSE.x, HOUSE.z)
      const w = HOUSE.wide * s
      if (w > 3 * scale) {
        const wall = blend(blend(air.land, [16, 22, 38], 0.7), air.shade, 0.18)
        // Trees beside and behind it.
        ctx.fillStyle = css(blend(wall, [4, 8, 14], 0.45))
        for (const [tx, tr, th] of [[-10.5, 2.6, 7.2], [-14.5, 2.1, 5], [9.6, 2.2, 9.4], [13.5, 3, 6.2]] as const) {
          ctx.beginPath()
          for (let i = 0; i < 7; i++) {
            const a = hash(i * 9 + tx * 31) * 6.28, r = tr * (0.45 + hash(i * 5 + tx * 17) * 0.4)
            ctx.moveTo(x + (tx + Math.cos(a) * tr * 0.55) * s + r * s, y - (th + Math.sin(a) * tr * 0.8) * s)
            ctx.arc(x + (tx + Math.cos(a) * tr * 0.55) * s, y - (th + Math.sin(a) * tr * 0.8) * s, r * s, 0, Math.PI * 2)
          }
          ctx.fill()
          ctx.fillRect(x + tx * s - 0.18 * s, y - th * s, 0.36 * s, th * s)
        }
        ctx.fillStyle = css(wall)
        ctx.beginPath()
        ctx.moveTo(x - w / 2, y); ctx.lineTo(x - w / 2, y - HOUSE.wall * s); ctx.lineTo(x - w * 0.56, y - HOUSE.wall * s)
        ctx.lineTo(x, y - HOUSE.peak * s); ctx.lineTo(x + w * 0.56, y - HOUSE.wall * s); ctx.lineTo(x + w / 2, y - HOUSE.wall * s); ctx.lineTo(x + w / 2, y)
        ctx.fill()
        ctx.fillRect(x + w * 0.24, y - (HOUSE.peak + 0.2) * s, 0.9 * s, 3 * s)
        // The roof, a shade lighter under the sky.
        ctx.fillStyle = css(blend(wall, air.mid, 0.16))
        ctx.beginPath(); ctx.moveTo(x - w * 0.56, y - HOUSE.wall * s); ctx.lineTo(x, y - HOUSE.peak * s); ctx.lineTo(x + w * 0.56, y - HOUSE.wall * s)
        ctx.lineTo(x + w * 0.5, y - HOUSE.wall * s); ctx.lineTo(x, y - (HOUSE.peak - 0.55) * s); ctx.lineTo(x - w * 0.5, y - HOUSE.wall * s); ctx.fill()
        // Dark windows and the door, and the one that is lit.
        ctx.fillStyle = css(blend(wall, [2, 4, 10], 0.5))
        ctx.fillRect(x - 3.9 * s, y - 2.4 * s, 1.3 * s, 1.5 * s)
        ctx.fillRect(x + 2.9 * s, y - 2.1 * s, 1.05 * s, 2.1 * s)
        ctx.fillRect(x - 0.6 * s, y - 6.3 * s, 1.2 * s, 1.1 * s)
        const lit = 0.35 + lamp * 0.65
        const wx = x + (WINDOW.x - WINDOW.w / 2) * s, wy = y - (WINDOW.y + WINDOW.h / 2) * s
        const spill = ctx.createRadialGradient(x, wy + WINDOW.h * s * 0.5, 0, x, wy + WINDOW.h * s * 0.5, 5.5 * s)
        spill.addColorStop(0, css([255, 196, 120], 0.3 * lit))
        spill.addColorStop(1, css([255, 196, 120], 0))
        ctx.fillStyle = spill
        ctx.fillRect(x - 6 * s, wy - 5 * s, 12 * s, 11 * s)
        const glass = ctx.createLinearGradient(0, wy, 0, wy + WINDOW.h * s)
        glass.addColorStop(0, css([255, 226, 170], lit))
        glass.addColorStop(1, css([246, 178, 104], lit))
        ctx.fillStyle = glass
        ctx.fillRect(wx, wy, WINDOW.w * s, WINDOW.h * s)
        // The bars of the window, until the camera is through it.
        ctx.fillStyle = css(wall, 1 - step(0.5, 0.9, w / W))
        ctx.fillRect(x - 0.035 * s, wy, 0.07 * s, WINDOW.h * s)
        ctx.fillRect(wx, wy + WINDOW.h * s * 0.46, WINDOW.w * s, 0.07 * s)
      }
    }
    void lowAir
  }

  resize()
  return { paint, resize }
}
