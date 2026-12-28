import { Data3DTexture, NearestFilter, RedFormat, RepeatWrapping, UnsignedByteType } from 'three'

// Blue noise by the void-and-cluster method (Ulichney 1993), made at the start. Each layer of the volume is the same
// picture moved on by the golden ratio, so that one pixel sees its values evenly spread over time.
export function blueNoise(n = 64, seed = 7) {
  const count = n * n, reach = 7, kernel = [], energy = new Float32Array(count), on = new Uint8Array(count), rank = new Int32Array(count)
  for (let y = -reach; y <= reach; y++) for (let x = -reach; x <= reach; x++) kernel.push([x, y, Math.exp(-(x * x + y * y) / (2 * 1.9 * 1.9))])
  const add = (at, sign) => {
    const px = at % n, py = (at - px) / n
    for (const [x, y, w] of kernel) energy[((py + y + n) % n) * n + (px + x + n) % n] += sign * w
  }
  const find = (value, sign) => {
    let best = -1, most = -Infinity
    for (let i = 0; i < count; i++) if (on[i] === value && energy[i] * sign > most) { most = energy[i] * sign; best = i }
    return best
  }
  let state = seed
  const random = () => (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  const start = Math.floor(count / 10)
  for (let i = 0; i < start; ) { const at = Math.floor(random() * count); if (!on[at]) { on[at] = 1; add(at, 1); i++ } }
  for (let i = 0; i < 2 * count; i++) {
    const tight = find(1, 1); on[tight] = 0; add(tight, -1)
    const gap = find(0, -1); on[gap] = 1; add(gap, 1)
    if (gap === tight) break
  }
  const first = on.slice(), energyThen = energy.slice()
  for (let r = start - 1; r >= 0; r--) { const at = find(1, 1); on[at] = 0; add(at, -1); rank[at] = r }
  on.set(first); energy.set(energyThen)
  for (let r = start; r < count; r++) { const at = find(0, -1); on[at] = 1; add(at, 1); rank[at] = r }
  return rank
}

export function makeNoise(n = 64, layers = 32) {
  const rank = blueNoise(n), data = new Uint8Array(n * n * layers)
  for (let z = 0; z < layers; z++) for (let i = 0; i < n * n; i++) data[z * n * n + i] = Math.floor(((rank[i] + 0.5) / (n * n) + z * 0.6180339887) % 1 * 256)
  const texture = new Data3DTexture(data, n, n, layers)
  texture.format = RedFormat; texture.type = UnsignedByteType
  texture.minFilter = texture.magFilter = NearestFilter
  texture.wrapS = texture.wrapT = texture.wrapR = RepeatWrapping
  texture.needsUpdate = true
  return texture
}
