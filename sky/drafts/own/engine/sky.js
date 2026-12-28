// The engine: takes a frame (when, from where, under which light) and draws the sky of that moment.
import { open } from './gl.js'
import { air } from './air.js'
import { clouds, march } from './clouds.js'
import { picture } from './picture.js'
import { ground } from './ground.js'
import { BLUE } from './blue.js'

/** How much is spent. `share` is the size of the cloud picture that a frame draws, `steps` the most a ray may take. With
 * `every` 2, a camera that stands still gets new clouds with every second frame, and the parts still move with each. */
export const QUALITY = {
  full: { share: 1 / 2, steps: 120, shafts: 12, across: 512, tall: 64, lit: [256, 48], noise: 128, warm: 16, every: 1 },
  weak: { share: 1 / 3, steps: 96, shafts: 0, across: 384, tall: 48, lit: [128, 32], noise: 96, warm: 16, every: 2 },
}
const HALTON = Array.from({ length: 16 }, (_, i) => [2, 3].map(base => { let n = i + 1, f = 1, r = 0; while (n) { f /= base; r += f * (n % base); n = Math.floor(n / base) } return r - 0.5 }))
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const unit = a => { const l = Math.hypot(...a); return a.map(v => v / l) }
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const RG = 6371e3, wrap = (v, round) => v - Math.round(v / round) * round

export function sky(canvas, { seed = 1, weather, quality = 'full', parts = [], ...more }) {
  const kit = open(canvas), { gl, texture, program } = kit, fineness = { ...QUALITY[quality], ...more }
  const uBlue = texture({ kind: 'r8', width: 64, height: 64, near: true, data: Uint8Array.from(atob(BLUE), c => c.charCodeAt(0)) })
  const around = air(kit), over = clouds(kit, { seed, weather, fineness }), floor = ground(kit), out = picture(kit, fineness.share)
  const marching = program('march', march(fineness)), tasks = [...over.tasks, ...floor.tasks]
  let last, count = 0, frame = 0, lit, layer = 0, turn = 0, before

  const finishTasks = () => { while (tasks.length) tasks.shift()() }
  /** Makes everything between the frames of the page. Whoever does not wait for it gets it made with the first frame. */
  const ready = async () => {
    const pause = () => new Promise(done => setTimeout(done, 4))
    while (!kit.linked()) await pause()
    while (tasks.length) { for (let i = 0; i < 4 && tasks.length; i++) tasks.shift()(); await pause() }
  }
  /** The light of the clouds follows the sun a layer at a time, all of it only at the start and after a leap. */
  const shine = (key, body) => {
    const leap = !lit || dot(lit, key) < 0.999 || body.some((v, i) => v !== lit.body[i])
    if (leap) for (let i = 0; i < over.litTall; i++) over.shine(i, key, body, true)
    else if (layer || dot(lit, key) < 1 - 2e-6) { over.shine(layer, lit.next ??= key, body); layer = (layer + 1) % over.litTall; if (layer) return; key = lit.next } else return
    lit = Object.assign([...key], { body })
  }

  // `part` is a piece of the picture (middle and size, in shares of its half), for looking at it enlarged.
  const look = ({ position, forward, up, fov, part: [px, py, pw] = [0, 0, 1] }) => {
    const ahead = unit(forward), right = unit(cross(ahead, up)), above = cross(right, ahead), tall = Math.tan(fov / 2), wide = tall * canvas.width / canvas.height
    const rows = [right.map((v, i) => (v / wide - ahead[i] * px) / pw), above.map((v, i) => (v / tall - ahead[i] * py) / pw), [0, 0, 0], ahead]
    const uNow = new Float32Array(16)
    rows.forEach((row, i) => { for (let k = 0; k < 3; k++) uNow[k * 4 + i] = row[k]; uNow[12 + i] = -dot(row, position) })
    return { uLook: new Float32Array([...right.map(v => v * wide * pw), ...above.map(v => v * tall * pw), ...ahead.map((v, i) => v + right[i] * wide * px + above[i] * tall * py)]), uNow }
  }

  /** Draws the scene of one moment. Where the last frame is no neighbour of this one, it takes as many passes as a finished picture needs. */
  const draw = ({ time, camera, key, haze = 1, below = 0.15, wind = [8, 0], place = [0, 0], thick = 0.14, carved = 100, gain = 4, glow = 0.05, keep = 1.75, ice = [0.5, 9000], night = 0, adapt = [0.19, 0.5] }) => {
    finishTasks()
    if (out.fit(canvas.width, canvas.height)) before = undefined
    const { uLook, uNow } = look(camera), [x, y, z] = camera.position, span = 2 * Math.tan(camera.fov / 2) * (camera.part?.[2] ?? 1)
    const high = (x * x + y * y + z * z + 2 * RG * y) / (2 * RG), uUp = unit([x, y + RG, z])
    const drift = [place[0] + wind[0] * time, place[1] + wind[1] * time], size = weather.size, { height } = canvas
    const values = {
      uTime: time, uHaze: haze, uBelow: below, uEye: camera.position, uUp, uKey: unit(key.towards), uKeyLight: key.light, uHeight: Math.max(high, 1) / 1e3, uFar: high > 6000 ? 420 : 200, uSunUp: dot(uUp, unit(key.towards)),
      uLook, uNow, uDrift: [drift[0] % size, drift[1] % size, (time * 0.7) % size], uSwell: [time * 0.0031, time * 0.0023 + 2, time * 0.0037 + 4, 0].map(v => v % (2 * Math.PI)), uBody: [thick, carved, gain],
      uFlow: [...unit(camera.velocity ?? [0, -1, 0]), Math.hypot(...camera.velocity ?? [0])], uWay: camera.way ?? 0,
      uSize: out.uSize, uFull: out.uFull, uPixel: 0.7 * span / height, uStride: 1.2 * span / out.uSize[1], uBlue, uExposure: camera.exposure, uGlow: glow, uAdapt: adapt, uKeep: keep,
      uPlace: [0, 0, span / height], uIce: [...ice, wrap(wind[0] * 2.4 * time + 4000, 24e6), wrap(wind[1] * 2.4 * time, 24e6)], uNight: night, uMoonSun: unit([0.75, 0.25, 0.62]),
      ...over.values,
    }
    around.draw(values)
    Object.assign(values, around.pictures, over.pictures, floor.pictures)
    shine(values.uKey, values.uBody)
    const still = before && camera.position.every((v, i) => v === before.camera.position[i]) && camera.forward.every((v, i) => v === before.camera.forward[i])
    const again = still && ++turn % fineness.every !== 0 && Math.abs(time - before.time) < 0.2
    if (again) return out.finish({ ...values, uFrame: frame % 64 }, parts, true)
    const near = before && Math.abs(time - before.time) < 0.5 && Math.hypot(...camera.position.map((v, i) => v - before.camera.position[i])) < 300
    if (!near) count = 0
    const passes = near ? 1 : fineness.warm
    for (let i = 0; i < passes; i++) {
      const jitter = HALTON[frame % 16], step = near ? time - before.time : 0
      out.clouds(marching, { ...values, uJitter: jitter, uFrame: frame % 64, uCount: count, uLast: near ? last : uNow, uGone: [wind[0] * step, 0, wind[1] * step] })
      frame++; count++
    }
    last = uNow; before = { time, camera }
    out.finish({ ...values, uFrame: frame % 64 }, parts)
  }
  return { gl, canvas, ready, draw, field: over.field, pictures: { ...around.pictures, ...over.pictures, ...floor.pictures } }
}
