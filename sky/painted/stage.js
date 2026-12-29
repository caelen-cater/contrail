// The graphics card's side of the scene, all of it in the one canvas that is on the page.
//
// Three skies are kept as pictures that are not shown as they are: two finished ones, between which the display
// fades, and one in the making. A sky is slow to paint, so it is painted a few rows at a time (`paint`); when its
// last row is done, a small blurred copy is made for the frosted glass and a tiny copy is read back for what the
// page has to know about the picture (`finish`). `show` then draws a frame: the two skies mixed, the trails and the
// aircraft over them as corners at the display's own size, and the glass.
import { CAMERA, HALF } from './camera.js'
import { NOISE, SHAPE, shapes } from './noise.js'
import { SKY } from './painted.js'
import { DOT_FLOATS, TRAIL_FLOATS } from './ribbons.js'
import { BLUR, DOT, DOT_CORNERS, PANE, PANE_CORNERS, SHOW, SMALLER, TRAIL, TRAIL_CORNERS, WHOLE } from './shaders.js'

export const SOFT = [160, 90]         // the blurred copy of a sky: frosted glass needs no more
export const TINY = [32, 18]          // the copy that is read back
const REACH = 2.2                     // the blur looks this many times its own width to each side, in 6 steps

/**
 * Asks for the graphics card, which is quick. Its programs and pictures are made by `make`, which a computer without
 * a graphics card takes a second over: the caller chooses the moment.
 * @param canvas the canvas on the page
 * @param changed called when something arrives late that alters the picture (the moon's map), and when a lost context is back
 * @param lost called when the graphics card takes the context away
 * @returns the stage, or null where the shader sky cannot run: no WebGL, or too little precision for its clouds
 */
