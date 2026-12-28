// The shots. Each is a function of the time that says where the camera is, where it looks and what flies.
import { add, unit, mix, smooth } from '../gl.js'

const rad = Math.PI / 180
const sunAt = (height, round) => [Math.cos(height * rad) * Math.sin(round * rad), Math.sin(height * rad), -Math.cos(height * rad) * Math.cos(round * rad)]
const HIGH = 11000, SPEED = 236
// The first aircraft flies north, which is away from the camera's start: -z.
const craft = t => [0, HIGH, -SPEED * t]
const flight = (t, more = {}) => ({ position: craft(t), forward: [0, 0, -1], speed: SPEED, seed: 3, ...more })

const ask = new URLSearchParams(location.search), number = (name, or) => Number(ask.get(name) ?? or)

// where an aircraft is now that flew through a place `age` seconds ago
const since = (place, forward, speed, age) => add(place, unit(forward), speed * age)

export const SHOTS = {
  // a trail of any age from any side, with the camera at rest in the air: &age=10&far=80&round=90&high=0&sunhigh=35&sunround=60&fov=40
  look(t) {
    const age = number('age', 10), d = SPEED * age, far = number('far', 80), a = number('round', 90) * rad, h = number('high', 0) * rad, middle = [0, HIGH + number('y', -3 - 1.6 * Math.min(age, 110)), 0]
    return { eye: add(middle, [Math.sin(a) * Math.cos(h) * far, Math.sin(h) * far, Math.cos(a) * Math.cos(h) * far + t * 5]), look: add(middle, [0, 0, t * 5]), fov: number('fov', 40), sun: sunAt(number('sunhigh', 35), number('sunround', 60)), flights: [flight(0, { position: [0, HIGH, -d - SPEED * t], seed: number('seed', 3), until: 1500 })] }
  },
  // the aircraft alone, from all round: for whoever works on it
  round(t) {
    const at = craft(t), a = t * rad, far = 62
    return { eye: add(at, [Math.sin(a) * far, 8, -Math.cos(a) * far + 4]), look: add(at, [0, 0.5, 3]), fov: 46, sun: sunAt(38, 60), flights: [flight(t)] }
  },
  beside(t) {
    const at = craft(t), a = (64 + t * 8) * rad, far = 62
    return { eye: add(at, [Math.sin(a) * far, 7 + t * 0.5, Math.cos(a) * far - 6]), look: add(at, [-4, -4, 38 - 2 * t]), fov: 60, sun: sunAt(36, 70), flights: [flight(t)] }
  },
  behind(t) {
    const at = craft(t), k = smooth(0.4, 6, t)
    return { eye: add(at, [mix(12.5, -3, k), mix(-2.2, -30, k), mix(30, 300, k)]), look: add(at, [mix(8, -2, k), mix(-1.5, 6, k), mix(-10, 90, k)]), fov: 58, sun: sunAt(40, 130), flights: [flight(t)] }
  },
  along(t) {
    const back = SPEED * 120
    return { eye: [400, HIGH - 70, back - 150 * t], look: [-60, HIGH - 140, back - 330 - 150 * t], fov: 50, sun: sunAt(32, 70), flights: [flight(0)] }
  },
  above(t) {
    const at = craft(t)
    return { eye: add(at, [760, 1500, -900 - 60 * t]), look: add(at, [-180, 0, 2200]), fov: 50, sun: sunAt(44, 70), flights: [flight(t)] }
  },
  ground(t) {
    return {
      eye: [0, 2, 0], look: [-900, HIGH, -4300], fov: 46, exposure: 2, sun: sunAt(40, 200), flights: [
        { position: since([-3000 + 12 * t, HIGH - 900, -4700], [0.97, 0, -0.24], 200, 900), forward: unit([0.97, 0, -0.24]), speed: 200, seed: 12, from: 420, until: 1500, life: 1500, shear: [0.004, 0.003], unseen: true },
        { position: [1500 - 170 * t, HIGH, -3000 - 163 * t], forward: unit([-0.72, 0, -0.694]), speed: SPEED, seed: 5, until: 260 },
      ],
    }
  },
  // the sun stands 3 degrees over the horizon that one sees from up here, which is a little below level
  evening(t) {
    const at = craft(t)
    return { eye: add(at, [135, -40, 175 + t * 6]), look: add(at, [0, 0, 95]), fov: 50, sun: sunAt(-0.4, 296), exposure: 2.4, flights: [flight(t)] }
  },
  night(t) {
    const at = craft(t), a = (118 - t * 5) * rad
    return { eye: add(at, [Math.sin(a) * 84, 14, Math.cos(a) * 84 - 4]), look: add(at, [0, -1, 26]), fov: 50, sun: [0, -1, 0.2], moon: sunAt(38, 60), night: 1, exposure: 120, flights: [flight(t)] }
  },
}
