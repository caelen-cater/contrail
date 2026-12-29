// The whole sky in one picture: air, clouds, land and sea, aircraft and their trails, weather, and the camera that sees it.
import { makeAir } from './air.js'
import { BLUE } from './blue.js'
import { makeClock } from './clock.js'
import { CLOUDS, makeClouds, MOST } from './clouds/clouds.js'
import { makeBillows, makeVolumes } from './clouds/volumes.js'
import { FAR, FAR_GROUND, LAID, makeFar } from './far.js'
import { makeAircraft } from './flights/aircraft.js'
import { makeGather } from './gather.js'
import { makeGrain } from './flights/grain.js'
import { makeTrails, QUALITY as TRAILS } from './flights/trail.js'
import { allLinked, book, breather, flat, lost as taken, pacer, passed, prepare, program, staged, target, texture, whole, WHOLE } from './gl.js'
import { lightOf } from './light.js'
import { clamp, dot, EARTH, heightOf, invert, less, long, looking, mix, multiply, perspective, smooth, turned, unit, upOf, wrap } from './math.js'
import { makeGlare, makePicture } from './picture.js'
import { CALM, makeJudge } from './judge.js'
import { placesOf } from './places.js'
import { makeHeaven, starsOf } from './weather/heaven.js'
import { layIce, makeIce } from './weather/ice.js'
import { flashes, makeLightning, stormsOf } from './weather/lightning.js'
import { makeMist, shaftsOf } from './weather/mist.js'
import { makeMotes } from './weather/motes.js'
import { complete, coverOf, paceOf, wayOf } from './weather/weather.js'
import { World } from './world/world.js'

/**
 * The steps. most: with how many pixels the picture is drawn, where it is shown with more; clouds: how large that of the clouds is against it; land: how large the land is drawn against
 * that, before it gathers, landSamples: with how many samples for a pixel; often: rays into clouds and trails for one pixel in often times often in every frame; steps, lights,
 * shafts: places looked at along such a ray, towards the sun, and in the air; samples: how often a pixel of an aircraft is
 * looked at; world, trails, air: the steps of those parts; phases: over how many frames a picture is spread while the camera stands still;
 * turns: 2 when clouds and land are drawn in turn while it moves; veils: how much smaller the thin ice is drawn; shadow: the side of the picture that an aircraft's own shadow comes from;
 * near: what land and landSamples are for a camera close to the ground, where houses and trees have rims that one sees.
 */
export const QUALITY = {
  best: { most: 3.7e6, clouds: 0.85, land: 0.7, landSamples: 2, often: 3, grid: 320, steps: 110, lights: 5, shafts: 12, samples: 4, air: 3, world: 2, trails: 'best', glare: 7, phases: 5, turns: 2, veils: 2, shadow: 2048, near: [0.85, 4] },
  good: { most: 1.55e6, clouds: 0.75, land: 0.58, landSamples: 0, often: 3, grid: 320, steps: 84, lights: 4, shafts: 7, samples: 4, air: 2, world: 1, trails: 'good', glare: 7, phases: 6, turns: 2, veils: 2, shadow: 2048, near: [0.75, 4] },
  low: { most: 0.7e6, clouds: 0.72, land: 0.6, landSamples: 0, often: 3, grid: 256, steps: 64, lights: 3, shafts: 5, samples: 2, air: 1, world: 1, trails: 'plain', glare: 6, phases: 6, turns: 2, veils: 3, shadow: 1024, near: [0.7, 2] },
  least: { most: 0.34e6, clouds: 0.7, land: 0.62, landSamples: 0, often: 4, grid: 192, steps: 48, lights: 2, shafts: 4, samples: 2, air: 0, world: 0, trails: 'least', glare: 5, phases: 6, turns: 2, veils: 3, shadow: 1024, near: [0.62, 0] },
}
const NUDGES = { 1: [[0, 0]], 2: [[0, 0], [1, 1], [1, 0], [0, 1]], 3: [4, 0, 8, 2, 6, 1, 7, 3, 5].map(i => [i % 3, Math.floor(i / 3)]), 4: [0, 10, 2, 8, 5, 15, 7, 13, 1, 11, 3, 9, 4, 14, 6, 12].map(i => [i % 4, i >> 2]), 5: Array.from({ length: 25 }, (_, k) => k * 7 % 25).map(i => [i % 5, Math.floor(i / 5)]) }
const halton = (i, base) => { let f = 1, r = 0; while (i > 0) { f /= base; r += f * (i % base); i = Math.floor(i / base) } return r }
const breath = () => new Promise(done => setTimeout(done))
const FARTHEST = 6e5
const LOW = 170                                         // metres over the ground under which houses and trees have rims that one sees
const PASSING = 0.012                                   // the share of that height which the camera goes in a frame when what it passes moves too far for a picture that is a frame old
const COLD = 5 // so many pictures of the land are gathered at once after a jump
const COPY = 'uniform sampler2D light; layout(location = 0) out vec4 ink; void main() { ink = texelFetch(light, ivec2(gl_FragCoord.xy), 0); }'

const refuse = (why, words) => Object.assign(new Error(words), { why })
/** Whether a moment can be drawn. A number that is none would stay in all that gathers, and the picture would be black from then on. */
const sound = ({ time = 0, camera, sun, moon, exposure = 1 }) => [time, ...camera.position, ...camera.forward, camera.fov ?? 50, ...sun.towards, ...(moon?.towards ?? []), moon?.lit ?? 1, exposure].every(Number.isFinite)
/** What the graphics card calls itself. */
function cardOf(gl) { const names = gl.getExtension('WEBGL_debug_renderer_info'); return String(gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) }