export function stage(canvas, changed, lost) {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: 'low-power' })
  if (!gl) return null
  // the drifts and clocks of the sky need 23 bits to keep their fraction: with less the clouds would be blocks
  const precise = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)
  if (!precise || precise.precision < 23) return null

  let made = {}, pictures, skies, soft, scratch, buffers, arrays, fallen, moon
  let gone = false, built = false, moonPicture = null, shaped = null
  const pixel = new Uint8Array(4), tiny = new Uint8Array(TINY[0] * TINY[1] * 4)

  const SOURCES = {
    sky: [WHOLE, SKY, ['a']], show: [WHOLE, SHOW(false), ['a']], wet: [WHOLE, SHOW(true), ['a']],
    smaller: [WHOLE, SMALLER, ['a']], blur: [WHOLE, BLUR, ['a']],
    trail: [TRAIL_CORNERS, TRAIL, ['aAt', 'aLie', 'aAir', 'aLit']], dot: [DOT_CORNERS, DOT, ['aSpot', 'aCorner', 'aSize', 'aInk']],
    pane: [PANE_CORNERS, PANE, ['aAt']],
  }
  /**
   * A program by name, made when it is first wanted: a display where it never rains never pays for rain. One that
   * this graphics card will not take is given up for good (`able` then says so), and the sky goes on without it.
   */
  function program(name) {
    if (name in made) return made[name]
    if (gl.isContextLost()) return null
    made[name] = null
    const [corners, fragment, attributes] = SOURCES[name], it = gl.createProgram()
    for (const [type, source] of [[gl.VERTEX_SHADER, corners], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type)
      gl.shaderSource(shader, source); gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) { console.warn(`sky: ${name}: ${gl.getShaderInfoLog(shader) || 'shader'}`); return null }
      gl.attachShader(it, shader)
    }
    attributes.forEach((attribute, i) => gl.bindAttribLocation(it, i, attribute))
    gl.linkProgram(it)
    if (!gl.getProgramParameter(it, gl.LINK_STATUS) && !gl.isContextLost()) { console.warn(`sky: ${name}: ${gl.getProgramInfoLog(it) || 'link'}`); return null }
    const places = {}
    for (let i = 0, n = gl.getProgramParameter(it, gl.ACTIVE_UNIFORMS); i < n; i++) {
      const info = gl.getActiveUniform(it, i)
      places[info.name.replace(/\[0\]$/, '')] = { at: gl.getUniformLocation(it, info.name), type: info.type }
    }
    return (made[name] = { it, places })
  }
  /** Makes a program the current one and gives it its numbers, by name. A picture is given as the number of the unit that holds it. Null when there is no such program here. */
  function use(name, values) {
    const { it, places } = program(name) ?? {}
    if (!it) return null
    gl.useProgram(it)
    for (const key in values) {
      const place = places[key], v = values[key]
      if (!place) continue
      if (place.type === gl.SAMPLER_2D) gl.uniform1i(place.at, v)
      else if (place.type === gl.FLOAT) gl.uniform1f(place.at, v)
      else if (place.type === gl.FLOAT_VEC2) gl.uniform2fv(place.at, v)
      else if (place.type === gl.FLOAT_VEC3) gl.uniform3fv(place.at, v)
      else if (place.type === gl.FLOAT_VEC4) gl.uniform4fv(place.at, v)
    }
    return places
  }
  const hold = (unit, it) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, it) }
  function texture(wrap) {
    const it = gl.createTexture()
    hold(6, it)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap)
    return it
  }
  /** A picture that can be painted into. Without a size it gets one when it is first used. */
  function sheet(w = 0, h = 0) {
    const it = { texture: texture(gl.CLAMP_TO_EDGE), buffer: gl.createFramebuffer(), w: 0, h: 0 }
    gl.bindFramebuffer(gl.FRAMEBUFFER, it.buffer)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, it.texture, 0)
    if (w) sized(it, w, h)
    return it
  }
  function sized(it, w, h) {
    if (it.w === w && it.h === h) return
    hold(6, it.texture); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    it.w = w; it.h = h
  }
  /** How a sheet is read: pixel by pixel where it is shown at its own size, which costs a computer without a graphics card half as much. */
  function read(unit, it, exact) {
    hold(unit, it.texture)
    if (it.exact === exact) return
    it.exact = exact
    const filter = exact ? gl.NEAREST : gl.LINEAR
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter)
  }
  /** Lays out a buffer of corners: so many floats for each of the program's attributes, in their order. */
  function corners(buffer, sizes) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    const stride = sizes.reduce((sum, size) => sum + size, 0) * 4
    let offset = 0
    sizes.forEach((size, i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride, offset); offset += size * 4 })
    for (let i = sizes.length; i < arrays; i++) gl.disableVertexAttribArray(i)
    arrays = sizes.length
  }
  const whole = () => { corners(buffers.whole, [2]); gl.drawArrays(gl.TRIANGLES, 0, 3) }
  /** One pass over a whole sheet. */
  function pass(to, from, name, values) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, to.buffer); gl.viewport(0, 0, to.w, to.h)
    read(6, from, false)
    use(name, { uFrom: 6, ...values })
    whole()
  }

  function loadMoon() {
    if (gone || !moonPicture?.complete || !moonPicture.naturalWidth) return
    try { hold(1, pictures.moon); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, moonPicture); moon = true } catch { /* the drawn moon stays */ }
  }
  function build() {
    made = {}; pictures = {}; arrays = 0; fallen = ''; moon = false
    for (const name of ['sky', 'show', 'smaller', 'blur']) if (!program(name)) throw new Error(`no ${name} shader`)
    buffers = { whole: gl.createBuffer(), square: gl.createBuffer(), trails: gl.createBuffer(), dots: gl.createBuffer() }
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.whole); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.square); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW)
    pictures.noise = texture(gl.REPEAT); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 256, 0, gl.RGBA, gl.UNSIGNED_BYTE, NOISE)
    // the shapes of the heaps (noise.js), read pixel by pixel: the sky's shader does the smoothing between them itself
    pictures.shape = texture(gl.REPEAT); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, ...SHAPE, 0, gl.RGBA, gl.UNSIGNED_BYTE, (shaped ??= shapes()))
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    // something for the shader to hold until the moon's map has loaded
    pictures.moon = texture(gl.CLAMP_TO_EDGE); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array([200, 200, 200]))
    pictures.fall = texture(gl.REPEAT)
    hold(0, pictures.noise); hold(1, pictures.moon)
    skies = [sheet(), sheet(), sheet()]
    soft = [sheet(...SOFT), sheet(...SOFT), sheet(...SOFT)]
    scratch = { small: sheet(...SOFT), side: sheet(...SOFT), tiny: sheet(...TINY) }
    loadMoon()
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  }

  canvas.addEventListener('webglcontextlost', event => { event.preventDefault(); gone = true; lost() })
  canvas.addEventListener('webglcontextrestored', () => { try { if (built) build(); gone = false; changed() } catch (error) { console.warn('sky:', error.message) } })

  return {
    get lost() { return gone || gl.isContextLost() },
    /** Whether `make` has been through: only then can anything be painted. */
    get ready() { return built },
    get moon() { return moon },
    /**
     * What the browser says draws this canvas, or nothing where it will not say (WebKit names every graphics card
     * "Apple GPU"). The scene reads it for one thing: whether it is the processor that draws.
     */
    get renderer() {
      const named = gl.getExtension('WEBGL_debug_renderer_info')
      return String((named && gl.getParameter(named.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || '')
    },
    /** Makes the programs and the pictures. Throws where this graphics card refuses a shader the sky cannot do without. */
    make() { if (!built) { build(); built = true } },
    /** Whether a program by that name runs on this graphics card: 'pane' for the frosted glass, 'trail', 'dot', 'wet'. */
    able: name => built && Boolean(program(name)),
    /** The moon's map, when it has been fetched. */
    moonMap(source) {
      moonPicture = new Image()
      moonPicture.onload = () => { loadMoon(); if (moon) changed() }
      moonPicture.src = source
    },
    /** The tile of streaks or flakes that falls in front of the sky. `make` gives a canvas, white on black, its sides powers of two, and is asked only for a new kind. */
    fall(kind, make) {
      if (kind === fallen || this.lost) return
      const tile = make(kind)
      if (!tile) return
      hold(7, pictures.fall); gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, gl.LUMINANCE, gl.UNSIGNED_BYTE, tile)
      fallen = kind
    },
    /**
     * Makes the graphics card ready before anything is shown: the first use of a shader can take a second, and the
     * scene measures this computer by its first frames. A sky of four pixels, and a frame with one of everything.
     */
    warm() {
      if (this.lost) return
      sized(skies[0], 2, 2)
      const places = use('sky', { uNoise: 0, uMoonTex: 1, uShape: 6 })
      gl.uniform2f(places.uRes.at, 2, 2); gl.uniform1f(places.uUnit.at, 1)
      this.paint(0, 0, 2)
      const corner = (e, n, side) => [e, n, side, 4, 2, 0, 30, 1, 1, 1, 1, 1], dot = (cx, cy) => [8, 8, cx, cy, 4, 1, 1, 1, 1]
      this.show({
        old: 0, fresh: 0, mix: 1, panes: [[2, 2, 12, 12, 3, 1]], fall: null,
        flights: [{
          turn: [1, 0], t: 0, shade: [1, 1, 1], runs: [{ first: 0, count: 4, mark: 1 }], dotCount: 6,
          corners: new Float32Array([corner(-0.2, 2, -1), corner(0.2, 2, 1), corner(-0.2, 3, -1), corner(0.2, 3, 1)].flat()),
          quads: new Float32Array([dot(-1, -1), dot(1, -1), dot(-1, 1), dot(1, -1), dot(1, 1), dot(-1, 1)].flat()),
        }],
      }, true)
    },
    /** The size of the canvas. */
    size(w, h) { if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h } },
    /** Begins sky number `slot`, `w` by `h` pixels: `values` are the shader's numbers, by name (painted.js lists them). */
    aim(slot, w, h, values) {
      if (this.lost) return
      sized(skies[slot], w, h)
      const places = use('sky', { ...values, uNoise: 0, uMoonTex: 1, uShape: 6 })
      gl.uniform2f(places.uRes.at, w, h); gl.uniform1f(places.uUnit.at, h / 720)
    },
    /** Paints rows `from` up to `to` of the sky that was begun, counted from the bottom. */
    paint(slot, from, to) {
      if (this.lost) return
      const sky = skies[slot]
      gl.bindFramebuffer(gl.FRAMEBUFFER, sky.buffer); gl.viewport(0, 0, sky.w, sky.h)
      gl.enable(gl.SCISSOR_TEST); gl.scissor(0, from, sky.w, to - from)
      gl.useProgram(program('sky').it)
      // every other unit is taken, and this one is free while a sky is painted
      hold(6, pictures.shape)
      whole()
      // Asking for one pixel back makes the graphics card paint these rows now, and makes this call last as long as
      // that takes. Without it a browser may keep every strip until the finished sky is wanted and paint them all
      // in that one moment, and the scene could not tell how much this computer can do in a frame.
      gl.readPixels(0, from, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
      gl.disable(gl.SCISSOR_TEST)
    },
    /**
     * Finishes sky number `slot`: makes its blurred copy, and reads its tiny copy back.
     * @param spread how far the glass blurs, in pixels of the blurred copy
     * @returns {Uint8Array} TINY, rows from the bottom, four bytes a pixel: red, green, blue, and how much is hidden. The same array every time
     */
    finish(slot, spread) {
      if (this.lost) return tiny
      const { small, side } = scratch
      pass(small, skies[slot], 'smaller', { uStep: [1 / small.w / 6, 1 / small.h / 6] })
      pass(scratch.tiny, small, 'smaller', { uStep: [1 / TINY[0] / 6, 1 / TINY[1] / 6] })
      gl.readPixels(0, 0, TINY[0], TINY[1], gl.RGBA, gl.UNSIGNED_BYTE, tiny)
      pass(side, small, 'blur', { uStep: [spread / REACH / side.w, 0], uSpread: REACH })
      pass(soft[slot], side, 'blur', { uStep: [0, spread / REACH / side.h], uSpread: REACH })
      return tiny
    },
    /**
     * Draws a frame.
     * @param frame { old, fresh: the numbers of the two skies, mix: how far the fresh one has come in,
     *   flights: sets of trails and aircraft, each from ribbons.js with turn ([cosine, sine] of the camera's bearing), t (the
     *   scene's clock, started again every 102400 s) and shade (the shade on trails),
     *   panes: the glass, as [left, bottom, width, height, radius, how solid] in pixels of the canvas,
     *   fall: null or what falls, from fall.js }
     * @param timed wait until the graphics card has drawn it, so that the caller can tell how long a frame takes
     */
    show({ old, fresh, mix, flights, panes, fall }, timed) {
      if (this.lost) return
      const w = canvas.width, h = canvas.height, size = [w, h]
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, w, h)
      for (const [unit, sky] of [[2, skies[old]], [3, skies[fresh]]]) read(unit, sky, sky.w === w && sky.h === h)
      const basics = { uOld: 2, uNew: 3, uMix: mix }
      if (fall && fallen === fall.kind && program('wet')) { hold(7, pictures.fall); use('wet', { ...basics, uFall: 7, uRes: size, uLean: [Math.cos(fall.lean), Math.sin(fall.lean)], uInk: fall.ink, uSheet: fall.sheets }) }
      else use('show', basics)
      whole()

      gl.enable(gl.BLEND)
      for (const set of flights) {
        if (set.runs.length && program('trail')) {
          const places = use('trail', { uNew: 3, uNoise: 0, uShow: size, uView: [h / w / HALF, 1 / HALF, ...CAMERA], uTurn: set.turn, uShade: set.shade })
          gl.bindBuffer(gl.ARRAY_BUFFER, buffers.trails); gl.bufferData(gl.ARRAY_BUFFER, set.corners, gl.DYNAMIC_DRAW)
          corners(buffers.trails, [2, 4, 3, TRAIL_FLOATS - 9])
          for (const run of set.runs) { gl.uniform2f(places.uTrail.at, set.t, run.mark); gl.drawArrays(gl.TRIANGLE_STRIP, run.first, run.count) }
        }
        if (set.dotCount && program('dot')) {
          use('dot', { uNew: 3, uShow: size, uRes: size })
          gl.bindBuffer(gl.ARRAY_BUFFER, buffers.dots); gl.bufferData(gl.ARRAY_BUFFER, set.quads, gl.DYNAMIC_DRAW)
          corners(buffers.dots, [2, 2, 1, DOT_FLOATS - 5])
          gl.drawArrays(gl.TRIANGLES, 0, set.dotCount)
        }
      }
      if (panes?.length && program('pane')) {
        read(4, soft[old], false); read(5, soft[fresh], false)
        const places = use('pane', { uOld: 4, uNew: 5, uShow: [w, h, mix], uRes: size })
        corners(buffers.square, [2])
        for (const pane of panes) { gl.uniform4f(places.uPane.at, pane[0], pane[1], pane[2], pane[3]); gl.uniform2f(places.uRound.at, pane[4], pane[5]); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4) }
      }
      gl.disable(gl.BLEND)
      if (timed) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
    },
    /** Gives everything back to the graphics card. */
    destroy() { gl.getExtension('WEBGL_lose_context')?.loseContext() },
  }
}
