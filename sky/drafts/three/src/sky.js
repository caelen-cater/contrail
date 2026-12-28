import { EARTH, fillAir } from './air.js'
import { facing, invert, makeTarget, makeTexture, multiply, Pass, prepare } from './card.js'
import { cloudShader, makeClouds, makeSettle } from './clouds.js'
import { blueNoise } from './noise.js'
import { makeCirrus, makeFilm, makeGlare, makePicture, makeVeil } from './picture.js'
import { depthIn, makeVolumes } from './volumes.js'
import { makeTowers, SCENES } from './weather.js'

// The steps. inner: how large the picture is drawn, against the size it is shown in; often: rays for one pixel in often
// times often in every frame; steps, lights, shafts: places looked at along a ray, towards the sun, and in the air;
// orders: how often light is scattered in the tables of the air, which costs only at the start; glare: how wide it is.
export const QUALITY = {
  best: { inner: 1, often: 2, steps: 110, lights: 5, shafts: 12 },
  good: { inner: 1, often: 4, steps: 96, lights: 4, shafts: 8 },
  low: { inner: 2 / 3, often: 4, steps: 72, lights: 3, shafts: 6, orders: 3 },
  least: { inner: 1 / 2, often: 4, steps: 56, lights: 3, shafts: 4, orders: 2, glare: 5 },
  few: { inner: 0.4, often: 4, steps: 48, lights: 2, shafts: 3, orders: 2, glare: 4 },
}
const NUDGES = { 1: [[0, 0]], 2: [[0, 0], [1, 1], [1, 0], [0, 1]], 4: [0, 10, 2, 8, 5, 15, 7, 13, 1, 11, 3, 9, 4, 14, 6, 12].map(i => [i % 4, i >> 2]) }
const halton = (i, base) => { let f = 1, r = 0; while (i > 0) { f /= base; r += f * (i % base); i = Math.floor(i / base) } return r }

