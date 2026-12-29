// What a picture is like where words stand on it. The face picks its ink, its paper and its shade by this.

/** Where the words stand, as shares of the picture: from the left and from the top. */
export const WORDS = { name: [0.03, 0.2, 0.02, 0.12], left: [0, 0.36, 0.77, 0.93], right: [0.66, 1, 0.5, 0.95] }

const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b

/** @param copy a tiny copy of the picture, { width, height, data } in bytes of red, green, blue and cover, its first row at the foot */
export function readLook({ width, height, data }) {
  const ground = [0, 0, 0], top = [0, 0, 0], places = Object.fromEntries(Object.keys(WORDS).map(name => [name, { min: 1, max: 0, sum: 0, count: 0 }]))
  let low = 0, high = 0
  for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
    const i = (row * width + col) * 4, rgb = [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255], x = (col + 0.5) / width, y = 1 - (row + 0.5) / height
    if (y > 2 / 3) { low++; rgb.forEach((v, c) => { ground[c] += v }) }
    if (y < 0.08) { high++; rgb.forEach((v, c) => { top[c] += v }) }
    const l = luma(...rgb)
    for (const name in WORDS) {
      const [x0, x1, y0, y1] = WORDS[name]
      if (x < x0 || x > x1 || y < y0 || y > y1) continue
      const place = places[name]
      place.min = Math.min(place.min, l); place.max = Math.max(place.max, l); place.sum += l; place.count++
    }
  }
  const mean = ground.map(v => v / low)
  return {
    light: luma(...mean), ground: mean, top: top.map(v => v / high),
    corners: Object.fromEntries(Object.entries(places).map(([name, { min, max, sum, count }]) => [name, count ? { min, max, mean: sum / count } : { min: 0, max: 0, mean: 0 }])),
  }
}
