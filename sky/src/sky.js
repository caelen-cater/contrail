// The whole sky in one picture: air, clouds, land and sea, aircraft and their trails, weather, and the camera that sees it.
import { makeAir } from './air.js'
import { BLUE } from './blue.js'
import { CLOUDS, makeClouds, MOST } from './clouds/clouds.js'
import { makeBillows, makeVolumes } from './clouds/volumes.js'
import { FAR, FAR_GROUND, makeFar } from './far.js'
import { makeAircraft } from './flights/aircraft.js'
import { makeGrain } from './flights/grain.js'
import { makeTrails, QUALITY as TRAILS } from './flights/trail.js'
import { allLinked, book, flat, prepare, program, target, texture, whole, WHOLE } from './gl.js'
import { lightOf } from './light.js'
import { clamp, dot, EARTH, heightOf, invert, less, long, looking, mix, multiply, perspective, smooth, turned, unit, upOf, wrap } from './math.js'
import { makeGlare, makePicture } from './picture.js'
import { layIce, makeIce } from './weather/ice.js'
import { makeMotes } from './weather/motes.js'
import { complete, coverOf, wayOf } from './weather/weather.js'
import { World } from './world/world.js'

/**
 * The steps. inner: how large the picture is drawn, against the size it is shown in; often: rays into the clouds for one
 * pixel in often times often in every frame; steps, lights, shafts: places looked at along such a ray, towards the sun, and
 * in the air; samples: how often a pixel of anything solid is looked at; world, trails: the steps of those parts.
 */
export const QUALITY = {
  best: { inner: 1, often: 2, steps: 110, lights: 5, shafts: 12, samples: 4, air: 3, world: 3, trails: 'best', glare: 7 },
  good: { inner: 1, often: 4, steps: 96, lights: 4, shafts: 8, samples: 4, air: 3, world: 2, trails: 'good', glare: 7 },
  low: { inner: 2 / 3, often: 4, steps: 72, lights: 3, shafts: 6, samples: 2, air: 2, world: 1, trails: 'plain', glare: 6 },
  least: { inner: 1 / 2, often: 4, steps: 56, lights: 3, shafts: 4, samples: 0, air: 1, world: 0, trails: 'least', glare: 5 },
}
const NUDGES = { 1: [[0, 0]], 2: [[0, 0], [1, 1], [1, 0], [0, 1]], 4: [0, 10, 2, 8, 5, 15, 7, 13, 1, 11, 3, 9, 4, 14, 6, 12].map(i => [i % 4, i >> 2]) }
const halton = (i, base) => { let f = 1, r = 0; while (i > 0) { f /= base; r += f * (i % base); i = Math.floor(i / base) } return r }
const breath = () => new Promise(done => setTimeout(done))
const FARTHEST = 6e5
const COPY = 'uniform sampler2D light; layout(location = 0) out vec4 ink; void main() { ink = texelFetch(light, ivec2(gl_FragCoord.xy), 0); }'

const refuse = (why, words) => Object.assign(new Error(words), { why })
/** What the graphics card calls itself. */
function cardOf(gl) { const names = gl.getExtension('WEBGL_debug_renderer_info'); return String(gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) }

