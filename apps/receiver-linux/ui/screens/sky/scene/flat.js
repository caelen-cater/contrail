// The sky on a plain canvas, for a display with no WebGL: the same day, the same sun and moon, the same aircraft and
// trails, with clouds made of soft puffs instead of noise. It is a still picture that the scene paints again now and
// then. Adapted from the stand-in sky of Tefren.
import { clamp, dice, mix, smooth } from './almanac.js'
import { layerSpot, spot } from './camera.js'

const ink = (c, a = 1) => `rgba(${c.map(v => Math.round(clamp(v) * 255)).join(',')},${a})`
const blend = (a, b, t) => a.map((v, i) => mix(v, b[i], t))
/** Where a point of a layer overhead (across, away) lands in the picture, in pixels, and how near it is. */
function seen([x, z], w, h) {
  const place = layerSpot([x, z], w / h)
  return place && { x: place[0] * w, y: place[1] * h, near: 1 / Math.hypot(x, z, 1) }
}

let grain = null
/** A little noise over the whole picture: a smooth sky on eight bits shows stripes without it. */
function dither(pen, w, h) {
  if (!grain) {
    grain = document.createElement('canvas'); grain.width = grain.height = 128
    const g = grain.getContext('2d'), data = g.createImageData(128, 128), roll = dice(5)
    for (let i = 0; i < data.data.length; i += 4) { const v = roll() * 255; data.data[i] = data.data[i + 1] = data.data[i + 2] = v; data.data[i + 3] = 255 }
    g.putImageData(data, 0, 0)
  }
  pen.globalAlpha = 0.022; pen.fillStyle = pen.createPattern(grain, 'repeat'); pen.fillRect(0, 0, w, h); pen.globalAlpha = 1
}

/** One heap cloud, lit from above and shaded below, to be used at many sizes. */
function puff(roll, lit, shade) {
  const W = 320, H = 180, canvas = document.createElement('canvas'), pen = canvas.getContext('2d'), n = 6 + Math.floor(roll() * 4)
  canvas.width = W; canvas.height = H
  for (let i = 0; i < n + 4; i++) {
    const u = (i + 0.5) / n, up = Math.sin(clamp(u) * Math.PI)
    const [x, y, r] = i < n ? [(0.16 + u * 0.68 + (roll() - 0.5) * 0.06) * W, (0.68 - up * (0.14 + roll() * 0.18)) * H, (0.11 + up * 0.09 + roll() * 0.05) * W] : [(0.24 + (i - n) * 0.17) * W, 0.72 * H, 0.14 * W]
    const g = pen.createRadialGradient(x, y, 0, x, y, r)
    g.addColorStop(0, ink(lit, 0.95)); g.addColorStop(0.55, ink(lit, 0.6)); g.addColorStop(1, ink(lit, 0))
    pen.fillStyle = g; pen.beginPath(); pen.arc(x, y, r, 0, 7); pen.fill()
  }
  pen.globalCompositeOperation = 'source-atop'
  const under = pen.createLinearGradient(0, H * 0.3, 0, H); under.addColorStop(0, ink(shade, 0)); under.addColorStop(1, ink(shade, 0.9))
  pen.fillStyle = under; pen.fillRect(0, 0, W, H)
  pen.globalCompositeOperation = 'destination-out'
  const base = pen.createLinearGradient(0, H * 0.72, 0, H); base.addColorStop(0, 'rgba(0,0,0,0)'); base.addColorStop(1, 'rgba(0,0,0,1)')
  pen.fillStyle = base; pen.fillRect(0, 0, W, H)
  return canvas
}

/**
 * @param pen a 2D context of w by h pixels
 * @param sky from almanac.js, colours from palette.js, values what the scene worked out for the shader
 * @param drawn the trails and aircraft, from ribbons.js, laid out for a picture of w by h
 * @param shift how far the wind has carried the clouds, across and away
 */
