// Rain, drizzle and snow in front of the sky: one tile of streaks or flakes, drawn once, which the display's shader lays over
// the picture twice, at two sizes and two speeds, so that some of it is near and some far. With restraint: this is a
// living room. Fetched only where it rains.

// how wide and tall a tile is, in pixels of a display 720 high
export const TILE = { rain: [384, 640], drizzle: [384, 384], snow: [512, 512] }
// per sheet: how large the tile is drawn, how fast it falls in pixels a second on a display 720 high, how strongly it shows
export const SHEETS = { rain: [[0.7, 400, 0.6], [1.15, 620, 0.8]], drizzle: [[0.6, 210, 0.55], [0.95, 300, 0.7]], snow: [[0.9, 30, 0.72], [2.4, 66, 0.62]] }
export const INK = { rain: [222 / 255, 234 / 255, 1], drizzle: [222 / 255, 234 / 255, 1], snow: [1, 1, 1] }
// What a tile holds, a row for each sort: how many, the least length (rain) or radius (snow) and how much more it may
// be, the least strength and how much more, the least width (rain) and how much more.
const SORTS = {
  // most of the rain is far, fine and faint; a few drops pass close by
  rain: [[64, 26, 34, 0.07, 0.11, 0.7, 0.3], [26, 50, 60, 0.14, 0.2, 0.9, 0.5], [5, 110, 80, 0.24, 0.2, 1.4, 0.6]],
  drizzle: [[70, 10, 14, 0.14, 0.16, 0.7, 0.2], [20, 18, 18, 0.2, 0.18, 0.8, 0.3]],
  // small flakes, and a few large soft ones that on the second sheet are the flakes before one's eyes
  snow: [[50, 1.7, 1.2, 0.32, 0.3], [18, 2.8, 1.8, 0.28, 0.24]],
}

/** The tile: white on black, its sides powers of two so that it can be laid side by side without a seam. */
export function tile(kind) {
  const [w, h] = kind === 'rain' ? [256, 512] : kind === 'drizzle' ? [256, 256] : [512, 512], [tw, th] = TILE[kind], canvas = document.createElement('canvas')
  canvas.width = w; canvas.height = h
  const x = canvas.getContext('2d')
  if (!x) return null
  x.fillStyle = '#000'; x.fillRect(0, 0, w, h)
  x.globalCompositeOperation = 'lighter'
  x.scale(w / tw, h / th)
  let seed = kind === 'snow' ? 23 : 11
  const roll = () => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return (seed >>> 8) / 16777216 }
  const grey = v => `rgb(${Math.round(v * 255)},${Math.round(v * 255)},${Math.round(v * 255)})`
  for (const [count, least, more, faint, brighter, fine = 0, wider = 0] of SORTS[kind]) for (let i = 0; i < count; i++) {
    const px = roll() * tw, py = roll() * th, size = least + roll() * more, strong = faint + roll() * brighter
    if (kind === 'snow') {
      // A flake is not a ball, and it is on its way down: two or three soft dots that run into one, each a little
      // taller than it is wide. A point of light would be a star.
      const dots = [[0, 0, size], [(roll() - 0.5) * size, (roll() - 0.5) * size, size * 0.7], [(roll() - 0.5) * size * 1.4, (roll() - 0.5) * size * 1.4, size * 0.55]]
      // drawn again a tile away each way, so that the sheet has no seam
      for (const [ox, oy, r] of dots) for (const dx of [-tw, 0, tw]) for (const dy of [-th, 0, th]) {
        const dot = x.createRadialGradient(0, 0, 0, 0, 0, r * 1.7)
        dot.addColorStop(0, grey(strong * 0.6)); dot.addColorStop(0.4, grey(strong * 0.42)); dot.addColorStop(1, '#000')
        x.save(); x.translate(px + ox + dx, py + oy + dy); x.scale(1, 1.4)
        x.fillStyle = dot; x.fillRect(-r * 2, -r * 2, r * 4, r * 4); x.restore()
      }
    } else {
      x.lineWidth = fine + roll() * wider
      for (const top of [py, py - th]) {
        const fade = x.createLinearGradient(0, top, 0, top + size)
        fade.addColorStop(0, '#000'); fade.addColorStop(0.8, grey(strong)); fade.addColorStop(1, '#000')
        x.strokeStyle = fade; x.beginPath(); x.moveTo(px, top); x.lineTo(px, top + size); x.stroke()
      }
    }
  }
  return canvas
}

/**
 * What the display's shader needs to let it fall.
 * @param amounts { kind: 'rain', 'drizzle', 'snow' or '', rain, snow: 0 to 1, lean: how far the wind tips it over, in radians, moving: false for a still sky, t: the scene's clock, W, H: the display in pixels }
 * @returns null when nothing falls, or { kind, lean, ink, sheets }
 */
export function falling({ kind, rain, snow, lean, moving, t, W, H }) {
  if (!kind) return null
  const amount = kind === 'snow' ? snow : rain, unit = H / 720, [w, h] = TILE[kind]
  // it sets in and lets up, and is never there at a stroke
  const strength = Math.min(1, amount / 0.18) * Math.min(1, (kind === 'rain' ? 0.35 + amount * 0.65 : kind === 'drizzle' ? 0.45 + amount : 0.4 + amount * 0.6) * (moving ? 1 : 0.8))
  const sheets = new Float32Array(8)
  // a still sky has one sheet of rain, or it would look like scratches
  SHEETS[kind].forEach(([size, speed, strong], i) => {
    const tall = h * size * unit, gone = moving ? t * speed * unit / tall % 1 : 0
    // The tile's first row is its top, and the picture is counted from the bottom: hence the two minus signs. Snow
    // is counted backwards across as well, which is how the shader knows it from rain: it wanders as it falls.
    sheets.set([(kind === 'snow' ? -1 : 1) / (w * size * unit), -1 / tall, -gone, i === 1 && !moving && kind !== 'snow' ? 0 : strong * strength], i * 4)
  })
  return { kind, lean: kind === 'snow' ? lean * 0.6 : lean, ink: INK[kind], sheets }
}
