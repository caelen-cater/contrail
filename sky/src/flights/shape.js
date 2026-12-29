// The shape of the aircraft, worked out in code: an airliner of nobody's make, 61 m long, 62 m from tip to tip, with two
// engines. Metres; x to the right, y up, z towards the tail; the origin lies in the body, level with its middle.
// Every corner has a place, a normal, a kind of skin and two numbers that the paint is drawn by.
import { smooth, mix, clamp } from '../math.js'

export const SKIN = { body: 0, wing: 1, metal: 2, cowl: 3, dark: 4, fan: 5, hot: 6, fin: 7, spinner: 8, glass: 9 }
export const FLOATS = 9
export const NOSE = -28, TAIL = 33, R = 2.86
export const ENGINE = [9.6, -2.72, -7.9]                // the middle of the fan on the right

/** A smooth line through points of [x, ...values], without overshooting between them. */
function curve(points) {
  const n = points.length, k = points[0].length - 1, slopes = []
  for (let c = 1; c <= k; c++) {
    const d = [], m = []
    for (let i = 0; i < n - 1; i++) d.push((points[i + 1][c] - points[i][c]) / (points[i + 1][0] - points[i][0] || 1e-9))
    for (let i = 0; i < n; i++) m.push(i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : 2 * d[i - 1] * d[i] / (d[i - 1] + d[i]))
    slopes.push(m)
  }
  return x => {
    let i = 0
    while (i < n - 2 && x > points[i + 1][0]) i++
    const h = points[i + 1][0] - points[i][0] || 1e-9, t = clamp((x - points[i][0]) / h), t2 = t * t, t3 = t2 * t
    return slopes.map((m, c) => (2 * t3 - 3 * t2 + 1) * points[i][c + 1] + (t3 - 2 * t2 + t) * h * m[i] + (3 * t2 - 2 * t3) * points[i + 1][c + 1] + (t3 - t2) * h * m[i + 1])
  }
}

// ---- the body: how high its top is, how low its belly, how wide, by the metres from the nose
const nose = u => Math.pow(1 - Math.pow(1 - clamp(u), 2.15), 0.62)
function ring(s) {
  const tail = smooth(0, 1, (s - 37) / 27), end = Math.pow(clamp((s - 37) / 24), 1.45)
  const middle = -0.72 * Math.pow(1 - clamp(s / 8.5), 2.2), up = R * nose(s / 9.6), down = R * nose(s / 7.6), wide = R * nose(s / 8.2)
  const top = mix(middle + up, 2.2, end * 0.95 + 0.05 * tail), belly = mix(middle - down, 1.35, end), w = mix(wide, 0.38, Math.pow(clamp((s - 38) / 23), 1.55))
  return [top, belly, w]
}
function body(u, v) {
  // corners lie close together at the nose
  const s = u < 0.3 ? 9 * Math.pow(u / 0.3, 1.8) : u < 0.55 ? mix(9, 37, (u - 0.3) / 0.25) : mix(37, 61, (u - 0.55) / 0.45)
  const [top, belly, wide] = ring(Math.max(s, 0.0004)), a = v * 2 * Math.PI, y = Math.cos(a), at = (top + belly) / 2
  const x = Math.sin(a) * wide
  return [x, at + y * (y > 0 ? top - at : at - belly), NOSE + s, s, a * R]
}