export function paintFlat(pen, w, h, sky, colours, values, drawn, shift) {
  const c = colours, aspect = w / h, horizon = spot([0, 0, 1], aspect)[1] * h, unit = h / 720
  // the air: the five colours of the palette sit where the shader puts them
  const air = pen.createLinearGradient(0, 0, 0, horizon)
  ;[[0, 4], [0.38, 3], [0.64, 2], [0.87, 1], [1, 0]].forEach(([at, i]) => air.addColorStop(at, ink(c.sky[i])))
  pen.globalAlpha = 1; pen.globalCompositeOperation = 'source-over'
  pen.fillStyle = air; pen.fillRect(0, 0, w, h)

  const sun = spot(sky.sun.dir, aspect), moon = spot(sky.moon.dir, aspect), open = 1 - c.closed
  const round = (x, y, r, stops, squash = 1) => {
    pen.save(); pen.translate(x, y); pen.scale(1, squash)
    const g = pen.createRadialGradient(0, 0, 0, 0, 0, r); stops.forEach(([at, colour]) => g.addColorStop(at, colour))
    pen.fillStyle = g; pen.beginPath(); pen.arc(0, 0, r, 0, 7); pen.fill(); pen.restore()
  }
  // the light the sun leaves along the horizon
  if (c.glowAmount > 0.02 && sun) round(sun[0] * w, horizon, w * 0.8, [[0, ink(c.glow, c.glowAmount)], [0.45, ink(c.glow, c.glowAmount * 0.4)], [1, ink(c.glow, 0)]], c.glowHeight * 2.4 * h / (w * 0.8))

  if (c.stars * open > 0.02) {
    const roll = dice(11)
    pen.fillStyle = '#fff'
    for (let i = 0; i < 260; i++) {
      const x = roll() * w, y = roll() ** 1.3 * horizon * 0.95, bright = roll() ** 3
      pen.globalAlpha = c.stars * open * (0.25 + 0.75 * bright) * (1 - y / horizon * 0.6)
      pen.beginPath(); pen.arc(x, y, (0.5 + bright * 0.9) * unit, 0, 7); pen.fill()
    }
    pen.globalAlpha = 1
  }

  // the sun: its glare by day, and a disc of the colour its height gives it (scene.js works both out for the shader)
  const shine = values.uSun[3], shown = values.uSunLook[3]
  if (shown > 0.02 && sun) {
    const [x, y] = [sun[0] * w, sun[1] * h], disc = values.uSunDisc, glare = values.uSunLook[2]
    round(x, y, 300 * unit, [[0, ink(blend(c.sun, [1, 1, 1], 0.4), 0.6 * shine * glare)], [0.2, ink(c.sun, 0.26 * shine * glare)], [1, ink(c.sun, 0)]])
    // a low sun blooms, as it does in the painted sky: widest along the horizon
    const low = values.uGlowLook[2] * shown, bloom = blend(c.sun, [1, 0.86, 0.56], 0.45)
    if (low > 0.02) round(x, y, 210 * unit, [[0, ink(bloom, 0.75 * low)], [0.3, ink(bloom, 0.32 * low)], [1, ink(bloom, 0)]], 0.8)
    round(x, y, 30 * unit, [[0, ink(disc, 0.7 * shown)], [1, ink(disc, 0)]])
    const r = values.uSunLook[0] * h / (2 * values.uTan[1])
    round(x, y, r, [[0, ink(blend(disc, [1, 0.97, 0.9], 0.5), shown)], [0.86, ink(disc, shown)], [1, ink(disc, 0)]], 1 / Math.sqrt(1 + values.uSunLook[1]))
  }
  const moonSeen = values.uMoonLook[1]
  if (moonSeen > 0.02 && moon) {
    const [x, y] = [moon[0] * w, moon[1] * h], R = 19 * unit, lit = sky.moon.lit, day = values.uMoonLook[3]
    round(x, y, R * 6, [[0.15, `rgba(205,220,255,${0.26 * moonSeen * (0.25 + 0.75 * lit) * (1 - day)})`], [1, 'rgba(205,220,255,0)']])
    // as much of it as is lit tonight, turned towards the sun
    pen.save(); pen.translate(x, y)
    if (sun) pen.rotate(Math.atan2((sun[1] - moon[1]) * h, (sun[0] - moon[0]) * w))
    pen.globalAlpha = moonSeen * (1 - 0.4 * day)
    pen.fillStyle = 'rgba(120,134,170,0.2)'; pen.beginPath(); pen.arc(0, 0, R, 0, 7); pen.fill()
    pen.beginPath(); pen.arc(0, 0, R, -Math.PI / 2, Math.PI / 2)
    pen.ellipse(0, 0, Math.max(0.01, R * Math.abs(1 - 2 * lit)), R, 0, Math.PI / 2, lit < 0.5 ? -Math.PI / 2 : Math.PI * 1.5, lit < 0.5)
    pen.closePath(); pen.fillStyle = '#f1efe6'; pen.fill(); pen.clip()
    pen.fillStyle = 'rgba(90,96,120,0.14)'
    for (const [mx, my, mr] of [[-0.25, -0.3, 0.28], [0.28, 0.14, 0.22], [-0.2, 0.4, 0.17], [0.4, -0.4, 0.13]]) { pen.beginPath(); pen.arc(mx * R, my * R, mr * R, 0, 7); pen.fill() }
    pen.restore(); pen.globalAlpha = 1
  }

  // the trails: fine and bright behind the aircraft, broad and faint where they are old. A trail is one long shape
  // that widens along its line, filled twice, broad and faint and then narrow over it, for a soft edge.
  if (c.closed < 0.5) for (const line of drawn.lines) {
    const first = line[0], last = line[line.length - 1], length = Math.hypot(last.x - first.x, last.y - first.y)
    if (length < 1) continue
    const ux = (last.x - first.x) / length, uy = (last.y - first.y) / length, fade = pen.createLinearGradient(first.x, first.y, last.x, last.y)
    let reached = 0
    for (const point of line) {
      reached = Math.max(reached, clamp(((point.x - first.x) * ux + (point.y - first.y) * uy) / length))
      fade.addColorStop(reached, ink(point.ink, (1 - Math.exp(-point.strength * 0.7)) * 0.5))
    }
    pen.fillStyle = fade
    // close behind the aircraft there are two lines, one from each wing
    const young = line.findIndex(point => point.gap <= point.width)
    const shape = (points, side, wide) => {
      if (points.length < 2) return
      const edge = way => points.map(point => [point.x - uy * (point.gap * side + point.width * wide * way), point.y + ux * (point.gap * side + point.width * wide * way)])
      pen.beginPath()
      edge(-1).concat(edge(1).reverse()).forEach(([x, y], i) => (i ? pen.lineTo(x, y) : pen.moveTo(x, y)))
      pen.closePath(); pen.fill()
    }
    for (const wide of [1.5, 0.75]) {
      if (young !== 0) for (const side of [-1, 1]) shape(line.slice(0, young < 0 ? line.length : young + 1), side, wide)
      if (young >= 0) shape(line.slice(young), 0, wide)
    }
  }
  for (const dot of drawn.dots) {
    // a dot that is not solid at all is a light, and adds
    const solid = dot.ink[3], colour = solid > 0 ? dot.ink.slice(0, 3).map(v => v / solid) : dot.ink.slice(0, 3)
    pen.globalCompositeOperation = solid > 0 ? 'source-over' : 'lighter'
    round(dot.x, dot.y, dot.r, [[0, ink(colour, solid || 1)], [0.45, ink(colour, (solid || 1) * 0.6)], [1, ink(colour, 0)]])
  }
  pen.globalCompositeOperation = 'source-over'

  // clouds: more of them as the sky closes in, small and pale towards the horizon
  const roll = dice(sky.spot ^ 77), cover = clamp(values.uCloud[0]), shapes = [0, 1, 2, 3, 4].map(() => puff(roll, c.lowLit, c.lowShade))
  if (c.closed > 0.5) { pen.fillStyle = ink(blend(c.lowShade, c.lowLit, 0.45), 0.55 * c.closed); pen.fillRect(0, 0, w, horizon) }
  const field = Array.from({ length: 80 }, () => ({ x: (roll() - 0.5) * 30, z: 0.6 + roll() ** 1.5 * 17, size: 0.34 + roll() * 0.5, shape: Math.floor(roll() * 5), rank: roll() }))
  for (const cloud of field.sort((a, b) => b.z - a.z)) {
    if (cloud.rank > cover * 1.1 + 0.04) continue
    const z = ((cloud.z + shift[1] - 0.6) % 17 + 17) % 17 + 0.6, x = (((cloud.x + shift[0] + 15) % 30 + 30) % 30 - 15) * (0.25 + z / 8)
    const at = seen([x, z], w, h)
    if (!at) continue
    const wide = cloud.size * at.near * h * 1.5
    // far heaps are lost in the haze over the horizon
    pen.globalAlpha = smooth(0.03, 0.2, at.near) * 0.92
    pen.drawImage(shapes[cloud.shape], at.x - wide / 2, at.y - wide * 0.4, wide, wide * 0.5625)
  }
  pen.globalAlpha = 1

  if (sky.fog > 0.02) { pen.fillStyle = ink(blend(c.lowLit, c.lowShade, 0.25), 0.8 * sky.fog); pen.fillRect(0, 0, w, h) }
  // the land under the horizon, pale with distance: far hills, and nearer ones a little darker
  const haze = blend(c.sky[0], c.glow, Math.min(1, c.glowAmount * 0.3))
  pen.fillStyle = ink(blend(haze, c.ground, 0.25)); pen.fillRect(0, horizon - h * 0.004, w, h)
  pen.fillStyle = ink(blend(haze, c.ground, 0.5)); pen.fillRect(0, horizon + h * 0.012, w, h)
  dither(pen, w, h)
}
