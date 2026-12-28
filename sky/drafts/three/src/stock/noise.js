import { Data3DTexture, NearestFilter, RedFormat, RepeatWrapping, UnsignedByteType } from 'three'
import { blueNoise } from '../noise.js'

// Each layer of the volume is the same picture moved on by the golden ratio, so that one pixel sees its values evenly
// spread over time. It stands in for the library's own file.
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