// ---- wings: [how far out, leading edge, chord, thickness, twist], then where the spine runs
const plan = curve([[0, -9.9, 14.2, 0.135, 0.05], [2.9, -8, 12.2, 0.13, 0.045], [9.8, -3.3, 7.7, 0.112, 0.02], [19, 2.95, 5.05, 0.1, -0.005], [27.4, 8.75, 3.0, 0.095, -0.03], [29.4, 10.5, 2.45, 0.09, -0.03], [31.4, 12.9, 1.55, 0.085, -0.02], [32.9, 15.2, 0.62, 0.08, -0.02]])
const LONG = 32.9
export function spine(l) {
  // the last metres turn upwards into the winglet
  const e = Math.max(0, l - 27.6), turn = 1.02 * smooth(0, 4.2, e), x = Math.min(l, 27.6) + (e > 0 ? e - 0.42 * e * smooth(0, 5.4, e) : 0)
  const y = -1.62 + 0.085 * Math.max(0, x - 2.9) + 2.1 * Math.pow(clamp(x / 29), 2.3) + (e > 0 ? 2.35 * smooth(0, 6.2, e) : 0)
  return [x, y, turn]
}
/** Where the skin is at a share of the chord, on top (side 1) or below (side -1): height over the chord line, in chords. */
function aerofoil(x, thick, side) {
  const t = 5 * thick * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x * x * x - 0.1036 * x * x * x * x), camber = 0.045 * x * x * (1 - x) * 2.2 + 0.006 * Math.sin(Math.PI * x)
  return camber + side * (t + 0.0012)
}
function onWing(l, round, side = 0) {
  const [front, chord, thick, twist] = plan(l), [x, y, turn] = spine(l), before = spine(Math.max(l - 0.05, 0)), after = spine(Math.min(l + 0.05, LONG))
  const slope = Math.atan2(after[1] - before[1], after[0] - before[0])
  const part = side || (round < 0.5 ? 1 : -1), c = side ? round : (1 + Math.cos(round * 2 * Math.PI)) / 2, h = aerofoil(clamp(c), thick, part) * chord
  const up = h + (0.4 - c) * chord * twist
  return [x - Math.sin(slope) * up, y + Math.cos(slope) * up, front + c * chord, l, c * part]
}
const tail = curve([[0, 20.6, 6.9, 0.1], [1, 21.3, 6.4, 0.1], [9.2, 27.9, 2.5, 0.09], [9.9, 28.9, 1.5, 0.08]])
function onTail(l, round) {
  const [front, chord, thick] = tail(l), c = (1 + Math.cos(round * 2 * Math.PI)) / 2, side = round < 0.5 ? 1 : -1, h = side * (5 * thick * (0.2969 * Math.sqrt(c) - 0.126 * c - 0.3516 * c * c + 0.2843 * c ** 3 - 0.1036 * c ** 4) + 0.001) * chord
  return [l - 0.12 * h, 1.35 + 0.125 * l + h, front + c * chord, l, c * side + 20]
}
// the fin, with the fillet that runs into the back of the body
const fin = curve([[0, 15.4, 13.2, 0.075], [0.9, 18.6, 10.2, 0.09], [2, 20.4, 8.7, 0.1], [9.6, 27.0, 3.7, 0.095], [10.35, 28.15, 2.35, 0.08]])
function onFin(h, round) {
  const [front, chord, thick] = fin(h), c = (1 + Math.cos(round * 2 * Math.PI)) / 2, side = round < 0.5 ? 1 : -1
  return [side * (5 * thick * (0.2969 * Math.sqrt(c) - 0.126 * c - 0.3516 * c * c + 0.2843 * c ** 3 - 0.1036 * c ** 4) + 0.001) * chord, 1.9 + h, front + c * chord, front + c * chord, 1.9 + h]
}

// ---- engines, turned on a lathe: [z, radius] along the skin
const lathe = (points, n) => {
  let at = 0; const list = points.map((p, i) => { if (i) at += Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]); return [at, ...p] }), along = curve(list)
  return u => along(u * at)
}
const cowl = lathe([[-3.55, 1.4], [-4.3, 1.55], [-5.4, 1.72], [-6.8, 1.82], [-8.1, 1.83], [-9.0, 1.755]])
const lip = lathe([[-9.0, 1.755], [-9.38, 1.68], [-9.58, 1.58], [-9.62, 1.5], [-9.54, 1.42], [-9.3, 1.36], [-8.95, 1.34]])
const duct = lathe([[-8.95, 1.34], [-8.4, 1.38], [-7.9, 1.43]])
const inner = lathe([[-5.6, 1.18], [-4.4, 1.3], [-3.56, 1.375], [-3.55, 1.4]])
const core = lathe([[-5.6, 1.06], [-4.4, 1.02], [-3.4, 0.86], [-2.55, 0.64], [-2.53, 0.6], [-2.9, 0.58], [-3.3, 0.58]])
const plug = lathe([[-3.3, 0.44], [-2.7, 0.4], [-2.1, 0.22], [-1.62, 0.03], [-1.6, 0.001]])
const cone = lathe([[-7.9, 0.44], [-8.25, 0.36], [-8.62, 0.18], [-8.74, 0.05], [-8.75, 0.001]])

