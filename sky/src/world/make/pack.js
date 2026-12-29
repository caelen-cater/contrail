// What the worker still does to the maps before they go to the page, so that the page only has to hand them to the card.

/** Soft noise in four channels, 512 by 512, for soil, grass and everything that must not be one flat colour. */
export function grain() {
  const n = 512, data = new Uint8Array(n * n * 4), h = (i, j, s) => { let v = Math.imul(i + s * 131, 374761393) ^ Math.imul(j + s * 17, 668265263); v = Math.imul(v ^ (v >>> 13), 1274126177); return ((v ^ (v >>> 16)) >>> 0) / 4294967296 }
  for (let c = 0; c < 4; c++) {
    const sum = new Float32Array(n * n); let whole_ = 0
    for (let o = [4, 8, 16, 6][c], size = 1; o <= 256; o *= 2, size *= 0.56) {
      whole_ += size
      for (let y = 0; y < n; y++) { const v = y / n * o, j = Math.floor(v), t = v - j, b = t * t * (3 - 2 * t); for (let x = 0; x < n; x++) { const u = x / n * o, i = Math.floor(u), s = u - i, a = s * s * (3 - 2 * s), i2 = (i + 1) % o, j2 = (j + 1) % o; sum[y * n + x] += size * ((h(i, j, o + c) * (1 - a) + h(i2, j, o + c) * a) * (1 - b) + (h(i, j2, o + c) * (1 - a) + h(i2, j2, o + c) * a) * b) } }
    }
    for (let k = 0; k < n * n; k++) data[k * 4 + c] = Math.max(0, Math.min(255, ((sum[k] / whole_ - 0.5) * 1.7 + 0.5) * 255))
  }
  return data
}

const float = new Float32Array(1), bits = new Uint32Array(float.buffer)
/** A number in 16 bits, as the card keeps it. */
function half(x) {
  float[0] = x
  const b = bits[0], sign = (b >>> 16) & 0x8000, e = ((b >>> 23) & 255) - 112
  if (e > 0 && e < 31) return sign | (e << 10) | ((b >>> 13) & 0x3ff)
  return e >= 31 ? sign | 0x7bff : e < -10 ? sign : sign | ((((b & 0x7fffff) | 0x800000) >> (14 - e)))
}
export const unhalf = h => { const e = (h >> 10) & 31, m = h & 1023, s = h & 0x8000 ? -1 : 1; return e ? s * 2 ** (e - 15) * (1 + m / 1024) : s * m / 16777216 }

/** Water, paving, people and lamps side by side for one texture. */
export function pack(map) {
  const { n, water, paved, lived, lit } = map, facts = new Uint16Array(n * n * 4)
  for (let k = 0; k < n * n; k++) { facts[k * 4] = half(water[k] < -3e4 ? -3e4 : water[k] > 3e4 ? 3e4 : water[k]); facts[k * 4 + 1] = half(paved[k]); facts[k * 4 + 2] = half(lived[k]); facts[k * 4 + 3] = half(lit[k]) }
  return { cell: map.cell, n, x0: map.x0, z0: map.z0, height: map.height, tall: map.tall, facts }
}