// weather: { scene, seed, hero, wind: [east, south] in m/s, icy: 0 to 1, haze, living: whether clouds come and go }, quality: a name from QUALITY or such an
// object, pause: called between the pieces of work at the start, so that a page stays alive, lap: called with the name
// of each piece when it is done, air: tables that are there already.
export async function makeSky(gl, { weather, sun, quality = 'best', air = null, pause = () => {}, lap = () => {} }) {
  if (!prepare(gl)) throw new Error('This browser cannot draw into half floats')
  const q = typeof quality === 'string' ? QUALITY[quality] : quality, { wind = [0, 0] } = weather
  const scene = typeof weather.scene === 'string' ? SCENES[weather.scene] : weather.scene
  if (!air) {
    const making = fillAir(gl, { haze: weather.haze, orders: q.orders }); let step
    while (!(step = making.next()).done) await pause()
    air = step.value
  }
  lap('air')
  const plan = makeTowers(scene, weather.seed, weather.hero, weather.living), volumes = makeVolumes(gl, plan)
  lap('towers'); await pause()
  volumes.all(weather.time ?? 0, sun); lap('volumes'); await pause()
  const grain = makeTexture(gl, { width: 64, height: 64, format: 'r8', data: Uint8Array.from(blueNoise(), v => v >> 4), smooth: false, wrap: 'repeat' })

  // What more than one shader asks for. The origin of the shaders lies on the ground under the eye: numbers stay small
  // there, wherever on earth it is. Clouds stand still in the air, and `drift` is where that air has got to.
  const u = {
    shell: { get value() { return volumes.shell } }, billows: volumes.billows, lamp: { get value() { return volumes.lamp } }, box: [scene.across, scene.bottom, scene.top, scene.base], thick: 0.15, sunTowards: { value: sun },
    fromClip: { value: null }, fromView: { value: null }, eye: { value: [0, 0, 0] }, drift: { value: [0, 0] }, full: { value: [1, 1] },
    grain, few: { value: [1, 1] }, nudge: { value: [0, 0] }, often: q.often, turn: { value: 0 },
    clipBefore: { value: null }, moved: { value: [0, 0, 0] }, fresh: { value: 1 }, light: { value: null }, where: { value: null }, before: { value: null }, beforeWhere: { value: null },
  }
  const clouds = makeClouds(air, u, q), settle = makeSettle(u), veil = makeVeil(air, u), picture = makePicture(air, true, u), film = makeFilm(), glare = makeGlare(gl, q.glare ?? 6)
  for (const p of [clouds, settle, veil, picture, film]) p.start(gl)
  picture.given.cirrus = makeCirrus(gl); picture.given.icy = weather.icy ?? 0
  lap('cirrus'); await pause()
  for (const p of [clouds, settle, veil, picture, film]) { p.link(gl); await pause() }
  lap('shaders')

  let coming = null, haste = 2, few, now, old, veils, light, shown = [0, 0], frames = 0, last = null
  const wrap = x => ((x % scene.across) + scene.across) % scene.across
  const sky = {
    quality: q,
    // How deep a place lies inside a cloud, in metres, at the time that is shown.
    depth: (x, y, z) => depthIn(plan, x, y, z),
    size(width, height) {
      const [w, h] = [width, height].map(x => Math.round(x * q.inner))
      for (const t of [few, now, old, veils, light]) t?.dispose()
      few = makeTarget(gl, { width: Math.ceil(w / q.often), height: Math.ceil(h / q.often), count: 2, smooth: false })
      now = makeTarget(gl, { width: w, height: h, count: 2 }); old = makeTarget(gl, { width: w, height: h, count: 2 })
      veils = makeTarget(gl, { width: Math.ceil(w / 6), height: Math.ceil(h / 6), count: 4 }); light = makeTarget(gl, { width: w, height: h })
      ;['veilSky', 'veilAir', 'veilLeft', 'veilMirror'].forEach((name, i) => { picture.given[name] = veils.textures[i] })
      glare.size(w, h)
      shown = [width, height]; u.full.value = [w, h]; u.few.value = [few.width, few.height]
      Object.assign(film.given, { larger: width / w, inner: [w, h] })
      last = null
    },
    // Forgets what has gathered, after a jump of the camera.
    forget() { last = null },
    // The sun has moved on. The sky follows at once, the shade inside the clouds some frames later: its volume is made anew
    // beside the pictures, `pieces` of it in every frame.
    turnTo(towards, pieces = 2) { u.sunTowards.value = towards; coming = towards; haste = pieces },

    // frame: { time, view, projection (lists of 16), camera: { position, exposure }, night }. `then` draws what else is in the sky into
    // the light, before the glare and the film; `whole`: living clouds as they are at this very moment, for time that runs
    // fast; `done` is told when a pass is over.
    draw(frame, { target = null, then = null, whole = false, done = () => {} } = {}) {
      const { time: t, camera: { position, exposure = 5 }, night = 0 } = frame, way = [wind[0] * t, wind[1] * t]
      if (plan.living && t !== volumes.made && (whole || Math.abs(t - volumes.made) > 40)) { volumes.all(t, u.sunTowards.value); coming = null }
      else if (coming || (plan.living && t - volumes.made > 1)) { if (volumes.some(t, u.sunTowards.value, haste)) coming = null }
      const turn = Float64Array.from(frame.view); turn[12] = turn[13] = turn[14] = 0
      u.fromClip.value = invert(frame.projection); u.fromView.value = invert(turn)
      u.eye.value = [0, position[1], 0]; u.drift.value = [wrap(position[0] - way[0]), wrap(position[2] - way[1])]
      const clip = multiply(frame.projection, turn)
      u.fresh.value = last ? 0 : 1; u.clipBefore.value = last?.clip ?? clip
      u.moved.value = last ? [position[0] - way[0] - last.position[0] + last.way[0], position[1] - last.position[1], position[2] - way[1] - last.position[2] + last.way[1]] : [0, 0, 0]
      const spots = NUDGES[q.often], spot = spots[frames % spots.length], round = 1 + Math.floor(frames / spots.length) % 16
      u.nudge.value = [spot[0] + halton(round, 2), spot[1] + halton(round, 3)]; u.turn.value = frames % 1024
      clouds.draw(gl, few); done('clouds')
      ;[u.light.value, u.where.value] = few.textures; [u.before.value, u.beforeWhere.value] = old.textures
      settle.draw(gl, now); done('settle')
      ;[now, old] = [old, now]
      last = { position: [...position], way, clip }; frames++

      // Within a cloud vapour passes the lens; the eye has begun to open before that.
      const deep = position[1] < scene.bottom - 450 || position[1] > scene.top + 450 ? -420 : sky.depth(position[0] - way[0], position[1], position[2] - way[1]), rise = (a, b) => { const s = Math.min(1, Math.max(0, (deep - a) / (b - a))); return s * s * (3 - 2 * s) }, within = rise(-10, 100), eye = rise(-380, 80)
      Object.assign(picture.given, { cloudsLight: old.textures[0], cloudsWhere: old.textures[1], place: [position[0], position[2]], high: [9500, (22 * t / 62000) % 1], night, within, gone: u.moved.value })
      veil.draw(gl, veils); done('veil')
      picture.draw(gl, light); done('picture')
      then?.(light, old.textures)
      Object.assign(film.given, { light: light.texture, glare: glare.draw(light.texture), all: glare.all, exposure, night, eye }); done('glare')
      film.draw(gl, target, 0, shown); done('film')
    },

    // For everything else that is drawn into this sky: sunlight, light from the sky, the air in front, and the shade of clouds.
    // Places are in metres from the camera's start; `cloudsBefore` is how much a place is hidden by clouds in front of it.
    parts: {
      defines: air.defines, given: { ...air.given, ...u, cloudsLight: { get value() { return old.textures[0] } }, cloudsWhere: { get value() { return old.textures[1] } }, stand: { get value() { return last.position } } },
      shader: `${air.shader}${cloudShader}
uniform vec3 eye, stand; uniform vec2 drift; uniform sampler2D cloudsLight, cloudsWhere;
vec3 fromCentre(vec3 at) { return (vec3(at.x - stand.x, at.y + EARTH, at.z - stand.z)) * 0.001; }
vec3 sunAt(vec3 at) { vec3 sky; return GetSunAndSkyScalarIrradiance(fromCentre(at), sunTowards, sky); }
vec3 skyAt(vec3 at, vec3 normal) { vec3 sky; GetSunAndSkyIrradiance(fromCentre(at), normal, sunTowards, sky); return sky; }
vec4 airTo(vec3 at) { vec3 left; vec3 air = GetSkyRadianceToPoint(vec3(0.0, eye.y + EARTH, 0.0) * 0.001, fromCentre(at), 0.0, sunTowards, left); return vec4(air, dot(left, vec3(0.3, 0.5, 0.2))); }
float shadeAt3(vec3 at) { return shadeAt(vec3(at.x - stand.x + drift.x, at.y, at.z - stand.z + drift.y)); }
float cloudsBefore(vec2 uv, vec3 at) { float far = distance(vec3(at.x - stand.x, at.y, at.z - stand.z), eye) * 0.001; return texture(cloudsWhere, uv).a < far ? texture(cloudsLight, uv).a : 0.0; }
`,
    },
    dispose() { for (const p of [clouds, settle, veil, picture, film]) p.dispose(gl); for (const t of [few, now, old, veils, light, grain, volumes]) t?.dispose() },
  }
  return sky
}
export { EARTH, facing }