/** Builds the aircraft, a sheet at a time, and gives it at the end. `detail` 1 for close by; 0.4 and 0.16 for further off. */
export function* build(detail = 1) {
  const corners = [], faces = [], sheets = [], sheet = (...it) => sheets.push(it)
  /** A curved sheet: `at(u, v)` gives [x, y, z, ...paint]. Normals come from its neighbours on the sheet. */
  const make = (at, nu, nv, skin, { around = false, flip = false, least = 3, us = null } = {}) => {
    nu = Math.max(least, Math.round(nu * detail)); nv = Math.max(least + 1, Math.round(nv * detail))
    const first = corners.length / FLOATS, e = 1e-3
    for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) {
      const u = us ? us(i / nu) : i / nu, v = j / nv, p = at(u, v), k = Math.min(Math.max(u, e), 1 - e)
      const a = at(k - e, v), b = at(k + e, v), c = at(k, around ? v - e : Math.max(v - e, 0)), d = at(k, around ? v + e : Math.min(v + e, 1))
      const s = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], t = [d[0] - c[0], d[1] - c[1], d[2] - c[2]]
      let n = [s[1] * t[2] - s[2] * t[1], s[2] * t[0] - s[0] * t[2], s[0] * t[1] - s[1] * t[0]]
      const l = Math.hypot(...n) * (flip ? -1 : 1) || 1
      n = n.map(x => x / l)
      corners.push(p[0], p[1], p[2], n[0], n[1], n[2], skin, p[3] ?? u, p[4] ?? v)
    }
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const a = first + i * (nv + 1) + j, b = a + nv + 1
      if (flip) faces.push(a, a + 1, b, b, a + 1, b + 1); else faces.push(a, b, a + 1, a + 1, b, b + 1)
    }
  }
  const both = side => { side(1); side(-1) }

  sheet(body, 110, 88, SKIN.body, { around: true, least: 10 })
  // the end of the body, with the small engine's pipe
  sheet((u, v) => { const [top, belly, w] = ring(61), a = v * 2 * Math.PI, m = (top + belly) / 2; return [Math.sin(a) * w * (1 - u), m + Math.cos(a) * (top - belly) / 2 * (1 - u), TAIL - 0.25 * u] }, 3, 24, SKIN.dark, { around: true, least: 2 })
  // where the wings meet the body
  sheet((u, v) => {
    const s = u * 2 - 1, a = v * 2 * Math.PI, k = Math.pow(1 - Math.pow(Math.abs(s), 2.6), 0.62), x = Math.sin(a), y = Math.cos(a)
    return [Math.sign(x) * Math.pow(Math.abs(x), 0.8) * 3.42 * Math.max(k, 0.001), -1.55 + (y > 0 ? 1.05 : 1.72) * Math.sign(y) * Math.pow(Math.abs(y), 0.85) * Math.max(k, 0.001), -1.6 + s * 10.4, 100, 0]
  }, 40, 48, SKIN.body, { around: true, least: 6 })
  both(side => {
    const mirror = at => (u, v) => { const p = at(u, v); p[0] *= side; return p }
    sheet(mirror((u, v) => onWing(u * LONG, v)), 74, 52, SKIN.wing, { around: true, flip: side < 0, least: 8, us: u => u < 0.72 ? u / 0.72 * 0.83 : 0.83 + (u - 0.72) / 0.28 * 0.17 })
    sheet(mirror((u, v) => { const p = onWing(LONG, v), m = onWing(LONG, 0.25); return [mix(p[0], m[0], u), mix(p[1], m[1], u), mix(p[2], m[2] + 0.2, u), LONG, 0.5] }), 2, 24, SKIN.wing, { around: true, flip: side < 0, least: 2 })
    sheet(mirror((u, v) => onTail(u * 9.9, v)), 22, 36, SKIN.wing, { around: true, flip: side < 0, least: 5 })
    const turned = line => mirror((u, v) => { const [z, r] = line(u), a = v * 2 * Math.PI; return [ENGINE[0] + Math.sin(a) * r, ENGINE[1] + Math.cos(a) * r, z, z, r] })
    const o = { around: true, flip: side < 0, least: 4 }, f = { ...o, flip: side > 0 }
    sheet(turned(cowl), 22, 64, SKIN.cowl, f); sheet(turned(lip), 18, 64, SKIN.metal, f); sheet(turned(duct), 5, 56, SKIN.dark, f)
    sheet(turned(inner), 8, 56, SKIN.dark, f); sheet(turned(core), 18, 48, SKIN.hot, o); sheet(turned(plug), 12, 36, SKIN.hot, o); sheet(turned(cone), 10, 36, SKIN.spinner, f)
    sheet(turned(lathe([[-7.9, 0.44], [-7.9, 1.43]])), 5, 64, SKIN.fan, o)
    sheet(turned(lathe([[-5.55, 1.2], [-5.55, 1.04]])), 2, 40, SKIN.dark, { ...o, least: 2 })
    sheet(turned(lathe([[-3.2, 0.6], [-3.2, 0.42]])), 2, 40, SKIN.dark, { ...o, least: 2 })
    // the pylon that carries the engine
    const roof = curve([[-8.0, -0.93], [-6.4, -0.8], [-4.4, -0.66], [-3.0, -0.62], [0, -0.95], [2.6, -1.0]]), floor = curve([[-8.0, -1.1], [-5, -1.35], [-3.6, -1.55], [-2.2, -1.75], [0, -1.35], [2.6, -1.06]])
    sheet(mirror((u, v) => {
      const z = mix(-8.0, 2.6, u), a = v * 2 * Math.PI, w = 0.24 * Math.pow(Math.sin(Math.PI * clamp(u * 0.93 + 0.035)), 0.6), [t] = roof(z), [b] = floor(z), y = Math.cos(a)
      return [ENGINE[0] + Math.sin(a) * w, mix(b, t, 0.5 + 0.5 * Math.sign(y) * Math.pow(Math.abs(y), 0.6)), z, 0, 0]
    }), 26, 20, SKIN.cowl, { around: true, flip: side < 0, least: 5 })
    // the fairings over the tracks of the flaps
    for (const [l, long, fat] of [[6.4, 4.6, 0.36], [13.6, 4.1, 0.3], [18.3, 3.5, 0.26], [22.9, 2.9, 0.22]]) {
      const [front, chord] = plan(l), end = front + chord, under = onWing(l, 0.72, -1)
      sheet(mirror((u, v) => {
        const a = v * 2 * Math.PI, k = Math.pow(Math.sin(Math.PI * Math.pow(u, 0.8)), 0.75), z = end - long * 0.74 + long * u
        return [under[0] + Math.sin(a) * fat * k, under[1] - 0.12 + Math.cos(a) * fat * 1.35 * k - 0.1 * u, z, 0, 0]
      }), 18, 18, SKIN.cowl, { around: true, flip: side < 0, least: 4 })
    }
  })
  sheet((u, v) => onFin(u * 10.35, v), 34, 44, SKIN.fin, { around: true, flip: true, least: 6 })
  sheet((u, v) => { const p = onFin(10.35, v); return [p[0] * (1 - u), p[1] + 0.05 * u, mix(p[2], 29.2, u), p[3], p[4]] }, 2, 20, SKIN.fin, { around: true, flip: true, least: 2 })
  for (const it of sheets) { make(...it); yield }
  return { corners: new Float32Array(corners), faces: new Uint32Array(faces) }
}

/** Where the lights are: port, starboard, the tail, and the two beacons. */
export const LIGHTS = (() => {
  const tip = onWing(28.6, 0.02, 1)
  return { port: [-tip[0], tip[1], tip[2]], starboard: [tip[0], tip[1], tip[2]], tail: [0, 1.75, TAIL + 0.05], above: [0, R + 0.12, 0.5], below: [0, -3.4, -1.5] }
})()
