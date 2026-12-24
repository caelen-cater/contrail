// Rain and snow in front of the sky: one tile of streaks or flakes, drawn once, which the display's shader lays over
// the picture twice, at two sizes and two speeds. With restraint: this is a living room. Fetched only where it rains.

// how wide and tall a tile is, in pixels of a display 720 high
export const TILE = { rain: [384, 640], snow: [512, 512] }
// per sheet: how large the tile is drawn, how fast it falls in pixels a second on a display 720 high, how strongly it shows
export const SHEETS = { rain: [[0.7, 400, 0.5], [1.15, 620, 0.8]], snow: [[0.75, 34, 0.8], [1.9, 72, 0.5]] }
export const INK = { rain: [222 / 255, 234 / 255, 1], snow: [1, 1, 1] }

/** The tile: white on black, its sides powers of two so that it can be laid side by side without a seam. */
export function tile(kind) {
  const [w, h] = kind === 'rain' ? [256, 512] : [512, 512], [tw, th] = TILE[kind], canvas = document.createElement('canvas')
  canvas.width = w; canvas.height = h
  const x = canvas.getContext('2d')
  if (!x) return null
  x.fillStyle = '#000'; x.fillRect(0, 0, w, h)
  x.globalCompositeOperation = 'lighter'
  x.scale(w / tw, h / th)
  let seed = kind === 'rain' ? 11 : 23
  const roll = () => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return (seed >>> 8) / 16777216 }
  const grey = v => `rgb(${Math.round(v * 255)},${Math.round(v * 255)},${Math.round(v * 255)})`
  if (kind === 'rain') {
    for (let i = 0; i < 30; i++) {
      const px = roll() * tw, py = roll() * th, long = 46 + roll() * 80, strong = 0.1 + roll() * 0.26
      x.lineWidth = 0.8 + roll() * 0.6
      // drawn twice, a tile apart, so that the sheet has no seam
      for (const top of [py, py - th]) {
        const fade = x.createLinearGradient(0, top, 0, top + long)
        fade.addColorStop(0, '#000'); fade.addColorStop(0.8, grey(strong)); fade.addColorStop(1, '#000')
        x.strokeStyle = fade; x.beginPath(); x.moveTo(px, top); x.lineTo(px, top + long); x.stroke()
      }
    }
  } else {
    for (let i = 0; i < 46; i++) {
      const px = roll() * tw, py = roll() * th, r = 0.9 + roll() ** 2.4 * 3, strong = 0.35 + roll() * 0.5
      for (const dx of [-tw, 0, tw]) for (const dy of [-th, 0, th]) {
        const dot = x.createRadialGradient(px + dx, py + dy, 0, px + dx, py + dy, r * 1.6)
        dot.addColorStop(0, grey(strong)); dot.addColorStop(0.45, grey(strong * 0.7)); dot.addColorStop(1, '#000')
        x.fillStyle = dot; x.fillRect(px + dx - r * 2, py + dy - r * 2, r * 4, r * 4)
      }
    }
  }
  return canvas
}

/**
 * What the display's shader needs to let it fall.
 * @param amounts { rain, snow: 0 to 1, lean: how far the wind tips it over, in radians, moving: false for a still sky, t: the scene's clock, W, H: the display in pixels }
 * @returns null when nothing falls, or { kind, lean, ink, sheets }
 */
export function falling({ rain, snow, lean, moving, t, W, H }) {
  const kind = snow > 0.02 ? 'snow' : rain > 0.02 ? 'rain' : ''
  if (!kind) return null
  const amount = kind === 'snow' ? snow : rain, unit = H / 720, [w, h] = TILE[kind]
  const strength = Math.min(1, (kind === 'rain' ? 0.35 + amount * 0.65 : 0.3 + amount * 0.6) * (moving ? 1 : 0.7))
  const sheets = new Float32Array(8)
  // a still sky has one sheet of rain, or it would look like scratches
  SHEETS[kind].forEach(([size, speed, strong], i) => {
    const tall = h * size * unit, gone = moving ? t * speed * unit / tall % 1 : 0
    // the tile's first row is its top, and the picture is counted from the bottom: hence the two minus signs
    sheets.set([1 / (w * size * unit), -1 / tall, -gone, i === 1 && !moving && kind === 'rain' ? 0 : strong * strength], i * 4)
  })
  return { kind, lean: kind === 'snow' ? lean * 0.6 : lean, ink: INK[kind], sheets }
}