/** All that is on the card, for one life of it. `prepare` has to be awaited before anything is drawn. */
function build(canvas, gl, { name, portion = 1, room = 1, demands = false, gently = false, seed, parts, fade, pause, lap }) {
  const has = { world: true, flights: true, weather: true, ...parts }, kept = book(gl)
  let q = QUALITY[name]
  gl.disable(gl.DITHER)

  // Everything says here which shaders it needs. The card makes them beside the page: those of the patterns, then those of
  // every picture, and then the stages, each of which is only drawn once it is there.
  const air = makeAir(gl, { step: q.air }), common = `${air.source} ${CLOUDS} ${MORE}`, list = book(gl); list.stage = 'pattern'
  const far = makeFar(gl, q.world, seed), billows = makeBillows(gl), ice = makeIce(gl), stage = (it, make) => staged(gl, it, make); list.stage = ''
  const clouds = makeClouds(gl, air), picture = makePicture(gl, { source: `${common} ${FAR} ${FAR_GROUND}` }), glare = makeGlare(gl, q.glare), copy = staged(gl, 'flights', () => program(gl, WHOLE, COPY, 'copy')), gather = makeGather(gl, common), heaven = makeHeaven(gl, { source: common }), volumes = makeVolumes(gl, billows, { grid: q.grid })
  const blue = texture(gl, { width: 64, format: 'r8', near: true, repeat: true, data: Uint8Array.from(atob(BLUE), c => c.charCodeAt(0)) })
  const two = more => target(gl, ['rgba16f', 'rgba16f'], more), pair = () => [two(), two()]
  // What gathers has two pictures, the one of now and the one before, and a small one with the new rays of a frame.
  const few = two({ near: true }), thin = two({ near: true }), land = target(gl, ['rgba16f', 'depth32'], { near: true }), cloudy = pair(), solid = pair(), trailing = pair(), glass = target(gl, ['rgba16f', 'rgba16f'], { levels: true }), veil = two()
  const light = target(gl, ['rgba16f', 'rg16f']), scene = { width: 0, height: 0, frame: null, far: null }
  let over = null, idle = 0, layers = [], shared = { trailsLight: blue, trailsFar: blue }, last = null, frames = 0, size = [0, 0], inner = [0, 0], cloudSize = [0, 0], stopped = false
  const everything = { source: common, values: () => shared }, below = { source: `${common} ${LAID}`, corners: `${common} uniform float worldThere;`, values: () => shared }
  const noise = has.flights || has.weather ? stage('grain', () => makeGrain(gl)) : null
  const [craft, trails] = has.flights ? stage('flights', () => [makeAircraft(gl, { air: everything, shadow: q.shadow }), makeTrails(gl, { air: everything, grain: noise.cubes, quality: TRAILS[q.trails] })]) : []
  const [motes, mist, lightning] = has.weather ? stage('weather', () => [makeMotes(gl, { air: everything, grain: noise.cubes }), makeMist(gl, { source: `${common} ${FAR}` }), makeLightning(gl, everything)]) : []
  const world = has.world ? stage('world', () => new World(gl, { air: below, step: q.world, seed })) : null
  const since = {} // when a stage was there; it takes a second and a half to come in
  const there = name => since[name] !== undefined, coming = name => !there(name) ? 0 : fade > 0 ? smooth(0, fade, performance.now() - since[name]) : 1
  const wholeWorld = world?.ready.then(async () => { if (gently) await rehearse(building()); since.world = performance.now() }); wholeWorld?.catch(() => {})
  lap('asked')

  const linked = (...stages) => allLinked(gl, it => stages.includes(it.stage)), paced = async makers => { const pace = pacer(gl); for (const make of makers) for (const _ of make()) await pace() }
  let grained = null
  const stages = {
    async clouds() { await linked('clouds'); since.clouds = performance.now(); lap('clouds') },
    grain: () => grained ??= linked('grain').then(() => paced([noise.make])),
    async flights() { await stages.grain(); await linked('flights'); await paced([craft.make]); if (gently) await rehearse(flying()); since.flights = performance.now(); lap('flights') },
    async weather() { await stages.grain(); await linked('weather'); since.weather = performance.now(); lap('weather') },
  }
  /** Which stages a picture cannot do without: clouds, unless one looks down from the edge of space, an aircraft close by, rain, fog, a storm. */
  const needs = moment => {
    if (!moment) return ['clouds', 'flights', 'weather'].filter(name => has[name] ?? true)
    const { falls = [], fog, veil, shafts = [], layers: all } = complete(moment.weather, seed), near = (moment.flights ?? []).some(f => !f.unseen && long(less(f.position, moment.camera.position)) < 4000)
    return [heightOf(moment.camera.position) < 9.5e4 && 'clouds', has.flights && near && 'flights', has.weather && (falls.some(it => it.amount > 0.01) || fog?.sight || veil?.sight || shafts.length || all.some(it => it.kind === 'storm' || it.rains > 0)) && 'weather'].filter(Boolean)
  }
  /** Some browsers draw with the processor and do not say so. The first pattern takes a weak card half a second, and a processor many. */
  const proof = async () => {
    kept.hold = true; const from = performance.now(); ice.make(); const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    while (!passed(gl, fence) && performance.now() - from < 5000 && !gl.isContextLost()) await breath()
    gl.deleteSync(fence); kept.hold = false; lap('proof'); if (performance.now() - from > 4500) throw refuse('software', 'This browser draws with the processor')
  }
  let rest = null // what comes beside the pictures
  /** Fulfilled when this moment can be drawn: with all that is seen close by in it, and the others follow while it is shown. */
  const getReady = async moment => {
    const first = needs(moment), later = ['clouds', 'flights', 'weather'].filter(name => (has[name] ?? true) && !first.includes(name)), high = moment && heightOf(moment.camera.position) > 9000
    kept.order = ['pattern', '', ...(first.some(name => name !== 'clouds') ? ['grain'] : []), ...first, ...(high ? ['clouds', 'grain', ...later, 'world'] : ['world', 'grain', ...later])]
    if (moment && !kept.beside) kept.only = new Set(['pattern', '', 'grain', ...first]) // one after the other: then the first picture is drawn before anything else is made
    const patterns = async () => { await linked('pattern'); lap('asked patterns'); if (demands) await proof(); else ice.make(); await paced([far.make]); lap('far'); await paced([billows.make]); lap('patterns') }
    await Promise.all([patterns(), linked('').then(() => { heaven.make(); lap('shaders') }), ...first.map(name => stages[name]())])
    if (gl.isContextLost()) throw taken()
    rest = (async () => { for (const name of later) await stages[name]().catch(error => { if (error.why !== 'lost' && !stopped) console.error(error) }) })()
  }

  const WAVES = 61000, arrays = Object.fromEntries(['cloudBox', 'cloudPart', 'cloudForm', 'cloudLook', 'cloudWind', 'cloudFade', 'cloudMoved'].map(name => [name, new Float32Array(4 * MOST)]))
  /** The layers of cloud, from the lowest to the highest, as the shaders want them. */
  const lay = ({ time: t, camera: { position: [x, y, z] }, weather }) => {
    const then = last?.clouds
    layers.forEach(({ layer, layer: { less = 0, key }, plan: { scene: { across, bottom, top, base, floors }, form }, parts }, n) => {
      const put = (name, ...values) => arrays[name].set(values, 4 * n), way = wayOf(weather, layer, t), before = then?.ways.get(key) ?? way
      put('cloudBox', across, bottom, top, base); put('cloudPart', ...parts); put('cloudForm', form.size, form.push, form.soft, form.torn); put('cloudLook', form.thick, form.deep, form.flat, form.wide)
      put('cloudWind', wrap(-way[0], across), wrap(-way[1], across), wrap(-way[0], WAVES), wrap(-way[1], WAVES)); put('cloudFade', less, 0.5 / floors, form.ice ?? 1e6, form.ice ? -1 : form.flat ? 1 : 0)
      put('cloudMoved', ...(then ? [x - then.position[0] - way[0] + before[0], y - then.position[1], z - then.position[2] - way[1] + before[1]] : [0, 0, 0]), 0)
    })
    const { closed, leaks, sun, low, mean } = coverOf(weather), way = wayOf(weather, {}, t), ROUND = 64000 * 173
    const go = sheet => { const w = wayOf(weather, sheet, t), b = wayOf(then?.weather ?? weather, sheet, then?.time ?? t); return then ? [x - then.position[0] - w[0] + b[0], y - then.position[1], z - then.position[2] - w[1] + b[1]] : [0, 0, 0] }
    return { ...Object.fromEntries(Object.entries(arrays).map(([k, v]) => [k, v.slice()])), ...layIce(weather.sheets, sheet => wayOf(weather, sheet, t), go), cloudLayers: layers.length, cloudOver: [closed, leaks, sun, low], cloudMean: mean, cloudDrift: [wrap(-way[0], ROUND), wrap(-way[1], ROUND)] }
  }

  let low = false // whether the camera is close to the ground
  const samplesOfLand = () => low ? q.near[1] : q.landSamples, sizeLand = () => { const share = low ? q.near[0] : q.land; land.size(Math.ceil(inner[0] * share), Math.ceil(inner[1] * share)) }
  /** Makes room for a picture of this size, in pixels of the canvas. */
  const resize = (width, height) => {
    size = [width, height]; const own = q.most * room * portion * portion, most = zoom > 1 ? Math.max(own, Math.min(q.most * zoom * zoom, 1.3 * Math.max(q.most, 1e6))) : own, by = Math.min(1, Math.sqrt(most / (width * height))); inner = [width, height].map(v => Math.max(1, Math.round(v * by))); cloudSize = inner.map(v => Math.max(1, Math.round(v * q.clouds)))
    const [w, h] = inner
    often = 0; glass.size(Math.ceil(w / 12), Math.ceil(h / 12)); veil.size(Math.ceil(w / q.veils), Math.ceil(h / q.veils)); sizeLand(); light.size(w, h); glare.size(w, h)
    if (over) gl.deleteFramebuffer(over)
    over = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, over); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, light.texture.texture, 0)
    near4.forget(); land4.forget(); still = shine = null // a picture that was put together over some frames begins anew
    Object.assign(scene, { width: w, height: h, frame: over, far: light.textures[1] })
  }
  /** Somewhere to draw with several samples for each pixel, made when it is first needed. */
  const sampled = samples => {
    const it = { frame: null, buffers: [], width: 0, height: 0,
      size(w, h) {
        const count = Math.min(samples(), kept.samples); if (it.frame && it.width === w && it.height === h && it.count === count) return it
        it.forget(); Object.assign(it, { frame: gl.createFramebuffer(), width: w, height: h, count }); gl.bindFramebuffer(gl.FRAMEBUFFER, it.frame)
        for (const [format, point] of [[gl.RGBA16F, gl.COLOR_ATTACHMENT0], [gl.DEPTH_COMPONENT32F, gl.DEPTH_ATTACHMENT]]) {
          const b = gl.createRenderbuffer(); it.buffers.push(b); gl.bindRenderbuffer(gl.RENDERBUFFER, b); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, count, format, w, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, point, gl.RENDERBUFFER, b)
        }
        return it
      },
      bind() { gl.bindFramebuffer(gl.FRAMEBUFFER, it.frame); gl.viewport(0, 0, it.width, it.height); return it },
      /** Puts what was drawn into an ordinary picture. */
      into(frame, what = gl.COLOR_BUFFER_BIT) { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, it.frame); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, frame); for (const one of [gl.COLOR_BUFFER_BIT, gl.DEPTH_BUFFER_BIT]) if (what & one) gl.blitFramebuffer(0, 0, it.width, it.height, 0, 0, it.width, it.height, one, gl.NEAREST) },
      forget() { if (it.frame) gl.deleteFramebuffer(it.frame); for (const b of it.buffers) gl.deleteRenderbuffer(b); it.frame = null; it.buffers = [] },
    }
    return it
  }
  const near4 = sampled(() => q.samples), land4 = sampled(samplesOfLand)

  /** A moment in the terms that every part understands. `piece` is a part of the picture, for a close look. */
  const frameOf = (moment, nudge = null) => {
    const { time = 0, camera, flights = [], piece } = moment, weather = complete(moment.weather, seed), { position, forward, up = [0, 1, 0], fov = 50, moves = [0, 0, 0] } = camera, [w, h] = inner, lit = lightOf(moment)
    const ground = world?.land ? position[1] - world.stand(position[0], position[2])[1] : heightOf(position), nearest = flights.reduce((d, f) => f.unseen ? d : Math.min(d, long(less(f.position, position)) - 45), 1e9)
    const near = camera.near ?? clamp(Math.min(ground * 0.04, nearest * 0.8), 0.4, 2e4), angle = fov * Math.PI / 180
    const view = looking(position, forward, up), projection = perspective(angle, piece ? piece[4] : w / h, near, FARTHEST + Math.min(1.9e6, 6 * heightOf(position)), piece)
    if (nudge) { projection[8] += nudge[0] * 2 / w; projection[9] += nudge[1] * 2 / h }
    const ahead = unit(forward)
    return {
      ground, gl, time, step: 1 / 30, seed, view, projection, size: inner, ...lit, stars: starsOf(moment), planets: moment.planets ?? [], moonNorth: moment.moon?.north ?? Array.from(starsOf(moment)).slice(6), haze: weather.haze ?? 1, weather, flights,
      camera: { position, forward: ahead, up, fov: 2 * Math.atan(1 / projection[5]), near, far: FARTHEST + Math.min(1.9e6, 6 * heightOf(position)), exposure: lit.exposure, moves },
    }
  }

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
      billows: billows.volume, ...far.values, worldThere: coming('world') * (1 - smooth(1.5e5, 2.3e5, own.eyeUp[3])), worldRim: world?.rim ? (world.rim[2] - world.rim[0]) / 2 : 1,
      mirrorThere: 0, cloudsMirrored: glass.textures[0], towns: glows(position), townLight: smooth(0.1, 0.8, frame.night) * 0.0042 * frame.camera.exposure,
      fromClip: invert(projection), fromView: invert(turn), toClip: multiply(projection, turn), full: inner, effort: [q.steps, q.lights, q.shafts],
      grain: undefined, ice: ice.picture, lying: [weather.lying, weather.wet], starsTurn: frame.stars, moonNorth: frame.moonNorth, ...heaven.values,
    })
  }

  /** For whoever wants to know what each piece of a frame costs. */
  const done = name => sky.watch?.(name)
  const swap = list => list.push(list.shift())
  let zoom = 1, young = 99 // how much larger the picture is while the camera rests; so many frames since a jump
  let often = 0, haste = 0, turn = 0, apart = 1, lens = 90 // lens: how many metres ahead of the camera vapour is thinner
  const spotOf = (n, often) => { const spots = NUDGES[often], spot = spots[n % spots.length], round = 1 + Math.floor(n / spots.length) % 16; return [spot[0] + halton(round, 2), spot[1] + halton(round, 3)] }

  /** From below, a closed cover is soft and has no sun in it: that asks for less. */
  const covered = () => shared.cloudOver[0] > 0.97 && shared.eyeUp[3] < shared.cloudOver[3]
  /** The clouds of this frame: some new rays into them, and their way into what has gathered. */
  const castClouds = frame => {
    const { position } = frame.camera, before = last?.clouds, high = heightOf(position)
    // On a fast way down from far above, or up there, what was before is of little use, and there is little else to draw: more rays then.
    haste = before ? smooth(0.008, 0.025, long(less(position, before.position)) / apart / Math.max(high - 3000, 1500)) : 0
    // Who is fast goes into a cloud and out of it by degrees and not within one picture.
    lens = before ? mix(lens, clamp(90 + 7 * long(less(position, before.position)) / apart, 90, 1100), 0.2) : 90; shared.lens = lens
    // Clouds that come and go within seconds are no reason to trust the pictures before them.
    const pace = paceOf(last?.weather, frame.weather); haste = Math.max(haste, 0.75 * smooth(0.3, 3, pace))
    const now = high > 9e4 ? 1 : high > 9000 && (haste > 0.3 || (often === 2 && haste > 0.02)) ? Math.min(2, q.often) : pace > 1 ? Math.min(3, q.often) : covered() ? Math.max(4, q.often) : q.often, nudge = now === 1 ? [0.5, 0.5] : spotOf(frames, now)
    if (now !== often) { often = now; few.size(Math.ceil(cloudSize[0] / often), Math.ceil(cloudSize[1] / often)) }
    cast = { ...shared, ...(covered() && { effort: [q.steps, 1, 2] }), full: cloudSize, few: [few.width, few.height], often, haste: often === 1 ? 1 : haste, grain: blue, nudge, turn: frames % 1024, fresh: before ? 0 : 1, clipBefore: before?.clip ?? shared.toClip, dimmer: before ? frame.camera.exposure / before.exposure : 1, drift: before ? smooth(8e-5, 4e-4, long(less(frame.key.towards, before.key)) / apart) * smooth(15, 6, Math.abs(frame.sunHigh)) : 0, still: before ? less(position, before.position) : [0, 0, 0], of: { clip: shared.toClip, exposure: frame.camera.exposure, key: frame.key.towards, position: [...position], time: frame.time, weather: frame.weather, ways: new Map(layers.map(({ layer }) => [layer.key, wayOf(frame.weather, layer, frame.time)])) } }
    flat(gl); few.bind(); clouds[high > 9e4 || !there('clouds') ? 'afar' : 'march'].use().set(cast); whole(gl); done('clouds')
    frames++
  }
  let cast = null
  const settleClouds = () => {
    flat(gl); cloudy[0].size(...cloudSize).bind(); clouds.settle.use().set({ ...cast, light: few.textures[0], where: few.textures[1], before: cloudy[1].textures[0], beforeWhere: cloudy[1].textures[1] }); whole(gl); swap(cloudy); done('settle')
    last ??= {}; last.clouds = cast.of; shared.cloudsLight = cloudy[1].textures[0]; shared.cloudsWhere = cloudy[1].textures[1]
  }

  /** The clouds as the sea mirrors them: seen from as far below the water as the camera is above it, in few pixels. */
  const mirrorClouds = frame => {
    const { position } = frame.camera, high = heightOf(position); shared.mirrorThere = 0; shared.mirrorSpread = 1; shared.cloudsMirrored = glass.textures[0]
    if (!world || !there('world') || !there('clouds') || high > 6000 || q.world < 1 || covered()) return
    const up = upOf(position), at = position.map((v, i) => v - 2 * high * up[i]), flip = Float64Array.from({ length: 16 }, (_, i) => { const c = i >> 2, r = i & 3; return c > 2 || r > 2 ? +(c === r) : +(c === r) - 2 * up[c] * up[r] })
    flat(gl); glass.bind(); clouds.march.use().set({ ...shared, effort: [Math.min(56, q.steps), 2, 2], grain: blue, fresh: 1, haste: 0, eye: at, eyeUp: [...up, -high], fromView: multiply(flip, shared.fromView), full: [glass.width, glass.height], often: 1, nudge: [0.5, 0.5], turn: frames % 1024 }); whole(gl)
    glass.texture.mips(); shared.mirrorThere = smooth(6000, 2500, high); shared.mirrorSpread = frame.projection[5] / 2; done('mirror')
  }

  /** Thin ice high up. */
  const drawVeils = () => {
    shared.veilsThere = shared.sheets > 0 ? 1 : 0; shared.veilsAbove = veil.textures[0]; shared.veilsBelow = veil.textures[1]
    if (!shared.sheets) return
    flat(gl); veil.bind(); clouds.veils.use().set({ ...shared, full: [veil.width, veil.height] }); whole(gl); done('veils')
  }

  /** Heaven, land and sea, smaller than they are shown and a little beside the last time. */
  let drawn = null, turns = 0
  const drawLand = (frame, cold) => {
    const { width: w, height: h } = land, k = turns++, nudge = [halton(k % 16 + 1, 2) - 0.5, halton(k % 16 + 1, 3) - 0.5], projection = Float64Array.from(frame.projection), seen = world && there('world') && shared.worldThere > 0 // from far above, the picture of the whole earth is enough
    projection[8] += nudge[0] * 2 / w; projection[9] += nudge[1] * 2 / h
    const small = { ...frame, projection, size: [w, h], once: samplesOfLand() < 2, finer: 1 - 0.7 * (1 - Math.min(1, h / inner[1])) }, own = { fromClip: shared.fromClip, full: shared.full }
    if (seen) { world.prepare(small, !cold); mirrorClouds(frame) }
    const into = seen && samplesOfLand() > 1 ? land4.size(w, h) : land
    into.bind(); gl.depthMask(true); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT)
    Object.assign(shared, { fromClip: invert(projection), full: [w, h], dieTurn: k % 64 })
    // Behind everything, and so only where nothing solid stands, but before what one can look through.
    const behind = () => { flat(gl); if (seen) { gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(false) } picture.behind.use().set(shared); whole(gl); if (seen) gl.depthMask(true) }
    if (seen) world.draw(small, behind); else behind()
    if (into === land4) land4.into(land.frame, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    Object.assign(shared, own); done('land')
    const { position } = frame.camera, before = last?.land
    drawn = { ...shared, few: [w, h], nudge, deep: [frame.camera.near, frame.camera.far], keep: mix(12, 0.1, smooth(2.5e4, 6e4, heightOf(position))), // from high up the land is smooth, and at sunrise its light changes faster than pictures gather
      fresh: before ? 0 : 1, clipBefore: before?.clip ?? shared.toClip, moved: before ? less(position, before.position) : [0, 0, 0], dimmer: before ? frame.camera.exposure / before.exposure : 1, of: { clip: shared.toClip, position: [...position], exposure: frame.camera.exposure } }
  }
  const gatherLand = () => {
    flat(gl); solid[0].size(...inner).bind(); gather.solid.use().set({ ...drawn, rushes: 0, light: land.textures[0], away: land.textures[1], before: solid[1].textures[0], beforeFar: solid[1].textures[1] }); whole(gl); swap(solid); done('gather')
    last ??= {}; last.land = drawn.of; shared.worldLight = solid[1].textures[0]; shared.worldFar = solid[1].textures[1]
  }

  /**
   * How many rays the trails get: fewer the more of the picture they fill. One that fills it is close by, and so its
   * lumps are wide and a ray for every sixteenth or twenty-fifth pixel finds them all, for a third of what is dear in it.
   */
  let filled = 0, sparse = 0
  const sparser = () => { if (q === QUALITY.best) return 0; if (filled > [0.28, 0.6, 9][sparse]) sparse++; else if (filled < [0, 0.2, 0.5][sparse]) sparse--; return sparse }
  /** The trails, gathered like the clouds. They hang in the air, so they move with the wind and not with their aircraft. */
  const drawTrails = frame => {
    shared.trailsThere = 0
    if (!there('flights') || !frame.flights.length) {
      if (last) last.trails = null
      if (++idle === 600) { thin.forget(); for (const t of trailing) t.forget(); near4.forget(); shared.trailsLight = shared.trailsFar = blue } // nobody has flown by for a while
      return
    }
    const often = Math.min(5, q.often + sparser()); idle = 0; thin.size(Math.ceil(inner[0] / often), Math.ceil(inner[1] / often))
    const nudge = spotOf(turns * 3 + frames, often), { position, exposure } = frame.camera, before = last?.trails, gone = before ? frame.time - before.time : 0, one = frame.flights.at(-1), way = one.forward.map(v => v * (one.speed ?? 236))
    // A trail hangs in the air. But who flies beside its aircraft sees its shape stand still and its lumps rush past.
    const beside = long(less(frame.camera.moves, way)) < 0.35 * long(way), wind = beside ? way : one.wind ?? [0, 0, 0]
    const all = frame.flights.map(f => frame.night && !f.unseen ? { ...f, flash: craft.glow(frame, f) } : f)
    last ??= {}
    if (trails.thin(frame, all)) { // threads in the distance: a ray for every pixel of them, and nothing to gather
      last.trails = null
      if (trails.draw(frame, all, { into: trailing[0].size(...inner), often: 1, nudge: [0.5, 0.5] })) { swap(trailing); Object.assign(shared, { trailsThere: coming('flights'), trailsLight: trailing[1].textures[0], trailsFar: trailing[1].textures[1] }) }
      return done('trails')
    }
    const part = trails.draw(frame, all, { into: thin, often, nudge })
    if (!part) { last.trails = null; filled = 0; return }
    filled = part[2] * part[3] / inner[0] / inner[1]
    flat(gl); trailing[0].size(...inner).bind(); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.enable(gl.SCISSOR_TEST); gl.scissor(...part)
    // The nudge counts from the lower left corner of a cell of the small picture, here from its middle.
    gather.soft.use().set({ ...shared, light: thin.textures[0], away: thin.textures[1], before: trailing[1].textures[0], beforeFar: trailing[1].textures[1], few: [inner[0] / often, inner[1] / often], nudge: nudge.map(v => v / often - 0.5), deep: [1, 1], keep: beside ? 7 : 12, rushes: beside ? 1 : 0,
      fresh: before ? 0 : 1, clipBefore: before?.clip ?? shared.toClip, dimmer: before ? exposure / before.exposure : 1, moved: before ? less(less(position, before.position), wind.map(v => v * gone)) : [0, 0, 0] })
    whole(gl); gl.disable(gl.SCISSOR_TEST); swap(trailing); done('trails')
    last.trails = { clip: shared.toClip, position: [...position], exposure, time: frame.time }
    Object.assign(shared, { trailsThere: coming('flights'), trailsLight: trailing[1].textures[0], trailsFar: trailing[1].textures[1] })
  }

  /** Everything over each other, then the aircraft, then what falls. */
  let lean = null
  /** How far the camera has come since a picture was made, less what the wind has done to it, and how much brighter a picture is now; nothing for one of this very frame. */
  const cameSince = (of, frame, wind = [0, 0, 0]) => !of || of.clip === shared.toClip ? [0, 0, 0, 0] : [...less(less(frame.camera.position, of.position), wind), frame.camera.exposure / of.exposure]
  const compose = frame => {
    const [w, h] = inner, { flights, weather } = frame, eye = frame.camera.position, pixel = 2 / frame.projection[5] / h, close = there('flights') && flights.some(f => !f.unseen && 61 / (long(less(f.position, eye)) * pixel) > 3)
    drawVeils(); flat(gl); light.bind(); gather.compose.use().set({ ...shared, cloudsClip: last?.clouds?.clip ?? shared.toClip, cloudsCame: cameSince(last?.clouds, frame, blownSince(frame)), landClip: last?.land?.clip ?? shared.toClip, landCame: cameSince(last?.land, frame) }); whole(gl)
    const back = () => { if (close) near4.size(w, h).bind(); else { gl.bindFramebuffer(gl.FRAMEBUFFER, over); gl.viewport(0, 0, w, h) } }
    back(); heaven.draw(shared, frame)
    if (close) { back(); gl.depthMask(true); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT); flat(gl); copy.use().set({ light: light.texture }); whole(gl) }
    if (there('flights') && flights.length) { if (close) craft.draw(frame, flights, back); craft.shine(frame, flights) }
    if (close) near4.into(over)
    done('compose')
    if (there('weather')) {
    lightning.draw(frame, scene, shared, flashes(frame.time, seed, stormsOf(layers, layer => wayOf(weather, layer, frame.time), frame.camera), weather.lightning ?? 1))
    mist.draw(frame, scene, shared, wayOf(weather, {}, frame.time), shaftsOf(layers, layer => wayOf(weather, layer, frame.time), frame.camera.position)); done('mist')
    // Near the ground the wind is half as strong as at the clouds. The far sheets of rain keep the lean that they began with.
    const falls = weather.falls.filter(it => it.amount > 0.01), half = ([x, z]) => [x * 0.5, 0, z * 0.5]; if (!falls.length) lean = null; else lean ??= half(weather.wind)
    for (const it of falls) motes.fall(frame, { veiled: !!weather.veil || it.amount < 0.4, share: clamp(h / 1080, 0.4, 1), wind: half(weather.wind), carried: it.wind ? undefined : half(wayOf(weather, {}, frame.time)), steady: it.wind ?? lean, ...it }, scene)
    }
    done('motes')
  }

  let shine = null
  const finish = (frame, from = light.texture, again = true) => {
    if (again || !shine) shine = glare.draw(from)
    done('glare')
    const { glare: soft, few: small } = shine
    flat(gl); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, ...size)
    picture.film.use().set({ light: from, glare: soft, few: small, night: frame.night, golden: frame.golden, larger: size[0] / inner[0], inner, adapt: frame.weather.adapt ?? [mix(0.20 - 0.025 * frame.golden, 0.10, frame.night), mix(0.4, 0.14, smooth(5e4, 3e5, heightOf(frame.camera.position)))] }); whole(gl); done('film')
  }

  /**
   * Draws everything once where nobody sees it, a thing at a time. The card gets ready for a program when it is first used,
   * which takes a tenth of a second or two, and all of the land together would hold the page up for a second or more.
   */
  async function rehearse(scenes) { const pace = pacer(gl); for (const scene of scenes) { if (!able()) return; const kept = { ...shared }; scene(); Object.assign(shared, kept); await breather(gl); await pace() } }
  const corner = () => [target(gl, ['rgba16f', 'depth32']).size(4, 4), sampled(() => Math.max(q.near[1], 2)), sampled(() => q.samples), two().size(4, 4)]
  /** Some 40 m beside the house, after sunset: there is a little of everything there. */
  const nearHome = () => { const { home } = world.land, at = world.stand(home.x + 32, home.z + 26, 5), frame = frameOf({ camera: { position: at, forward: unit(less(world.stand(home.x, home.z, 3), at)), fov: 60 }, sun: { towards: last?.sun ?? [0.9, 0.3, 0.3] } }); give(frame); return { ...frame, night: 1, size: [4, 4] } }
  const building = () => {
    const parts = ['ground', 'trees', 'houses', 'solid', 'grass', 'lights'], kept = world.skip, [plain, many, , pair] = corner()
    // A card gets ready anew for a picture with several samples: near the ground it is one, and higher up mostly not.
    const ways = [...new Set([q.landSamples > 1, q.near[1] > 1])]
    return [() => world.prepare(nearHome(), true), ...ways.flatMap(fine => parts.map(part => () => {
      const frame = nearHome(), into = fine ? many.size(4, 4) : plain; world.skip = [...kept, ...parts.filter(other => other !== part)]
      into.bind(); gl.depthMask(true); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT); world.draw(frame, () => {}); world.skip = kept
    })), () => { plain.forget(); many.forget(); pair.forget() }]
  }
  const flying = () => {
    const [plain, , many, pair] = corner(), box = two({ near: true }).size(4, 4), position = [0, 10000, 0], flight = { position: [0, 9990, -90], forward: [1, 0, 0], speed: 236, seed: 1, from: 0.1, until: 60 }
    const frame = () => { const it = frameOf({ camera: { position, forward: [0, 0, -1], fov: 50 }, sun: { towards: last?.sun ?? [0.9, 0.3, 0.3] }, flights: [flight] }); give(it); return { ...it, size: [400, 300] } }, back = () => many.size(4, 4).bind()
    return [() => { const it = frame(); back(); craft.draw(it, [flight], back) }, () => { const it = frame(); back(); craft.shine(it, [flight]) }, () => { const it = frame(); trails.draw(it, [flight], { into: box, often: 3, nudge: [0.5, 0.5] }) },
      () => { frame(); flat(gl); pair.bind(); gather.soft.use().set({ ...shared, light: box.textures[0], away: box.textures[1], before: box.textures[0], beforeFar: box.textures[1], few: [4, 4], nudge: [0, 0], deep: [1, 1], keep: 1, rushes: 0, fresh: 1, clipBefore: shared.toClip, dimmer: 1, moved: [0, 0, 0] }); whole(gl) }, () => { for (const it of [plain, many, pair, box]) it.forget() }]
  }

  let still = null
  /** How far the wind has carried the clouds since their picture was made. */
  const blownSince = frame => { const before = last?.clouds, one = layers[0]?.layer; if (!before || !one) return [0, 0, 0]; const a = before.ways.get(one.key), b = wayOf(frame.weather, one, frame.time); return a ? [b[0] - a[0], 0, b[1] - a[1]] : [0, 0, 0] }
  const able = () => {
    if (stopped || gl.isContextLost() || !canvas.width || !canvas.height) return false
    if (size[0] !== canvas.width || size[1] !== canvas.height) resize(canvas.width, canvas.height)
    return true
  }
  /** Air, volumes and values for a moment. */
  const begin = (moment, cold, nudge = null) => {
    if (cold) { last = null; frames = turns = turn = filled = sparse = 0 } // after a jump the same moment gives the same picture, whatever came before
    const frame = frameOf(moment, nudge), values = give(frame)
    layers = volumes.follow(frame.weather.layers.slice(0, MOST), frame.time, values.keyFlat, cold && gently ? 8 : 2, (cold && !gently || !!frame.weather.fast) && heightOf(frame.camera.position) < 9.5e4, gently) // from the edge of space nobody sees them: they are made a little in every frame
    Object.assign(shared, lay(frame), { shell: volumes.shell, cloudLamp: volumes.lamp })
    air.ready(frame, values, !cold && !nudge); shared.cloudTones = clouds.tones; clouds.light(shared); done('air')
    return frame
  }
  const sameAs = (a, b, most) => { for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > most) return false; return true }
  /** Whether clouds are in the sky at once that were not there a moment ago: another weather, and not one that came slowly. */
  const strange = weather => last.weather && complete(weather, seed).layers.some(it => (it.less ?? 0) < 150 && !last.weather.layers.some(o => o.key === it.key))
  const cameFar = moment => { const { time = 0, camera: { position, forward }, sun } = moment, ratio = last ? lightOf(moment).exposure / last.exposure : 1; return !last || strange(moment.weather) || dot(unit(sun.towards), last.sun) < 0.97 || ratio > 2.2 || ratio < 0.45 || Math.abs(time - last.time) > 0.6 || long(less(position, last.position)) > Math.max(400, 0.2 * heightOf(position)) || dot(unit(forward), last.forward) < 0.92 }

  const remember = frame => Object.assign(last, { position: [...frame.camera.position], time: frame.time, weather: frame.weather, forward: frame.camera.forward, sun: frame.sun.towards, exposure: frame.camera.exposure })

  let places = null, sheet = null
  const sky = {
    get quality() { return name },
    /** Another step, from the next frame on. What has gathered goes on, so nothing jumps. */
    ease(to, much = 1) {
      if (to === name && much === portion) return
      if (to !== name) { name = to; q = QUALITY[to]; trails?.ease(TRAILS[q.trails]); world?.ease(q.world); volumes.ease(q.grid) }
      portion = much; still = null; if (size[0]) resize(...size)
    },
    prepare: getReady,
    /** Fulfilled when the world below is there too, and all that flies and falls. */
    get whole() { return Promise.all([wholeWorld, rest]) },
    get places() { return world?.land ? places ??= placesOf({ ...world.land, town: { ...world.land.town, y: world.heightAt(world.land.town.x, world.land.town.z) }, window: world.home?.window ?? [world.land.home.x, world.land.home.y + 1.7, world.land.home.z] }) : seed === 7 ? placesOf() : null },
    draw(moment) {
      if (!able()) return
      const cold = cameFar(moment), { camera, time = 0 } = moment, rest = !cold && still && q.phases > 1 && sameAs(still.at, [...camera.position, ...camera.forward, camera.fov ?? 50], 1e-6) && dot(unit(moment.sun.towards), still.sun) > 1 - 2e-7 && paceOf(last?.weather, complete(moment.weather, seed)) < 0.3
      still = { at: [...camera.position, ...camera.forward, camera.fov ?? 50], sun: unit(moment.sun.towards), frames: rest ? still.frames + 1 : 0 }
      // A camera that has come to rest gets a larger picture as soon as it stands, and a smaller one with its first step.
      const want = still.frames > 2 ? sky.calm : 1; if (want !== zoom) { const kept = still; zoom = want; resize(...size); still = kept }
      let warm = 0
      const frame = begin(moment, cold)
      if (low !== (low = frame.ground < (low ? 1.3 : 1) * LOW)) sizeLand()
      if (sky.resting = rest && still.frames > 24) {
        // The camera stands still: a new picture of clouds and land is made over some frames, a part of it in each. Aircraft and wind go on.
        const step = still.frames % q.phases
        if (step === 0) castClouds(frame); if (step === 1 && cast) settleClouds(); if (step === 2) drawLand(frame, false); if (step === 3 && drawn) gatherLand()
        drawTrails(frame); compose(frame); finish(frame, undefined, step >= 4)
      } else {
        // The weaker steps draw clouds and land in turn. The other is moved to where the camera is now. Not when everything rushes by.
        // After a jump a picture is built anew: within this frame, which takes as long as a dozen, or gently, blurred at first and sharp after ten.
        young = cold ? 0 : young + 1; const many = most => cold ? gently ? 2 : most : 1
        // Close to the ground what one passes moves too far within a frame for that: there the land is drawn in every one.
        const both = cold || (gently && young < 10) || q.turns < 2 || haste > 0.05, passes = !cold && long(less(camera.position, last.position)) > PASSING * Math.max(frame.ground, 2); turn = both ? 0 : 1 - turn; apart = both ? 1 : 2
        if (both || turn) do { castClouds(frame); settleClouds() } while (++warm < many(often * often))
        if (both || passes || !turn) for (let i = many(COLD); i > 0; i--) { drawLand(frame, cold); gatherLand() }
        for (let i = frame.flights.length ? many(q.often * q.often) : 1; i > 0; i--) { drawTrails(frame); if (i > 1) turns++ }
        compose(frame); finish(frame)
      }
      remember(frame)
    },
    release() { kept.only = null },
    /** The first picture of a moment, made in slices, so that a page goes on meanwhile. After it `draw` begins with what has gathered. */
    async open(moment) {
      if (!able()) return
      const pace = pacer(gl), early = frameOf(moment); low = early.ground < LOW; sizeLand()
      if (heightOf(moment.camera.position) < 9.5e4) for (const _ of volumes.start(early.weather.layers.slice(0, MOST), early.time, give(early).keyFlat)) await pace()
      if (!able()) return
      const frame = begin(moment, true); let warm = 0
      do { castClouds(frame); settleClouds(); await pace() } while (++warm < often * often)
      for (let i = COLD; i > 0; i--) { drawLand(frame, true); gatherLand(); await pace() }
      for (let i = frame.flights.length ? q.often * q.often : 1; i > 0; i--) { drawTrails(frame); if (i > 1) turns++; await pace() }
      if (!able()) return
      compose(frame); finish(frame); remember(frame)
    },
    /** The same picture, finished with many passes that each look a little beside the last, a slice at a time. */
    async still(moment, { passes = 16, budget = 12, signal } = {}) {
      if (!able()) return
      low = begin(moment, true).ground < LOW; sizeLand()
      let from = performance.now()
      const rest = async () => { gl.flush(); if (performance.now() - from > budget) { await pause(); from = performance.now() } return able() && !signal?.aborted }
      const sum = target(gl, ['rgba16f']).size(...inner)
      for (let i = 0; i < passes; i++) {
        const frame = begin(moment, false, [halton(i + 1, 2) - 0.5, halton(i + 1, 3) - 0.5])
        for (let k = 0; !k || (!i && k < often * often); k++) { castClouds(frame); settleClouds(); if (!await rest()) return sum.forget() }
        for (let k = i ? 1 : COLD; k > 0; k--) { drawLand(frame, !i); gatherLand(); if (!await rest()) return sum.forget() }
        drawTrails(frame); compose(frame)
        sum.bind(); flat(gl, 'over'); gl.blendColor(0, 0, 0, 1 / (i + 1)); gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA)
        copy.use().set({ light: light.texture }); whole(gl)
        if (!await rest()) return sum.forget()
      }
      finish(frameOf(moment), sum.texture); sum.forget(); last = still = null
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
    screen(source) { if (!world?.screen || !source) return; const t = world.screen, fits = (source.videoWidth ?? source.naturalWidth ?? source.width) === t.width && (source.videoHeight ?? source.naturalHeight ?? source.height) === t.height; if (!fits) { sheet ??= Object.assign(document.createElement('canvas'), { width: t.width, height: t.height }); sheet.getContext('2d').drawImage(source, 0, 0, t.width, t.height); source = sheet } /* the card takes no other size */ gl.bindTexture(gl.TEXTURE_2D, t.texture); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, t.width, t.height, gl.RGBA, gl.UNSIGNED_BYTE, source); gl.generateMipmap(gl.TEXTURE_2D) },
    stop() { stopped = true; if (!gl.isContextLost()) kept.drop() },
    /** What the shaders were given last, for tools that look into the pictures between the passes. */
    get values() { return shared },
    /** How much larger the picture may be from side to side while the camera rests. */
    calm: 1,
    get bytes() { return kept.bytes }, get inner() { return inner }, world, watch: null,
  }
  return sky
}