export async function makeSky(canvas, { quality = 'auto', seed = 7, parts = {}, fade = 1500, pause = breath, lap = () => {} } = {}) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' })
  if (!gl) throw refuse('webgl', 'This browser has no WebGL 2')
  if (!prepare(gl)) throw refuse('halffloat', 'This browser cannot draw into half floats')
  if (gl.getParameter(gl.MAX_3D_TEXTURE_SIZE) < 384 || gl.getParameter(gl.MAX_TEXTURE_SIZE) < 4096 || gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) < 64) throw refuse('small', 'This graphics card has no room for this sky')
  const card = cardOf(gl)
  if (quality === 'auto' && /swiftshader|llvmpipe|softpipe|lavapipe|basic render|software/i.test(card)) throw refuse('software', 'This computer has no graphics card for this sky')
  const has = { world: true, flights: true, weather: true, ...parts }, name = quality === 'auto' ? 'good' : quality, q = QUALITY[name], kept = book(gl)
  gl.disable(gl.DITHER)

  // Everything asks for its shaders first, so that the card can make them beside the page.
  const air = makeAir(gl, { step: q.air }), common = `${air.source} ${CLOUDS} ${MORE}`, far = makeFar(gl, q.world, seed)
  const clouds = makeClouds(gl, air, q), picture = makePicture(gl, { source: `${common} ${FAR} ${FAR_GROUND}` }), glare = makeGlare(gl, q.glare), copy = program(gl, WHOLE, COPY, 'copy'), billows = makeBillows(gl), volumes = makeVolumes(gl, billows), ice = makeIce(gl), noise = makeGrain(gl)
  const blue = texture(gl, { width: 64, format: 'r8', near: true, repeat: true, data: Uint8Array.from(atob(BLUE), c => c.charCodeAt(0)) })
  const scene = { width: 0, height: 0, near: 1, far: FARTHEST, frame: null }, few = target(gl, ['rgba16f', 'rgba16f'], { near: true }), light = target(gl, ['rgba16f']), deep = target(gl, ['depth32'], { near: true })
  let now = target(gl, ['rgba16f', 'rgba16f']), old = target(gl, ['rgba16f', 'rgba16f']), many = null, layers = [], shared = {}, last = null, frames = 0, size = [0, 0], inner = [0, 0], stopped = false

  const everything = { source: `${common} ${FAR} ${FAR_GROUND}`, values: () => shared }
  const craft = has.flights ? makeAircraft(gl, { air: everything }) : null, trails = has.flights ? makeTrails(gl, { air: everything, grain: noise.cubes, quality: TRAILS[q.trails] }) : null, motes = has.weather ? makeMotes(gl, { air: everything, grain: noise.cubes }) : null
  const world = has.world ? new World(gl, { air: everything, step: q.world, seed }) : null
  let since = 0 // when the world was there; it takes a second and a half to come in
  if (world) world.ready.then(() => { since = performance.now() })
  lap('asked'); await pause()
  await allLinked(gl, pause); lap('shaders')
  ice.make(); await pause()
  for (const _ of far.make()) await pause()
  for (const _ of billows.make()) await pause()
  for (const _ of noise.make()) await pause()
  lap('noise')

  const WAVES = 61000, arrays = Object.fromEntries(['cloudBox', 'cloudPart', 'cloudForm', 'cloudLook', 'cloudWind', 'cloudFade', 'cloudMoved'].map(name => [name, new Float32Array(4 * MOST)]))
  /** The layers of cloud, from the lowest to the highest, as the shaders want them. */
  const lay = ({ time: t, camera: { position: [x, y, z] }, weather }) => {
    layers.forEach(({ layer, layer: { less = 0, key }, plan: { scene: { across, bottom, top, base, floors }, form }, parts }, n) => {
      const put = (name, ...values) => arrays[name].set(values, 4 * n), way = wayOf(weather, layer, t), before = last?.ways.get(key) ?? way
      put('cloudBox', across, bottom, top, base); put('cloudPart', ...parts); put('cloudForm', form.size, form.push, form.soft, form.torn); put('cloudLook', form.thick, form.deep, form.flat, form.wide)
      put('cloudWind', wrap(-way[0], across), wrap(-way[1], across), wrap(-way[0], WAVES), wrap(-way[1], WAVES)); put('cloudFade', less, 0.5 / floors, form.ice ?? 1e6, 0)
      put('cloudMoved', ...(last ? [x - last.position[0] - way[0] + before[0], y - last.position[1], z - last.position[2] - way[1] + before[1]] : [0, 0, 0]), 0)
    })
    const { closed, leaks, sun, low, mean } = coverOf(weather), way = wayOf(weather, {}, t), ROUND = 64000 * 173
    const from = last, go = sheet => { const w = wayOf(weather, sheet, t), b = wayOf(from?.weather ?? weather, sheet, from?.time ?? t); return from ? [x - from.position[0] - w[0] + b[0], y - from.position[1], z - from.position[2] - w[1] + b[1]] : [0, 0, 0] }
    return { ...arrays, ...layIce(weather.sheets, sheet => wayOf(weather, sheet, t), go), cloudLayers: layers.length, cloudOver: [closed, leaks, sun, low], cloudMean: mean, cloudDrift: [wrap(-way[0], ROUND), wrap(-way[1], ROUND)] }
  }

  /** Makes room for a picture of this size, in pixels of the canvas. */
  const resize = (width, height) => {
    size = [width, height]; inner = [width, height].map(v => Math.max(1, Math.round(v * q.inner))); last = null
    const [w, h] = inner
    few.size(Math.ceil(w / q.often), Math.ceil(h / q.often)); now.size(w, h); old.size(w, h); light.size(w, h); deep.size(w, h); glare.size(w, h)
    if (many) { gl.deleteFramebuffer(many.frame); for (const b of many.buffers) gl.deleteRenderbuffer(b) }
    many = { frame: gl.createFramebuffer(), buffers: [] }
    gl.bindFramebuffer(gl.FRAMEBUFFER, many.frame)
    for (const [format, point] of [[gl.RGBA16F, gl.COLOR_ATTACHMENT0], [gl.DEPTH_COMPONENT32F, gl.DEPTH_ATTACHMENT]]) {
      const b = gl.createRenderbuffer(); many.buffers.push(b); gl.bindRenderbuffer(gl.RENDERBUFFER, b)
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, Math.min(q.samples, gl.getParameter(gl.MAX_SAMPLES)), format, w, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, point, gl.RENDERBUFFER, b)
    }
    Object.assign(scene, { width: w, height: h, frame: light.frame, depth: deep.texture })
  }

  /** A moment in the terms that every part understands. `piece` is a part of the picture, for a close look. */
  const frameOf = (moment, nudge = null) => {
    const { time = 0, camera, flights = [], piece } = moment, weather = complete(moment.weather, seed), { position, forward, up = [0, 1, 0], fov = 50, moves = [0, 0, 0] } = camera, [w, h] = inner, lit = lightOf(moment)
    const ground = world?.land ? position[1] - world.stand(position[0], position[2])[1] : heightOf(position), nearest = flights.reduce((d, f) => f.unseen ? d : Math.min(d, long(less(f.position, position)) - 45), 1e9)
    const near = camera.near ?? clamp(Math.min(ground * 0.04, nearest * 0.8), 0.4, 2e4), angle = fov * Math.PI / 180
    const view = looking(position, forward, up), projection = perspective(angle, piece ? piece[4] : w / h, near, FARTHEST + Math.min(1.9e6, 6 * heightOf(position)), piece)
    if (nudge) { projection[8] += nudge[0] * 2 / w; projection[9] += nudge[1] * 2 / h }
    const ahead = unit(forward)
    return {
      gl, time, step: 1 / 30, seed, view, projection, size: inner, ...lit, haze: weather.haze ?? 1, weather, flights,
      camera: { position, forward: ahead, up, fov: 2 * Math.atan(1 / projection[5]), near, far: FARTHEST + Math.min(1.9e6, 6 * heightOf(position)), exposure: lit.exposure, moves },
    }
  }

  const coming = () => !since ? 0 : fade > 0 ? smooth(0, fade, performance.now() - since) : 1
  let near = [], nearFor = [1e9, 0]
  const glows = ([x, , z]) => {
    if (!world?.land) return new Float32Array(24)
    if (Math.hypot(x - nearFor[0], z - nearFor[1]) > 1500) { near = Float32Array.from([...world.glows(x, z).flat(), ...new Array(24).fill(0)].slice(0, 24)); nearFor = [x, z] }
    return near
  }
  /** What every shader is given: the air, the clouds, the camera. */
  const give = frame => {
    const { camera: { position }, view, projection, weather, key } = frame, turn = turned(view), own = air.values(frame)
    const up = upOf(position), east = unit([1 - up[0] * up[0], -up[0] * up[1], -up[0] * up[2]]), south = [east[1] * up[2] - east[2] * up[1], east[2] * up[0] - east[0] * up[2], east[0] * up[1] - east[1] * up[0]]
    return Object.assign(shared, own, {
      keyTo: key.towards, keyLight: key.light, keyFlat: [dot(key.towards, east), dot(key.towards, up), dot(key.towards, south)], keyIsMoon: key === frame.moon ? 1 : 0,
      billows: billows.volume, ...far.values, worldThere: coming(), worldRim: world?.rim ? (world.rim[2] - world.rim[0]) / 2 : 1,
      towns: glows(position), townLight: smooth(0.1, 0.8, frame.night) * 0.0042 * frame.camera.exposure,
      fromClip: invert(projection), fromView: invert(turn), toClip: multiply(projection, turn), full: inner, few: [few.width, few.height], often: q.often,
      grain: undefined, ice: ice.picture, moonSun: moonSunOf(frame), starTurn: weather.stars ?? 0,
    })
  }

  /** The clouds of this frame: some new rays, put into what has gathered. */
  const drawClouds = frame => {
    const { position } = frame.camera, { toClip } = shared, spots = NUDGES[q.often], spot = spots[frames % spots.length], round = 1 + Math.floor(frames / spots.length) % 16
    const more = {
      ...shared, grain: blue, nudge: [spot[0] + halton(round, 2), spot[1] + halton(round, 3)], turn: frames % 1024, fresh: last ? 0 : 1, clipBefore: last?.clip ?? toClip, dimmer: last ? frame.camera.exposure / last.exposure : 1,
      still: last ? less(position, last.position) : [0, 0, 0],
    }
    flat(gl); few.bind(); clouds.march.use().set(more); whole(gl)
    now.bind(); clouds.settle.use().set({ ...more, light: few.textures[0], where: few.textures[1], before: old.textures[0], beforeWhere: old.textures[1] }); whole(gl)
    ;[now, old] = [old, now]
    shared.cloudsLight = old.textures[0]; shared.cloudsWhere = old.textures[1]
    last = { position: [...position], ways: new Map(layers.map(({ layer }) => [layer.key, wayOf(frame.weather, layer, frame.time)])), clip: toClip, exposure: frame.camera.exposure, weather: frame.weather, time: frame.time, forward: frame.camera.forward }; frames++
  }

  /** Everything that is not a cloud, into `light`. */
  const drawScene = (frame, cold) => {
    const [w, h] = inner, { flights, weather } = frame, seen = world && since > 0
    if (seen) world.prepare(frame, !cold)
    const back = () => { gl.bindFramebuffer(gl.FRAMEBUFFER, many.frame); gl.viewport(0, 0, w, h) }
    back(); gl.depthMask(true); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT)
    flat(gl); picture.behind.use().set(shared); whole(gl)
    if (seen) world.draw(frame)
    if (craft && flights.length) { craft.draw(frame, flights, back); craft.shine(frame, flights) }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, many.frame)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, light.frame); gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, deep.frame); gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.DEPTH_BUFFER_BIT, gl.NEAREST)
    scene.near = frame.camera.near; scene.far = frame.camera.far
    if (trails && flights.length) trails.draw(frame, flights.map(f => frame.night && !f.unseen ? { ...f, flash: craft.glow(frame, f) } : f), scene)
    if (motes) for (const it of weather.falls ?? []) motes.fall(frame, it, scene)
  }

  const finish = (frame, from = light.texture) => {
    const { glare: soft, few: small } = glare.draw(from)
    flat(gl); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, ...size)
    picture.film.use().set({ light: from, glare: soft, few: small, night: frame.night, larger: size[0] / inner[0], inner, adapt: frame.weather.adapt ?? [mix(0.20, 0.10, frame.night), 0.4] }); whole(gl)
  }

  const able = () => {
    if (stopped || gl.isContextLost() || !canvas.width || !canvas.height) return false
    if (size[0] !== canvas.width || size[1] !== canvas.height) resize(canvas.width, canvas.height)
    return true
  }
  /** Air, volumes and values for a moment. */
  const begin = (moment, cold, nudge = null) => {
    if (cold) last = null
    const frame = frameOf(moment, nudge), values = give(frame)
    layers = volumes.follow(frame.weather.layers.slice(0, MOST), frame.time, values.keyFlat, 2, cold || !!frame.weather.fast)
    Object.assign(shared, lay(frame), { shell: volumes.shell, cloudLamp: volumes.lamp })
    air.ready(frame, values)
    return frame
  }
  const cameFar = ({ time, camera: { position, forward } }) => !last || Math.abs(time - last.time) > 0.6 || long(less(position, last.position)) > Math.max(400, 0.2 * heightOf(position)) || dot(unit(forward), last.forward) < 0.92

  const sky = {
    gl, canvas, card, quality: name, cost: 0, 
    /** Fulfilled when the world below is there too. */
    whole: world ? world.ready : Promise.resolve(),
    get places() { return world?.land ? placesOf(world) : null },
    size(width, height) { if (width > 0 && height > 0 && (width !== size[0] || height !== size[1])) { canvas.width = width; canvas.height = height; resize(width, height) } },
    draw(moment) {
      if (!able()) return
      const cold = cameFar(moment), frame = begin(moment, cold)
      for (let i = cold ? q.often * q.often : 1; i > 0; i--) drawClouds(frame)
      drawScene(frame, cold)
      finish(frame)
    },
    /** The same picture, finished with many passes that each look a little beside the last, a slice at a time. */
    async still(moment, { passes = 16, budget = 12, signal } = {}) {
      if (!able()) return
      begin(moment, true)
      let from = performance.now()
      const rest = async () => { gl.flush(); if (performance.now() - from > budget) { await pause(); from = performance.now() } return able() && !signal?.aborted }
      const sum = target(gl, ['rgba16f']).size(...inner)
      for (let i = 0; i < passes; i++) {
        const frame = begin(moment, false, [halton(i + 1, 2) - 0.5, halton(i + 1, 3) - 0.5])
        for (let k = i ? 1 : q.often * q.often; k > 0; k--) { drawClouds(frame); if (!await rest()) return sum.forget() }
        drawScene(frame, i === 0)
        sum.bind(); flat(gl, 'over'); gl.blendColor(0, 0, 0, 1 / (i + 1)); gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA)
        copy.use().set({ light: light.texture }); whole(gl)
        if (!await rest()) return sum.forget()
      }
      finish(frameOf(moment), sum.texture); sum.forget(); last = null
    },
    /** How deep a place lies in a cloud, in metres, for a camera that looks for its way. */
    depth: (moment, [x, y, z]) => { const weather = complete(moment.weather, seed); return weather.layers.reduce((most, layer) => { const way = wayOf(weather, layer, moment.time ?? 0); return Math.max(most, volumes.depth(layer, x - way[0], heightOf([x, y, z]), z - way[1])) }, -420) },
    /** Where a place is in the picture: x and y in shares of it from the top left, how far away, and whether it lies ahead at all. */
    where(point) {
      const m = shared.toClip, v = less(point, shared.eye ?? [0, 0, 0]); if (!m) return null
      const [x, y, , w] = [0, 1, 2, 3].map(r => m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r])
      return { x: x / w * 0.5 + 0.5, y: 0.5 - y / w * 0.5, ahead: w > 0, far: long(v) }
    },
    /** What the display in the house shows: anything that a texture can be made of. */
    screen(source) { if (!world?.land || !source) return; const t = world.screen; gl.bindTexture(gl.TEXTURE_2D, t.texture); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, t.width, t.height, gl.RGBA, gl.UNSIGNED_BYTE, source); gl.generateMipmap(gl.TEXTURE_2D) },
    stop() { stopped = true; kept.drop() },
    get bytes() { return kept.bytes }, world,
  }
  return sky
}

