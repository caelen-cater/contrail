// The house at which the flight ends: white render and slate, a wing of stone, and behind one large window a room with
// its lamps lit and a display on the wall. The room's light is worked out once, for every corner of every surface.
import { Shape, STUFF } from './solid.js'
import { texture } from '../../gl.js'
import { dice } from '../make/noise.js'

const WHITE = [0.66, 0.65, 0.62], SLATE = [0.075, 0.08, 0.09], STONE = [0.25, 0.225, 0.19], LARCH = [0.30, 0.215, 0.14], DARK = [0.022, 0.024, 0.027], PAVE = [0.25, 0.235, 0.21], OAK = [0.40, 0.27, 0.155]
const WARM = [1, 0.62, 0.32], IN = 0.5

/** The lamps of the room: place, strength, colour. */
const LAMPS = [[-2.75, 2.12, -0.75, 1.9, WARM], [2.35, 2.05, 2.5, 1.5, WARM], [0, 2.0, -1.2, 0.55, [0.55, 0.78, 1]], [-1.6, 3.1, 3.2, 0.5, WARM], [1.4, 3.1, -0.4, 0.6, WARM]]

class Room extends Shape {
  constructor() { super(); this.blocks = [] }
  block(x, y, z, w, h, d, colour, stuff = 0) { this.blocks.push([x - w / 2, y, z - d / 2, x + w / 2, y + h, z + d / 2]); this.later ??= []; this.later.push([x, y, z, w, h, d, colour, stuff]); return this }
  free(a, b) { // is nothing between two places?
    for (const [x0, y0, z0, x1, y1, z1] of this.blocks) {
      let t0 = 0.02, t1 = 0.98
      for (const [p, q, l, h] of [[a[0], b[0], x0, x1], [a[1], b[1], y0, y1], [a[2], b[2], z0, z1]]) { const d = q - p; if (Math.abs(d) < 1e-6) { if (p < l || p > h) { t1 = -1; break } continue } const u = (l - p) / d, v = (h - p) / d; t0 = Math.max(t0, Math.min(u, v)); t1 = Math.min(t1, Math.max(u, v)) }
      if (t0 < t1) return false
    }
    return true
  }
  light(p, n) {
    const q = p.map((v, i) => v + n[i] * 0.02), sum = [0.10, 0.075, 0.05]; let open = 0
    for (let i = 0; i < 14; i++) { const y = 1 - (i + 0.5) / 7, r = Math.sqrt(1 - y * y), a = i * 2.39996, d = [Math.cos(a) * r, y, Math.sin(a) * r], s = d[0] * n[0] + d[1] * n[1] + d[2] * n[2], v = s < 0 ? d.map(e => -e) : d; if (this.free(q, q.map((e, k) => e + v[k] * 0.9))) open++ }
    for (const [i, c] of [0.42, 0.29, 0.17].entries()) sum[i] += c * (open / 14) ** 1.3
    for (const [x, y, z, strong, colour] of LAMPS) {
      const d = [x - q[0], y - q[1], z - q[2]], l = d[0] ** 2 + d[1] ** 2 + d[2] ** 2, c = (d[0] * n[0] + d[1] * n[1] + d[2] * n[2]) / Math.sqrt(l)
      if (c > 0 && this.free(q, [x, y, z])) for (let k = 0; k < 3; k++) sum[k] += strong * colour[k] * c / (l + 0.35)
    }
    return sum
  }
  /** Four corners, cut into pieces of about 35 cm, each corner with its light. */
  lit(a, b, c, d, colour, stuff = 0) {
    const u = b.map((v, i) => v - a[i]), w = d.map((v, i) => v - a[i]), n0 = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n0), n = n0.map(v => v / l), nu = Math.max(1, Math.round(Math.hypot(...u) / 0.35)), nw = Math.max(1, Math.round(Math.hypot(...w) / 0.35)), at = (i, j) => a.map((v, k) => v + u[k] * i / nu + w[k] * j / nw), lights = []
    for (let j = 0; j <= nw; j++) for (let i = 0; i <= nu; i++) lights.push(this.light(at(i, j), n).map((v, k) => v * colour[k]))
    const [cs, sn] = this.turn, [mx, my, mz] = this.move
    for (let j = 0; j < nw; j++) for (let i = 0; i < nu; i++) for (const [p, q] of [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]]) { const e = at(i + p, j + q), t = lights[(j + q) * (nu + 1) + i + p], uv = Math.abs(n[1]) > 0.9 ? [e[2], e[0]] : [Math.abs(n[0]) > Math.abs(n[2]) ? e[2] : e[0], e[1]]; this.data.push(e[0] * cs + e[2] * sn + mx, e[1] + my, -e[0] * sn + e[2] * cs + mz, n[0] * cs + n[2] * sn, n[1], -n[0] * sn + n[2] * cs, ...uv, ...t, stuff + IN) }
    return this
  }
  finish() {
    for (const [x, y, z, w, h, d, colour, stuff] of this.later ?? []) {
      const a = x - w / 2, b = x + w / 2, c = z - d / 2, e = z + d / 2, t = y + h
      this.lit([a, y, e], [b, y, e], [b, t, e], [a, t, e], colour, stuff).lit([b, y, c], [a, y, c], [a, t, c], [b, t, c], colour, stuff).lit([b, y, e], [b, y, c], [b, t, c], [b, t, e], colour, stuff).lit([a, y, c], [a, y, e], [a, t, e], [a, t, c], colour, stuff).lit([a, t, e], [b, t, e], [b, t, c], [a, t, c], colour, stuff)
    }
    return this
  }
}

