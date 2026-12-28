// The views that are filmed. Each turns a second into a frame.
import { clamp, mix, smooth } from '../make/noise.js'

const R = Math.PI / 180, SUN = [20, 19.2, 18]
const unit = v => { const l = Math.hypot(...v); return v.map(x => x / l) }
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
/** Bearing from north (-z) through east (+x), and height, both in degrees. */
export const towards = (bearing, height) => [Math.sin(bearing * R) * Math.cos(height * R), Math.sin(height * R), -Math.cos(bearing * R) * Math.cos(height * R)]

export function frameOf({ time, position, look, fov = 50, near = 1, far = 6e5, exposure = 1, sun, moon = [150, 35], moonStrength = 0, size }) {
  const forward = unit(look), side = unit(cross(forward, [0, 1, 0])), up = cross(side, forward), f = 1 / Math.tan(fov * R / 2)
  const view = new Float32Array([side[0], up[0], -forward[0], 0, side[1], up[1], -forward[1], 0, side[2], up[2], -forward[2], 0, -dot(side, position), -dot(up, position), dot(forward, position), 1])
  const projection = new Float32Array([f * size[1] / size[0], 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0])
  const height = sun[1], night = smooth(0, -9, height)
  return { time, view, projection, night, camera: { position, forward, up, fov: fov * R, near, far, exposure }, sun: { towards: towards(...sun), light: SUN }, moon: { towards: towards(...moon), light: [1.6e-4 * moonStrength, 1.7e-4 * moonStrength, 1.9e-4 * moonStrength] } }
}

export const shots = {
  high: Object.assign((t, world, size) => frameOf({ time: 40 + t, position: [0, 10600, -245 * t], look: towards(4, -13), fov: 50, near: 200, exposure: 1, sun: [-52, 14], size }), { seconds: 4 }),
  bay: (t, world, size) => {
    const { town } = world.land, from = [town.x - 2300 + 62 * t, 300, town.z + 900 - 24 * t], to = [town.x + 200, 10, town.z]
    return frameOf({ time: 40 + t, position: from, look: [to[0] - from[0], to[1] - from[1], to[2] - from[2]], fov: 45, near: 8, sun: [250, 24], size })
  },
}