/**
 * Makes a sky on a canvas; index.d.ts says what it can do and README.md what a moment is. `budget`: how many ms a frame may
 * take the card, for quality 'auto'. `stays`: this camera never moves, so that what a frame costs at rest is all that counts. `first`: the moment that the first picture shows, which is then made during the start. `fade`: in how many ms the world below comes in once it is there. `signal`: whoever aborts it stops a sky that is still on its way. `gently`: a picture after a jump is blurred at first and sharp after ten frames, and holds nobody up.
 */
export async function makeSky(canvas, { quality = 'auto', seed = 7, parts = {}, fade = 1500, budget = 11, first = null, stays = false, signal = null, gently = quality === 'auto', pause = breath, lap = () => {} } = {}) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' })
  if (!gl) throw refuse('webgl', 'This browser has no WebGL 2')
  if (!prepare(gl)) throw refuse('halffloat', 'This browser cannot draw into half floats')
  if (gl.getParameter(gl.MAX_3D_TEXTURE_SIZE) < 384 || gl.getParameter(gl.MAX_TEXTURE_SIZE) < 4096 || gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) < 64) throw refuse('small', 'This graphics card has no room for this sky')
  const card = cardOf(gl)
  if (quality === 'auto' && /swiftshader|llvmpipe|softpipe|lavapipe|basic render|software/i.test(card)) throw refuse('software', 'This computer has no graphics card for this sky')
  // One judge for the camera that moves, and one for how large the picture may be while it rests: that comes from fewer frames, and a page draws fewer of them.
  const hand = globalThis.matchMedia?.('(pointer: coarse)').matches, judge = quality === 'auto' ? makeJudge(card, budget, { every: stays && budget > 14 ? 33.4 : 16.7 }) : null, calm = quality === 'auto' && !stays && !hand /* a telephone has no memory to spare */ ? makeJudge(card, budget * 1.8, { ladder: CALM, start: () => 1, memory: 'contrail.sky.calm' }) : null, clock = quality === 'auto' ? makeClock(gl, { stays }) : null
  let core = null, stopped = false, shown = null, watching = null, source = null, told = [], losers = [], waiting = 0, deaf = false, arrived, failed, losses = [], given = null
  const whole = new Promise((yes, no) => { arrived = yes; failed = no }); whole.catch(() => {})
  const start = async () => {
    const one = build(canvas, gl, { name: judge?.step ?? core?.quality ?? quality, portion: judge?.size, room: hand ? 0.75 : 1, demands: quality === 'auto', gently, seed, parts, fade, pause, lap }), opens = !shown && first ? typeof first === 'function' ? first(one) : first : null
    try { await one.prepare(shown ?? opens); await pause(); if (opens && !stopped) { await one.open(opens); lap('first') } one.release(); if (gl.isContextLost()) throw taken() } catch (error) { if (error.why !== 'lost') one.stop(); throw error }
    if (stopped) return one.stop()
    core = one; core.watch = watching; core.calm = calm?.size ?? 1
    one.whole.then(() => { if (source) one.screen(source); arrived(); setTimeout(() => { settled = true }, 1000) }, error => { if (error.why !== 'lost' && !stopped) { console.error(error); failed(error) } })
  }

  // A browser may take the card away, after sleep or when it has too much to do. Then all of it is made again, with less
  // to do for the card. Not for ever: a card that is taken away three times within ten minutes cannot bear this.
  const lost = event => {
    const hope = losses.push(performance.now()) < 3 || performance.now() - losses.at(-3) > 600_000, tell = again => { for (const one of losers) one(again) }
    if (hope) event.preventDefault() // which asks for it back
    clearTimeout(waiting); if (hope) waiting = setTimeout(tell, 15_000, false) // a browser may keep silent for good
    tell(hope)
    book(gl).clear(); judge?.hurt(); clock?.drop(); if (core) core = Object.assign(Object.create(core), { gone: true })
  }
  const back = async () => {
    clearTimeout(waiting); if (stopped) return
    prepare(gl); book(gl).again(); if (given) return void given()
    try { await start(); for (const one of told) one(); if (shown) core.draw(shown) } catch (error) { if (error.why !== 'lost') console.error(error) }
  }
  let settled = false; const begun = performance.now()
  canvas.addEventListener('webglcontextlost', lost); canvas.addEventListener('webglcontextrestored', back)
  const leave = () => { canvas.removeEventListener('webglcontextlost', lost); canvas.removeEventListener('webglcontextrestored', back) }
  const end = () => { stopped = true; clearTimeout(waiting); clock?.drop(); leave(); if (!gl.isContextLost()) book(gl).drop() }
  if (signal?.aborted) end(); signal?.addEventListener('abort', end)
  for (;;) {
    const again = new Promise(done => { given = () => done(true) })
    try { await start(); break } catch (error) {
      if (stopped) throw refuse('stopped', 'This sky was stopped while it began')
      if (error.why !== 'lost') { leave(); throw error }
      if (!await Promise.race([again, new Promise(done => setTimeout(done, 12_000, false))])) { leave(); throw refuse('lost', 'The graphics card cannot bear this sky') }
    }
  }
  given = null; signal?.removeEventListener('abort', end); if (stopped) throw refuse('stopped', 'This sky was stopped while it began')

  const alive = () => core && !core.gone && !stopped
  // While the world is still on its way the card has other things to do as well.
  const hear = (cost, how, resting) => {
    if (!alive() || !(settled || performance.now() - begun > 25_000)) return
    if (resting && !stays) { if (calm && how.exact) { const { rung } = calm; calm.hear(cost, false, how); core.calm = calm.size; if (rung !== calm.rung) clock.forget() } return }
    const { rung } = judge; judge.hear(cost, false, how); if (rung !== judge.rung) { clock.forget(); core.ease(judge.step, judge.size) }
  }
  return {
    gl, canvas, card,
    get quality() { return core.quality }, get cost() { return judge?.cost ?? 0 }, get places() { return core.places }, get world() { return core.world }, get bytes() { return core.bytes }, get values() { return core.values }, get inner() { return core.inner },
    /** Fulfilled when the world below is there too. */
    whole,
    size(width, height) { if (width > 0 && height > 0 && (width !== canvas.width || height !== canvas.height)) { canvas.width = width; canvas.height = height } },
    draw(moment) {
      if (!sound(moment)) { if (!deaf) console.warn('sky: a moment has a number in it that is none, and the last picture stays'); deaf = true; return }
      const was = shown?.camera, { position, forward } = moment.camera, moves = !!was && (position.some((v, i) => v !== was.position[i]) || forward.some((v, i) => v !== was.forward[i]))
      deaf = false; shown = moment; if (!alive()) return
      if (clock) clock.draw(() => { core.draw(moment); return core.resting }, hear, moves); else core.draw(moment)
    },
    async still(moment, how) { if (!sound(moment)) return; shown = moment; if (alive()) await core.still(moment, how) },
    depth: (moment, point) => alive() ? core.depth(moment, point) : -420, where: point => alive() ? core.where(point) : null,
    screen(picture) { source = picture; if (alive()) core.screen(picture) },
    /** Told whenever everything has been made again after the card was lost. */
    onagain(listener) { told.push(listener) },
    /** Told when the browser takes the card away: with true while it may come back, with false when it will not, and whoever shows this sky has to show something else. */
    onlost(listener) { losers.push(listener) },
    set watch(listener) { watching = listener; if (core) core.watch = listener },
    stop() { stopped = true; clearTimeout(waiting); clock?.drop(); leave(); if (!core?.gone) core?.stop() },
  }
}