/** The triangles of the house, of its room and of the pane. Slow (the room's light), so the worker does it. */
export function homeShapes(home) {
  const yaw = home.yaw, c = Math.cos(yaw), q = Math.sin(yaw), s = new Shape().at(0, 0, 0, yaw), roll = dice(77)
  const shift = (x, z) => [x * c + z * q, 0, -x * q + z * c]
  // The main house stands with its gable to the bay
  const F = 5, B = -7, W = 4, E = 3.75, T = 7.15, O = 2.95, y0 = 0.42, y1 = 3.12
  s.quad([W, -2, F], [W, -2, B], [W, E, B], [W, E, F], WHITE, STUFF.render).quad([-W, -2, B], [-W, -2, F], [-W, E, F], [-W, E, B], WHITE, STUFF.render).face([[W, -2, B], [-W, -2, B], [-W, E, B], [0, T, B], [W, E, B]], WHITE, STUFF.render)
  s.quad([-W, -2, F], [-O, -2, F], [-O, E, F], [-W, E, F], WHITE, STUFF.render).quad([O, -2, F], [W, -2, F], [W, E, F], [O, E, F], WHITE, STUFF.render).quad([-O, -2, F], [O, -2, F], [O, y0, F], [-O, y0, F], WHITE, STUFF.render).quad([-O, y1, F], [O, y1, F], [O, E, F], [-O, E, F], WHITE, STUFF.render)
  s.face([[-W, E, F], [W, E, F], [0, T, F]], LARCH, STUFF.wood).box(0, E - 0.06, F + 0.02, 2 * W + 0.1, 0.1, 0.1, SLATE)
  // Its roof, thick enough to have an edge
  s.move = shift(0, (F + B) / 2); s.turn = [Math.cos(yaw + Math.PI / 2), Math.sin(yaw + Math.PI / 2)]
  s.roof(0, E, 0, F - B, T - E, 2 * W, 0.32, SLATE, null)
  s.at(0, 0, 0, yaw)
  for (const side of [1, -1]) for (const z of [F + 0.34, B - 0.34]) { const a = [side * (W + 0.32), E - 0.32 * (T - E) / W, z], b = [0, T, z], d = 0.2; s.face(side * (z > 0 ? 1 : -1) > 0 ? [[a[0], a[1] - d, z], a, b, [b[0], b[1] - d, z]] : [[b[0], b[1] - d, z], b, a, [a[0], a[1] - d, z]], [0.05, 0.053, 0.06], 0) }
  s.box(0, T - 0.05, (F + B) / 2, 0.26, 0.09, F - B + 0.7, SLATE)
  // The window: dark frames and a deep reveal
  const g = F - 0.22
  s.quad([-O, y0, F], [O, y0, F], [O, y0, g], [-O, y0, g], PAVE, STUFF.stone).quad([-O, y1, g], [O, y1, g], [O, y1, F], [-O, y1, F], WHITE, 3).quad([-O, y0, F], [-O, y0, g], [-O, y1, g], [-O, y1, F], WHITE, 3).quad([O, y0, g], [O, y0, F], [O, y1, F], [O, y1, g], WHITE, 3)
  for (const x of [-O + 0.04, -0.99, 0.99, O - 0.04]) s.box(x, y0, g, 0.075, y1 - y0, 0.09, DARK, STUFF.metal)
  for (const y of [y0, y1 - 0.08]) s.box(0, y, g, 2 * O, 0.08, 0.09, DARK, STUFF.metal)
  // The wing, lower and of stone
  const wx = 8.2, wz = -3.6, ww = 8.6, wd = 5.2
  s.box(wx, -2, wz, ww, 5.05, wd, STONE, STUFF.stone); s.move = shift(wx, wz); s.roof(0, 3.05, 0, ww, 2.5, wd, 0.26, SLATE, STONE); s.at(0, 0, 0, yaw)
  s.box(wx + ww / 2 - 0.5, 3.4, wz, 0.95, 3.1, 1.15, STONE, STUFF.stone).box(wx + ww / 2 - 0.5, 6.5, wz, 1.1, 0.14, 1.3, STONE, STUFF.stone).round(wx + ww / 2 - 0.5, 6.6, wz, 0.17, 0.15, 0.45, 8, [0.26, 0.13, 0.08])
  for (const [x, w, on] of [[7.4, 1.5, 0.16], [10.2, 1.1, 0]]) { const z = wz + wd / 2; s.box(x, 0.95, z, w + 0.24, 1.42, 0.07, [0.5, 0.49, 0.46], 3).box(x, 1.05, z + 0.02, w, 1.2, 0.08, on ? [1, 0.64, 0.33] : [0.02, 0.022, 0.026], on ? STUFF.light : STUFF.glass, on).box(x, 1.05, z + 0.03, 0.05, 1.2, 0.09, DARK).box(x, 1.68, z + 0.03, w, 0.05, 0.09, DARK) }
  s.box(4.95, -0.4, wz + wd / 2 + 0.02, 1.1, 2.65, 0.08, [0.03, 0.06, 0.055], STUFF.wood).box(4.95, 2.6, wz + wd / 2 + 0.1, 0.16, 0.24, 0.16, [1, 0.72, 0.42], STUFF.light, 0.35)
  // In front of it: a terrace, a low wall, steps, a bench and pots
  s.box(0.4, -1.6, 8, 10.6, 1.72, 6, PAVE, STUFF.paving).box(0.4, -1.8, 11.4, 4, 1.72, 0.9, PAVE, STUFF.paving)
  for (const [x, w] of [[-3.25, 3.3], [4.05, 3.3]]) s.box(x, -1.8, 10.85, w, 2.42, 0.42, STONE, STUFF.stone).box(x, 0.62, 10.85, w + 0.1, 0.09, 0.52, PAVE, STUFF.paving)
  s.box(-4.75, -1.8, 8.3, 0.42, 2.42, 5.5, STONE, STUFF.stone).box(5.55, -1.8, 8.3, 0.42, 2.42, 5.5, STONE, STUFF.stone)
  s.box(-3.2, 0.42, 9.6, 1.9, 0.07, 0.5, LARCH, 5).box(-3.95, 0.12, 9.6, 0.08, 0.3, 0.44, DARK).box(-2.45, 0.12, 9.6, 0.08, 0.3, 0.44, DARK)
  for (const [x, z, r] of [[3.9, 5.9, 0.34], [4.6, 6.5, 0.26], [-4, 5.8, 0.3]]) {
    s.round(x, 0.12, z, r * 0.8, r, r * 1.5, 10, [0.22, 0.11, 0.07])
    for (let i = 0; i < 26; i++) { const a = roll() * 6.283, b = roll(), p = [x + Math.cos(a) * r * 0.9 * b, 0.12 + r * 1.5, z + Math.sin(a) * r * 0.9 * b], h = r * (1 + 1.5 * roll()), o = 0.06; s.face([[p[0] - o, p[1], p[2]], [p[0] + o, p[1], p[2]], [p[0] + Math.cos(a) * r * 0.9, p[1] + h, p[2] + Math.sin(a) * r * 0.9]], [0.05, 0.09, 0.03], 8) }
  }

  // The room
  const r = new Room().at(0, 0, 0, yaw), X = 3.72, Z0 = -1.85, Z1 = F - 0.3, H0 = 0.46, H1 = 3.2, PLASTER = [0.62, 0.58, 0.51]
  r.block(0, H0 + 0.30, 1.75, 2.7, 0.52, 0.24, [0.055, 0.085, 0.095], STUFF.cloth).block(0, H0 + 0.1, 1.2, 2.7, 0.34, 0.9, [0.06, 0.09, 0.10], STUFF.cloth).block(-1.42, H0 + 0.1, 1.3, 0.2, 0.56, 1.1, [0.055, 0.085, 0.095], STUFF.cloth).block(1.42, H0 + 0.1, 1.3, 0.2, 0.56, 1.1, [0.055, 0.085, 0.095], STUFF.cloth)
  r.block(-0.75, H0 + 0.78, 1.62, 0.52, 0.18, 0.16, [0.42, 0.24, 0.09]).block(0.1, H0, -0.1, 1.1, 0.36, 0.62, OAK, STUFF.wood).block(0, H0 + 0.12, -1.58, 2.7, 0.42, 0.44, OAK, STUFF.wood)
  r.block(2.35, H0 + 0.7, 2.5, 1.25, 0.05, 1.25, OAK, STUFF.wood).block(2.35, H0, 2.5, 0.12, 0.7, 0.12, DARK)
  for (const [x, z] of [[1.4, 2.5], [2.35, 3.45], [3.25, 2.5]]) r.block(x, H0 + 0.42, z, 0.42, 0.05, 0.42, LARCH, STUFF.wood).block(x + (x < 2 ? -0.2 : x > 3 ? 0.2 : 0), H0 + 0.47, z + (z > 3 ? 0.2 : 0), z > 3 ? 0.42 : 0.04, 0.42, z > 3 ? 0.04 : 0.42, LARCH, STUFF.wood)
  r.block(3.52, H0, -0.6, 0.34, 2.15, 2, [0.46, 0.42, 0.36], 3)
  r.block(-2.75, H0, -0.75, 0.3, 0.03, 0.3, DARK).block(-2.75, H0, -0.75, 0.03, 1.5, 0.03, DARK)
  r.lit([-X, H0, Z1], [X, H0, Z1], [X, H0, Z0], [-X, H0, Z0], [0.42, 0.29, 0.17], STUFF.floor).lit([-X, H1, Z0], [X, H1, Z0], [X, H1, Z1], [-X, H1, Z1], [0.7, 0.68, 0.64])
  r.lit([-X, H0, Z0], [X, H0, Z0], [X, H1, Z0], [-X, H1, Z0], PLASTER, 3).lit([-X, H0, Z1], [-X, H0, Z0], [-X, H1, Z0], [-X, H1, Z1], PLASTER, 3).lit([X, H0, Z0], [X, H0, Z1], [X, H1, Z1], [X, H1, Z0], PLASTER, 3)
  r.lit([-1.7, H0 + 0.012, 1], [1.7, H0 + 0.012, 1], [1.7, H0 + 0.012, -1.1], [-1.7, H0 + 0.012, -1.1], [0.50, 0.44, 0.35], STUFF.cloth)
  for (let shelf = 0; shelf < 5; shelf++) for (let z = -1.52; z < 0.3;) { const w = 0.03 + 0.05 * roll(), h = 0.24 + 0.1 * roll(), y = H0 + 0.08 + shelf * 0.41, k = roll(); if (roll() < 0.8) r.lit([3.33, y, z + w], [3.33, y, z], [3.33, y + h, z], [3.33, y + h, z + w], k < 0.3 ? [0.4, 0.36, 0.3] : k < 0.55 ? [0.06, 0.14, 0.17] : k < 0.75 ? [0.32, 0.1, 0.06] : k < 0.9 ? [0.05, 0.06, 0.08] : [0.42, 0.28, 0.08]); z += w + 0.004 }
  for (const [z, w, y, h, tone] of [[1.2, 1, 1.35, 1.3, [0.10, 0.2, 0.22]], [2.6, 0.7, 1.5, 0.9, [0.42, 0.3, 0.16]]]) r.lit([-X + 0.03, H0 + y - 0.4, z + w / 2 + 0.04], [-X + 0.03, H0 + y - 0.4, z - w / 2 - 0.04], [-X + 0.03, H0 + y - 0.32 + h, z - w / 2 - 0.04], [-X + 0.03, H0 + y - 0.32 + h, z + w / 2 + 0.04], [0.55, 0.53, 0.49]).lit([-X + 0.04, H0 + y - 0.36, z + w / 2], [-X + 0.04, H0 + y - 0.36, z - w / 2], [-X + 0.04, H0 + y - 0.36 + h, z - w / 2], [-X + 0.04, H0 + y - 0.36 + h, z + w / 2], tone)
  for (let i = 0; i < 60; i++) { const a = roll() * 6.283, l = 0.35 + 0.35 * roll(), p = [2.7, H0 + 0.45 + 0.5 * roll(), -1.35], t = [p[0] + Math.cos(a) * l, p[1] + 0.35 + 0.4 * roll(), p[2] + Math.sin(a) * l * 0.7], o = 0.07; r.lit([p[0], p[1], p[2]], [(p[0] + t[0]) / 2 + o, (p[1] + t[1]) / 2 + 0.05, (p[2] + t[2]) / 2], [t[0], t[1], t[2]], [(p[0] + t[0]) / 2 - o, (p[1] + t[1]) / 2 + 0.05, (p[2] + t[2]) / 2], [0.07, 0.16, 0.05]) }
  r.finish()
  r.round(-2.75, H0 + 1.48, -0.75, 0.26, 0.17, 0.34, 14, [1, 0.70, 0.40], STUFF.light, 0.30).round(2.35, H0 + 1.52, 2.5, 0.24, 0.05, 0.2, 14, [1, 0.74, 0.46], STUFF.light, 0.35)
  // The display
  const dy = H0 + 0.98, dw = 0.98, dh = 1.10
  r.box(0, dy - 0.02, Z0 + 0.04, 2 * dw + 0.05, dh + 0.045, 0.06, DARK, 0, IN).quad([-dw, dy, Z0 + 0.075], [dw, dy, Z0 + 0.075], [dw, dy + dh, Z0 + 0.075], [-dw, dy + dh, Z0 + 0.075], [1, 1, 1], STUFF.picture)
  const pane = new Shape().at(0, 0, 0, yaw); pane.quad([-O, y0, g + 0.02], [O, y0, g + 0.02], [O, y1, g + 0.02], [-O, y1, g + 0.02], [0, 0, 0], STUFF.glass, 0.9)
  const m = shift(0, F), done = shape => new Float32Array(shape.data)
  return { house: done(s), room: done(r), pane: done(pane), window: [home.x + m[0], home.y + (y0 + y1) / 2, home.z + m[2], O], look: [q, 0, c] }
}

