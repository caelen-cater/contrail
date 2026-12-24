const WIDTH = 384
const HEIGHT = 216

/**
 * High, thin cloud, worked out once and coloured again whenever the light
 * changes. The noise is laid on a flat ceiling above the viewer, so it crowds
 * together towards the horizon the way a real sky does.
 */
export function clouds(canvas) {
  canvas.width = WIDTH
  canvas.height = HEIGHT
  const ctx = canvas.getContext('2d')
  const cover = document.createElement('canvas')
  cover.width = WIDTH
  cover.height = HEIGHT
  cover.getContext('2d').putImageData(paintCover(), 0, 0)

  return function light([high, low]) {
    ctx.globalCompositeOperation = 'copy'
    ctx.drawImage(cover, 0, 0)
    ctx.globalCompositeOperation = 'source-in'
    const colour = ctx.createLinearGradient(0, HEIGHT * .3, 0, HEIGHT)
    colour.addColorStop(0, high)
    colour.addColorStop(1, low)
    ctx.fillStyle = colour
    ctx.fillRect(0, 0, WIDTH, HEIGHT)
  }
}

function paintCover() {
  const image = new ImageData(WIDTH, HEIGHT)
  const noise = valueNoise()
  for (let y = 0; y < HEIGHT; y++) {
    const above = 1 - y / HEIGHT
    const far = 1 / (above * 1.1 + .1)
    for (let x = 0; x < WIDTH; x++) {
      const across = (x / WIDTH - .62) * far * 1.6
      const u = across * .55 + far * .22
      const v = far * 1.15 - across * .16
      const bend = noise(u * .7 + 4, v * .7) - .5
      let sum = 0
      let weight = .55
      for (let octave = 1; octave < 17; octave *= 2.1) {
        sum += noise(u * octave + bend * 1.6, v * octave * 2.4 + bend * .8) * weight
        weight *= .55
      }
      const thick = Math.min(1, Math.max(0, (sum - .6) * 2.3))
      const show = Math.min(1, above * 9) * Math.min(1, Math.max(0, (.8 - above) * 1.8))
      image.data[(y * WIDTH + x) * 4 + 3] = 255 * thick * show
    }
  }
  return image
}

function valueNoise() {
  const size = 256
  let n = 11
  const values = Float32Array.from({ length: size * size }, () => (n = n * 16807 % 2147483647) / 2147483647)
  const at = (x, y) => values[(y & 255) * size + (x & 255)]
  return (x, y) => {
    const [i, j] = [Math.floor(x), Math.floor(y)]
    let [u, v] = [x - i, y - j]
    u = u * u * (3 - 2 * u)
    v = v * v * (3 - 2 * v)
    const top = at(i, j) + (at(i + 1, j) - at(i, j)) * u
    const bottom = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * u
    return top + (bottom - top) * v
  }
}