// Two more questions that flights and weather ask: the light of sun or moon, whichever is the brighter, and how bright the
// surroundings are in a direction, which paint mirrors.
const MORE = `
uniform vec3 keyTo, keyLight;
vec3 keyAt(vec3 at) { return keyLight * lightAt(heightOf(at) * 1e-3, dot(upAt(at), keyTo)) * exposure; }
/** What seeps through a closed cover of cloud, onto a level surface below it. */
vec3 seeping(vec3 at) { vec3 up = upAt(at), sky = skyAt(at, up), all = keyAt(at) * max(dot(up, keyTo), 0.0) + sky; return cloudOver.y * mix(all, vec3(dot(all, vec3(0.3, 0.5, 0.2))) * vec3(0.96, 1.0, 1.06), 0.7); }
float covered(vec3 at) { return cloudOver.x * (1.0 - smoothstep(cloudOver.w, cloudOver.w + 700.0, heightOf(at))); }
vec3 skyUnder(vec3 at, vec3 n) { vec3 open = skyAt(at, n); float cover = covered(at); return cover > 0.0 ? mix(open, seeping(at) * (0.56 + 0.44 * dot(n, upAt(at))), cover) : open; }
vec3 skyInUnder(vec3 v) { vec3 open = skyIn(v); float cover = covered(eye); return cover > 0.0 ? mix(open, seeping(eye) / PI * (0.7 + 0.6 * max(0.0, dot(v, eyeUp.xyz))), cover) : open; }
#define skyAt skyUnder
#define skyIn skyInUnder
/** How bright a white, matt surface is that faces n, in the light of everything but the sun. */
vec3 whiteAt(vec3 at, vec3 n) { return skyAt(at, n) / PI; }
vec3 skyTo(vec3 at, vec3 way) {
  vec3 c = skyIn(way); float mu = dot(way, eyeUp.xyz), h = eyeUp.w * 1e-3;
  if (mu < edgeOf(h)) { vec3 up = eyeUp.xyz; float far = meets(h, mu, 0.0, false); c += (keyAt(eye - up * eyeUp.w) * max(dot(keyTo, up), 0.0) + skyAt(eye - up * eyeUp.w, up)) / PI * 0.07 * through(0.0, -mu); }
  return c;
}
`
/** Which way the lit side of the moon looks, in its own right, up and depth. */
function moonSunOf({ sun, moon }) {
  const m = moon.towards, s = sun.towards, side = unit([m[2], 0, -m[0]]), up = [m[1] * side[2] - m[2] * side[1], m[2] * side[0] - m[0] * side[2], m[0] * side[1] - m[1] * side[0]]
  return unit([dot(s, side), dot(s, up), dot(s, m)])
}
/** The places of the world, each with its position in metres and, where it has one, the way that it looks. */
function placesOf(world) {
  const { land } = world, { town, hill, home } = land, at = (x, z, above = 0) => world.stand(x, z, above), way = Math.atan2(town.x - hill.x, hill.z - town.z) * 180 / Math.PI, [wx, wy, wz] = world.home?.window ?? [home.x, home.y + 1.7, home.z]
  return {
    /** The display's own view: over town, bay and sea. `bearing` in degrees from north through east. */
    hill: { at: at(hill.x, hill.z, 40), bearing: way + 6 },
    /** High over the coast, with the sea to the left. */
    above: { at: [-1500, 10600, 0], bearing: 8 },
    home: { at: world.stand(home.x, home.z, 0, home.y), look: [home.look[0], 0, home.look[1]], window: world.stand(wx, wz, 0, wy) },
    town: { at: at(town.x, town.z) }, bay: { at: at(town.x - 1700, town.z + 350) },
  }
}
