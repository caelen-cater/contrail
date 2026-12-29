// The views that are filmed. Each turns a second into a frame.
import { clamp, mix, smooth } from '../make/noise.js'

const R = Math.PI / 180, SUN = [20, 19.2, 18]
const unit = v => { const l = Math.hypot(...v); return v.map(x => x / l) }
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
/** Bearing from north (-z) through east (+x), and height, both in degrees. */
export const towards = (bearing, height) => [Math.sin(bearing * R) * Math.cos(height * R), Math.sin(height * R), -Math.cos(bearing * R) * Math.cos(height * R)]

/** `look` is a direction as somebody would name it who stands upright at that place. */
export function frameOf({ time, position, look, fov = 50, near = 1, far = 6e5, exposure = 1, sun, moon = [150, 35], moonStrength = 0, size }) {
  // Up is where the earth's middle is not: 26 km from the origin that is a quarter of a degree off, and a horizon shows it
  const down = [position[0], position[1] + 6371e3, position[2]], plumb = unit(down), lean = dot([plumb[0], 0, plumb[2]], look), forward = unit([look[0] + plumb[0] * look[1], look[1] - lean, look[2] + plumb[2] * look[1]]), side = unit(cross(forward, plumb)), up = cross(side, forward), f = 1 / Math.tan(fov * R / 2)
  const view = new Float32Array([side[0], up[0], -forward[0], 0, side[1], up[1], -forward[1], 0, side[2], up[2], -forward[2], 0, -dot(side, position), -dot(up, position), dot(forward, position), 1])
  const projection = new Float32Array([f * size[1] / size[0], 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0])
  const height = sun[1], night = smooth(0, -9, height)
  return { time, view, projection, night, camera: { position, forward, up, fov: fov * R, near, far, exposure }, sun: { towards: towards(...sun), light: SUN }, moon: { towards: towards(...moon), light: [1.6e-4 * moonStrength, 1.7e-4 * moonStrength, 1.9e-4 * moonStrength] } }
}

/** How a camera would open for the light that a sun at this height leaves. */
export function exposureFor(height) {
  const table = [[-90, 420], [-18, 420], [-12, 300], [-8, 170], [-4.2, 112], [-2, 26], [0, 6], [3, 3], [8, 1.7], [14, 1.08], [30, 0.86], [90, 0.8]]
  let i = 1; while (table[i][0] < height) i++
  const [a, b] = [table[i - 1], table[i]], t = (height - a[0]) / (b[0] - a[0])
  return Math.exp(mix(Math.log(a[1]), Math.log(b[1]), t))
}

const bearingOf = (x, z) => Math.atan2(x, -z) / R
const strip = (sun, more = {}) => (t, world, size) => {
  const { hill, town } = world.land, at = world.stand(hill.x, hill.z, 40)
  return frameOf({ time: 700 + t, position: at, look: towards(bearingOf(town.x - hill.x, town.z - hill.z) + 6, 23.7), fov: 56, near: 4, exposure: exposureFor(sun[1]), sun, size, ...more })
}

/** From the start of a flight, 10,600 m up, to the window of the house. `u` runs from 0 to 1, and as well backwards. */
export function descent(u, world, size, time = 300) {
  const { home } = world.land, [lx, lz] = home.look, e = clamp(u * u * (3 - 2 * u) * 0.75 + u * 0.25), far = 26470 * Math.exp(Math.log(30 / 26470) * e), high = 10600 * Math.exp(Math.log(3.4 / 10600) * e)
  const from = bearingOf(-home.x, -home.z), to = bearingOf(lx, lz), way = ((to - from + 540) % 360) - 180, turn = from + way * smooth(0.12, 0.93, e), d = towards(turn, 0)
  const at = world.stand(home.x + d[0] * far, home.z + d[2] * far, 0, 0), ground = world.stand(home.x, home.z, 0, home.y), floor = Math.max(world.heightAt(at[0], at[2]), 0) + 6 * smooth(0.35, 0.8, e) + 2
  at[1] = mix(high, Math.max(high + home.y, 0) + at[1], smooth(0, 0.3, e)); at[1] = Math.max(at[1], world.stand(at[0], at[2], 0, 0)[1] + Math.min(floor, home.y + high))
  const window_ = [home.x + lx * 5, ground[1] + mix(0, 2.5, smooth(0.5, 1, e)), home.z + lz * 5], aim = unit(window_.map((v, i) => v - at[i])), start = towards(10, -14), k = smooth(0, 0.42, e)
  const height = mix(14, -4.4, smooth(0.05, 0.9, e)), sun = [mix(-41, -72, smooth(0, 0.7, e)), height]
  return frameOf({ time: time + u * 8, position: at, look: unit(start.map((v, i) => mix(v, aim[i], k))), fov: mix(50, 42, e), near: clamp(high * 0.04, 0.5, 200), exposure: exposureFor(height), sun, size })
}