export function addHome(solid, home, shapes) {
  const anchor = [home.x, home.y, home.z]
  solid.add(shapes.house, anchor, 5000); solid.add(shapes.room, anchor, 1500, { inside: true }); solid.add(shapes.pane, anchor, 1500, { clear: true })
  return { window: shapes.window, look: shapes.look }
}

/** What the display shows when nobody gives it a picture: a clear evening sky and three trails. */
export function eveningPicture(gl) {
  const w = 256, h = 144, data = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = y / h, u = x / w; let c = [30 + 200 * v ** 2.4, 74 + 118 * v ** 1.6, 142 + 26 * v]
    for (const [k, off] of [[0, 0.16], [1, 0.30], [2, 0.45]]) { const d = Math.abs(v - off - 0.42 * (1 - u) * 0.7 + 0.04 * k), end = 0.86 - 0.16 * k, a = Math.max(0, 1 - d / (0.006 + 0.022 * (end - u))) * (u < end ? Math.min(1, u * 3) : 0) * 0.85; c = c.map((q, i) => q + (([255, 250, 240])[i] - q) * a) }
    for (let i = 0; i < 3; i++) data[(y * w + x) * 4 + i] = c[i]; data[(y * w + x) * 4 + 3] = 255
  }
  const t = texture(gl, { width: w, height: h, format: 'srgb8', data, levels: true }); t.mips(); return t
}
