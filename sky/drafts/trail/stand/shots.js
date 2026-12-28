// The shots. Each is a function of the time that says where the camera is, where it looks and what flies.
import { add, times, mix, smooth, clamp } from '../gl.js'

const rad = Math.PI / 180
const sunAt = (height, round) => [Math.cos(height * rad) * Math.sin(round * rad), Math.sin(height * rad), -Math.cos(height * rad) * Math.cos(round * rad)]
const HIGH = 11000, SPEED = 236
// The first aircraft flies north, which is away from the camera's start: -z.
const craft = t => [0, HIGH, -SPEED * t]
const flight = (t, more = {}) => ({ position: craft(t), forward: [0, 0, -1], speed: SPEED, seed: 3, ...more })

const ask = new URLSearchParams(location.search), number = (name, or) => Number(ask.get(name) ?? or)

export const SHOTS = {
  // a trail of any age from any side, with the camera at rest in the air: &age=10&far=80&round=90&high=0&sunhigh=35&sunround=60&fov=40
  look(t) {
    const age = number('age', 10), d = SPEED * age, far = number('far', 80), a = number('round', 90) * rad, h = number('high', 0) * rad, middle = [0, HIGH + number('y', -3 - 1.6 * Math.min(age, 110)), 0]
    return { eye: add(middle, [Math.sin(a) * Math.cos(h) * far, Math.sin(h) * far, Math.cos(a) * Math.cos(h) * far + t * 5]), look: add(middle, [0, 0, t * 5]), fov: number('fov', 40), sun: sunAt(number('sunhigh', 35), number('sunround', 60)), flights: [flight(0, { position: [0, HIGH, -d - SPEED * t], seed: number('seed', 3) })] }
  },
  // the aircraft alone, from all round: for whoever works on it
  round(t) {
    const at = craft(t), a = t * rad, far = 62
    return { eye: add(at, [Math.sin(a) * far, 8, -Math.cos(a) * far + 4]), look: add(at, [0, 0.5, 3]), fov: 46, sun: sunAt(38, 60), flights: [flight(t)] }
  },
  beside(t) {
    const at = craft(t), a = (58 + t * 9) * rad, far = 74
    return { eye: add(at, [Math.sin(a) * far, 9 + t * 0.6, Math.cos(a) * far]), look: add(at, [0, -2, 26]), fov: 46, sun: sunAt(34, 128), flights: [flight(t)] }
  },
  behind(t) {
    const at = craft(t), k = smooth(0, 6, t), back = mix(62, 330, k), down = mix(-1, -46, k)
    return { eye: add(at, [mix(13, 34, k), down, back]), look: add(at, [mix(6, 0, k), mix(-1, -8, k), mix(0, 40, k)]), fov: 50, sun: sunAt(38, 215), flights: [flight(t)] }
  },
  along(t) {
    const age = 120, back = SPEED * age
    return { eye: [400, HIGH - 60, back - 170 * t], look: [-60, HIGH - 118, back - 330 - 170 * t], fov: 50, sun: sunAt(32, 70), flights: [{ ...flight(t), position: [0, HIGH, -SPEED * t] }] }
  },
  above(t) {
    const at = craft(t)
    return { eye: add(at, [900, 1500, -300 - 40 * t]), look: add(at, [-250, 0, 1900]), fov: 48, sun: sunAt(40, 250), flights: [flight(t)] }
  },
  ground(t) {
    return {
      eye: [0, 2, 0], look: [-2500, HIGH, -9000], fov: 46, sun: sunAt(38, 95), flights: [
        { position: [30000 + 200 * t, HIGH - 700, -11200], forward: [1, 0, 0], speed: 200, seed: 12, from: 130, until: 1500, unseen: true, life: 1500, shear: [0.004, 0.003] },
        { position: [-900 - 170 * t, HIGH, -9200 + 150 * t], forward: [-0.75, 0, 0.661], speed: SPEED, seed: 5, until: 260 },
      ],
    }
  },
  evening(t) {
    const at = craft(t)
    return { eye: add(at, [150, -46, 190 + t * 6]), look: add(at, [0, -6, 120]), fov: 50, sun: sunAt(0.6, 300), exposure: 1.5, flights: [flight(t)] }
  },
  night(t) {
    const at = craft(t), a = (130 - t * 6) * rad
    return { eye: add(at, [Math.sin(a) * 95, 20, -Math.cos(a) * 95 + 30]), look: add(at, [0, 0, 40]), fov: 48, sun: [0, -1, 0.2], moon: sunAt(42, 120), night: 1, exposure: 700, flights: [flight(t)] }
  },
}
