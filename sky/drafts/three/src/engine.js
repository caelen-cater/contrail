import { DataTexture, Matrix4, NearestFilter, RedFormat, RepeatWrapping, UnsignedByteType, Vector2, Vector3, Vector4 } from 'three'
import { bendShell, makeBillows, makeLamp } from './billows.js'
import { makeClouds, makeSettle, makeTarget } from './clouds.js'
import { blueNoise } from './noise.js'
import { makeShell, SCENES } from './weather.js'

// The steps. inner: how large the picture is drawn, against the size it is shown in; often: rays for one pixel in often
// times often in every frame; steps, lights, shafts: places looked at along a ray, towards the sun, and in the air.
export const QUALITY = {
  best: { inner: 1, often: 2, steps: 110, lights: 5, shafts: 12 },
  good: { inner: 1, often: 4, steps: 96, lights: 4, shafts: 8 },
  low: { inner: 2 / 3, often: 4, steps: 72, lights: 3, shafts: 6 },
  least: { inner: 1 / 2, often: 4, steps: 56, lights: 3, shafts: 4 },
}
const NUDGES = { 1: [[0, 0]], 2: [[0, 0], [1, 1], [1, 0], [0, 1]], 4: [0, 10, 2, 8, 5, 15, 7, 13, 1, 11, 3, 9, 4, 14, 6, 12].map(i => [i % 4, i >> 2]) }
const halton = (i, base) => { let f = 1, r = 0; while (i > 0) { f /= base; r += f * (i % base); i = Math.floor(i / base) } return r }

export function makeEngine({ renderer, camera, tables, shot, quality, seed, lap = () => {} }) {
  const scene = SCENES[shot.scene], q = typeof quality === 'string' ? QUALITY[quality] : quality, sun = new Vector3(...(shot.night ? shot.moon : shot.sun))
  const shell = makeShell(scene, seed ?? shot.seed ?? 11, shot.hero)
  lap('shell')
  const billows = makeBillows(renderer)
  bendShell(renderer, shell, billows)
  shot.prepare?.(shell)
  const lamp = makeLamp(renderer, shell, scene.grid / 2, scene.floors)
  lap('billows')
  lamp.bake(sun)
  lap('lamp')
  const noise = new DataTexture(Uint8Array.from(blueNoise(), v => v >> 4), 64, 64, RedFormat, UnsignedByteType)
  noise.minFilter = noise.magFilter = NearestFilter; noise.wrapS = noise.wrapT = RepeatWrapping; noise.needsUpdate = true
  const u = {
    shell: { value: shell.texture }, billows: { value: billows.texture }, lamp: { value: lamp.texture }, grain: { value: noise },
    box: { value: new Vector4(scene.across, scene.bottom, scene.top, scene.base) }, thick: { value: 0.15 }, sunTowards: { value: sun },
    fromClip: { value: camera.projectionMatrixInverse }, fromView: { value: new Matrix4() }, eye: { value: new Vector3() }, drift: { value: new Vector2() },
    full: { value: new Vector2() }, few: { value: new Vector2() }, nudge: { value: new Vector2() }, often: { value: q.often }, turn: { value: 0 }, ground: { value: 0.1 },
    clipBefore: { value: new Matrix4() }, moved: { value: new Vector3() }, fresh: { value: 1 },
    light: { value: null }, where: { value: null }, before: { value: null }, beforeWhere: { value: null },
  }
  const pick = names => Object.fromEntries(names.map(name => [name, u[name]]))
  const clouds = makeClouds(tables, pick(['shell', 'billows', 'lamp', 'grain', 'box', 'thick', 'sunTowards', 'fromClip', 'fromView', 'eye', 'drift', 'full', 'nudge', 'often', 'turn', 'ground']), q)
  const settle = makeSettle(pick(['light', 'where', 'before', 'beforeWhere', 'fromClip', 'fromView', 'clipBefore', 'moved', 'full', 'few', 'nudge', 'often', 'fresh']))
  let few, now, old, frame = 0
  const last = { position: new Vector3(), clip: new Matrix4(), drift: new Vector2(), t: 0 }
  const wrap = x => ((x % scene.across) + scene.across) % scene.across
  return {
    uniforms: u, shell, scene, inner: q.inner,
    size(w, h) {
      few?.dispose(); now?.dispose(); old?.dispose()
      few = makeTarget(Math.ceil(w / q.often), Math.ceil(h / q.often)); now = makeTarget(w, h); old = makeTarget(w, h)
      for (const t of few.textures) t.minFilter = t.magFilter = NearestFilter
      u.full.value.set(w, h); u.few.value.set(few.width, few.height); u.fresh.value = 1
    },
    // How far a camera is inside a cloud, 0 to 1, and how far it has come since the last frame.
    within: t => { const { x, y, z } = camera.position, d = shell.depth(x - shot.wind[0] * t, y, z - shot.wind[1] * t); const s = Math.min(1, Math.max(0, (d + 10) / 110)); return s * s * (3 - 2 * s) },
    moved: u.moved.value,
    // Forgets what has gathered, after a jump.
    forget() { u.fresh.value = 1 },
    draw(t, pass = () => {}) {
      const { position } = camera, wind = [shot.wind[0] * t, shot.wind[1] * t]
      // The origin of the shaders lies on the ground under the eye. Clouds stand still in the air, and the air moves.
      u.eye.value.set(0, position.y, 0)
      u.drift.value.set(wrap(position.x - wind[0]), wrap(position.z - wind[1]))
      u.fromView.value.extractRotation(camera.matrixWorld)
      const moved = u.moved.value.set(position.x - wind[0] + last.drift.x, position.y, position.z - wind[1] + last.drift.y).sub(last.position)
      const nudges = NUDGES[q.often], spot = nudges[frame % nudges.length], round = Math.floor(frame / nudges.length)
      u.nudge.value.set(spot[0] + halton(1 + round % 16, 2), spot[1] + halton(1 + round % 16, 3))
      u.turn.value = frame % 1024
      clouds.draw(renderer, few); pass('clouds')
      u.light.value = few.textures[0]; u.where.value = few.textures[1]
      u.before.value = old.textures[0]; u.beforeWhere.value = old.textures[1]
      settle.draw(renderer, now); pass('settle')
      ;[now, old] = [old, now]
      const rotation = new Matrix4().extractRotation(camera.matrixWorld).invert()
      last.position.copy(position); last.drift.set(...wind); last.clip.multiplyMatrices(camera.projectionMatrix, rotation)
      u.clipBefore.value.copy(last.clip); u.fresh.value = 0; frame++
      return old.textures
    },
  }
}