// Two more questions that flights and weather ask: the light of sun or moon, whichever is the brighter, and how bright the
// surroundings are in a direction, which paint mirrors.
const MORE = `
vec3 keyAt(vec3 at) { return keyLight * lightAt(heightOf(at) * 1e-3, dot(upAt(at), keyTo)) * exposure; }
/** What seeps through a closed cover of cloud, onto a level surface below it. */
vec3 seeping(vec3 at) { return seepAt(at) * PI; }
float covered(vec3 at) { return cloudOver.x * (1.0 - smoothstep(cloudOver.w, cloudOver.w + 700.0, heightOf(at))); }
vec3 skyUnder(vec3 at, vec3 n) {
  vec3 up = upAt(at), open = vec3(0.0), above = vec3(0.0); float cover = covered(at); int asked = cover > 0.0 ? 2 : 1;
  for (int i = 0; i < asked; i++) { vec3 c = skyAt(at, i == 0 ? n : up); if (i == 0) open = c; else above = c; }
  return cover > 0.0 ? mix(open, seepFrom(at, above) * PI * (0.56 + 0.44 * dot(n, up)), cover) : open;
}
vec3 skyInUnder(vec3 v) { vec3 open = skyIn(v); float cover = covered(eye); return cover > 0.0 ? mix(open, seeping(eye) / PI * (0.7 + 0.6 * max(0.0, dot(v, eyeUp.xyz))), cover) : open; }
#define skyAt skyUnder
#define skyIn skyInUnder
/**
 * What snow and rain make of the colour of a thing. \`much\` is how much snow stays on it, \`patch_\` (0 to 1) where it goes first
 * when there is not enough for everything.
 */
uniform vec2 lying; // how much snow lies on the land, and how wet it is
vec3 weathered(vec3 c, float much, float patch_) {
  if (lying.x + lying.y <= 0.0) return c;
  return mix(c * (1.0 - 0.32 * lying.y), vec3(0.84, 0.86, 0.885), much * clamp((lying.x * 1.6 - patch_) * 2.5, 0.0, 1.0) * min(1.0, lying.x * 2.0));
}
/** How bright a white, matt surface is that faces n, in the light of everything but the sun. */
vec3 whiteAt(vec3 at, vec3 n) { return skyAt(at, n) / PI; }
vec3 skyTo(vec3 at, vec3 way) {
  vec3 c = skyIn(way); float mu = dot(way, eyeUp.xyz), h = eyeUp.w * 1e-3;
  if (mu < edgeOf(h)) { vec3 up = eyeUp.xyz; float far = meets(h, mu, 0.0, false); c += (keyAt(eye - up * eyeUp.w) * max(dot(keyTo, up), 0.0) + skyAt(eye - up * eyeUp.w, up)) / PI * 0.07 * through(0.0, -mu); }
  return c;
}
`