export const shots = {
  high: (t, world, size) => frameOf({ time: 40 + t, position: [0, 10600, -245 * t], look: towards(10, -14), fov: 50, near: 200, exposure: exposureFor(14), sun: [-41, 14], size }),
  descent: Object.assign((t, world, size) => descent(t / 8, world, size), { seconds: 8 }),
  bay: (t, world, size) => {
    const { town } = world.land, from = world.stand(town.x - 1380 + 78 * t, town.z + 980 - 42 * t, 300, 0), to = world.stand(town.x + 250, town.z - 150, 10, 0)
    return frameOf({ time: 148 + t, position: from, look: [to[0] - from[0], to[1] - from[1], to[2] - from[2]], fov: 45, near: 8, exposure: exposureFor(22), sun: [262, 22], size })
  },
  /** The last approach, at dusk. */
  house: (t, world, size) => {
    const { home } = world.land, u = t / 4, e = u * u * (3 - 2 * u) * 0.5 + u * 0.5, [lx, lz] = home.look, far = mix(120, 25, e ** 0.8), side = mix(26, 3.5, e), up = mix(24, 3.6, e)
    const at = world.stand(home.x + lx * (far + 5) + lz * side, home.z + lz * (far + 5) - lx * side, up, home.y), to = world.stand(home.x + lx * 5, home.z + lz * 5, mix(3.2, 2.5, e), home.y)
    return frameOf({ time: 400 + t, position: at, look: [to[0] - at[0], to[1] - at[1], to[2] - at[2]], fov: 42, near: 0.5, exposure: exposureFor(-4.4), sun: [288, -4.4], size })
  },
  night: (t, world, size) => {
    const { town } = world.land, at = world.stand(town.x - 2150 + 60 * t, town.z + 940 - 20 * t, 1500, 0), to = world.stand(town.x + 900, town.z - 250, 300, 0)
    return frameOf({ time: 500 + t, position: at, look: [to[0] - at[0], to[1] - at[1], to[2] - at[2]], fov: 46, near: 30, exposure: exposureFor(-20) * 2.2, sun: [320, -20], moonStrength: 8, moon: [76, 21], size })
  },
  'strip-noon': strip([178, 56]),
  'strip-evening': strip([244, 1.6]),
  'strip-night': strip([330, -22], { moonStrength: 7, moon: [285, 30] }),
  /** For looking around: ?shot=free&at=x,height above the ground,z&look=bearing,height&fov=50&sun=bearing,height&exposure=1, places relative to the town. */
  free: (t, world, size) => {
    const ask = new URLSearchParams(location.search), list = (name, or) => (ask.get(name) ?? or).split(',').map(Number), [x, y, z] = list('at', '0,60,0'), { town } = world.land, px = town.x + x, pz = town.z + z
    return frameOf({ time: 40 + t, position: world.stand(px, pz, y), look: towards(...list('look', '0,-10')), fov: +(ask.get('fov') ?? 50), near: +(ask.get('near') ?? 1), sun: list('sun', '250,24'), exposure: +(ask.get('exposure') ?? 1), moonStrength: +(ask.get('moon') ?? 0), size })
  },
}
