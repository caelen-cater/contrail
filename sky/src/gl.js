// The little that all parts of the sky need of WebGL 2: programs, textures, targets, and one triangle that covers them.
// Everything is GLSL ES 3.00 without extensions, so the same shaders can go to GLES 3 and, translated, to Metal.

export const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; precision highp sampler3D; precision highp sampler2DArray; precision highp sampler2DShadow;
`
/** One pixel that is no number, or an endless one, would spread over the whole picture. Asked by its bits, since fast arithmetic takes isnan away. */
export const SOUND = 'bool sound(vec4 c) { return all(notEqual(floatBitsToUint(c) & 0x7f800000u, uvec4(0x7f800000u))); }\n'
/** The corners of one triangle that covers the picture. `uv` is 0 to 1 from the lower left. */
export const WHOLE = `out vec2 uv; void main() { uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0); }`
export const whole = gl => { gl.bindVertexArray(null); gl.drawArrays(gl.TRIANGLES, 0, 3) }

const books = new WeakMap()
/** Whatever is made on this context from now on is written down, so that all of it can be given back at once. */
export function book(gl) {
  if (books.has(gl)) return books.get(gl)
  // Asked once, before the first shader: later an answer would wait for all of them.
  const made = new Map(), more = gl.getExtension('EXT_texture_filter_anisotropic'), it = {
    more, sharpest: more ? gl.getParameter(more.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : 1, room: gl.getParameter(gl.MAX_DRAW_BUFFERS), fine: !!gl.getExtension('EXT_color_buffer_float'),
    waiting: [], bytes: 0, frame: null, attached: 0,
    /** The card has been taken away and everything with it. */
    lost() { gl.getExtension('EXT_texture_filter_anisotropic'); made.clear(); it.waiting = []; it.bytes = 0; it.frame = null; it.attached = 0 },
    drop() { for (const [thing, kind] of made) gl['delete' + kind]?.(thing); made.clear(); it.waiting = []; it.bytes = 0; it.frame = null; it.attached = 0 },
  }
  for (const kind of ['Texture', 'Buffer', 'Framebuffer', 'Renderbuffer', 'Program', 'VertexArray']) {
    const create = gl['create' + kind].bind(gl), remove = gl['delete' + kind].bind(gl)
    gl['create' + kind] = () => { const thing = create(); if (thing) made.set(thing, kind); return thing }
    gl['delete' + kind] = thing => { made.delete(thing); remove(thing) }
  }
  books.set(gl, it)
  return it
}

/** Half floats that can be drawn into are the one thing beyond plain WebGL 2. */
export const prepare = gl => !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))

/**
 * A program that is told its uniforms by name: `use().set({ sun: [0, 1, 0], picture: texture })`. A name that it does not
 * use is ignored. Compiling goes on beside the page where the browser can; asking about it earlier would wait for it.
 * `caught` are the values of the vertex shader that are written into a buffer, `cornersOnly` how many textures only that one asks for.
 */
export function program(gl, vertex, fragment, name = '', caught = [], cornersOnly = 0) {
  const make = (kind, text) => { const s = gl.createShader(kind); gl.shaderSource(s, text.startsWith('#version') ? text : HEAD + text); gl.compileShader(s); return s }
  const p = Object.assign(gl.createProgram() ?? {}, { called: name }), shaders = [make(gl.VERTEX_SHADER, vertex), make(gl.FRAGMENT_SHADER, fragment)]
  for (const s of shaders) gl.attachShader(p, s)
  if (caught.length) gl.transformFeedbackVaryings(p, caught, gl.INTERLEAVED_ATTRIBS)
  gl.linkProgram(p)
  let writes = null, places = null, images = []
  const it = {
    p, name, stage: book(gl).stage ?? '', get known() { return !!writes }, gone: false,
    check() {
      if (writes || gl.isContextLost()) return it
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        for (const s of shaders) if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
          const said = gl.getShaderInfoLog(s) ?? '', line = +(/ERROR: \d+:(\d+)/.exec(said)?.[1] ?? 0), text = gl.getShaderSource(s).split('\n')
          throw new Error(`${name}: ${said}\n${text.slice(Math.max(0, line - 3), line + 2).join('\n')}`)
        }
        throw new Error(`${name}: ${gl.getProgramInfoLog(p) || 'the card refused this program'}`)
      }
      for (const s of shaders) gl.deleteShader(s)
      writes = new Map(); places = new Map()
      let units = 0
      gl.useProgram(p)
      for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) {
        const { name: full, type, size } = gl.getActiveUniform(p, i), at = gl.getUniformLocation(p, full), key = full.replace('[0]', '')
        const image = { [gl.SAMPLER_2D]: gl.TEXTURE_2D, [gl.SAMPLER_2D_SHADOW]: gl.TEXTURE_2D, [gl.SAMPLER_3D]: gl.TEXTURE_3D, [gl.SAMPLER_2D_ARRAY]: gl.TEXTURE_2D_ARRAY }[type]
        if (!at) continue
        places.set(key, at)
        if (image) {
          const unit = units++; images.push(key)
          gl.uniform1i(at, unit)
          writes.set(key, v => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(image, v?.texture ?? v) })
        } else writes.set(key, {
          [gl.FLOAT]: size > 1 ? v => gl.uniform1fv(at, v) : v => gl.uniform1f(at, v), [gl.FLOAT_VEC2]: v => gl.uniform2fv(at, v), [gl.FLOAT_VEC3]: v => gl.uniform3fv(at, v), [gl.FLOAT_VEC4]: v => gl.uniform4fv(at, v),
          [gl.INT]: v => gl.uniform1i(at, v), [gl.BOOL]: v => gl.uniform1i(at, v ? 1 : 0), [gl.FLOAT_MAT3]: v => gl.uniformMatrix3fv(at, false, v), [gl.FLOAT_MAT4]: v => gl.uniformMatrix4fv(at, false, v),
        }[type])
      }
      // Cards are only bound to have room for 16 in one shader, and Apple's have no more, whatever the machine at hand says.
      if (units - cornersOnly > 16) throw new Error(`${name} asks for ${units - cornersOnly} textures, and there is room for 16: ${images.join(' ')}`)
      return it
    },
    use() { if (!writes) it.check(); gl.useProgram(p); return it },
    at: key => places?.get(key) ?? null,
    set(values) {
      if (!writes) return it
      if ('eyeUp' in values) for (const [key, write] of writes) { const v = values[key]; if (v !== undefined) write(v) } // all that a frame has: more than any one shader asks for
      else for (const key in values) writes.get(key)?.(values[key])
      return it
    },
    /** What it asks for and was not given, for whoever looks for a mistake. */
    lacks: values => [...writes.keys()].filter(key => values[key] == null),
    whole() { whole(gl); return it },
    forget() { it.gone = true; gl.deleteProgram(p) },
  }
  book(gl).waiting.push(it)
  return it
}

/**
 * Waits until every program is there, without holding up the page where the browser can say so, and names what is wrong.
 * `which` picks some of them, by the `stage` that the book was at when they were asked for.
 */
export async function allLinked(gl, which = () => true) {
  const beside = gl.getExtension('KHR_parallel_shader_compile'), { waiting } = book(gl), start = performance.now()
  for (let one; (one = waiting.find(which));) {
    // The card says nothing about a program that has been given back.
    while (!one.known && !one.gone && beside && performance.now() - start < 20_000 && !gl.isContextLost() && !gl.getProgramParameter(one.p, beside.COMPLETION_STATUS_KHR)) await later()
    if (!one.gone) one.check()
    if (waiting.includes(one)) waiting.splice(waiting.indexOf(one), 1)
  }
}
const later = () => new Promise(done => setTimeout(done, 1))

/**
 * For long work in many pieces: called after each. It lets the card have a few of them at a time, more as long as that is
 * quickly done and fewer when it is not, so that a page can go on drawing and the card always has something to do.
 */
export function pacer(gl) {
  const under = []; let some = 1, done = 0
  return async () => {
    if (++done < some) return
    done = 0; under.push(gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)); gl.flush()
    if (under.length < 3) return
    const one = under.shift(), start = performance.now(); if (!one) return
    while (!gl.isContextLost() && performance.now() - start < 4000 && gl.clientWaitSync(one, 0, 0) === gl.TIMEOUT_EXPIRED) await later()
    gl.deleteSync(one); const took = performance.now() - start
    if (took < 6) { some = Math.min(some * 2, 32); await later() } else if (took > 16) some = Math.max(1, some >> 1)
  }
}

const FORMATS = gl => ({
  r8: [gl.R8, gl.RED, gl.UNSIGNED_BYTE, 1], rg8: [gl.RG8, gl.RG, gl.UNSIGNED_BYTE, 2], rgba8: [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, 4], srgb8: [gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, 4],
  r16f: [gl.R16F, gl.RED, gl.FLOAT, 2], rg16f: [gl.RG16F, gl.RG, gl.FLOAT, 4], rgba16f: [gl.RGBA16F, gl.RGBA, gl.FLOAT, 8], r32f: [gl.R32F, gl.RED, gl.FLOAT, 4], rgba32f: [gl.RGBA32F, gl.RGBA, gl.FLOAT, 16],
  r11: [gl.R11F_G11F_B10F, gl.RGB, gl.FLOAT, 4], depth: [gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, 4], depth32: [gl.DEPTH_COMPONENT32F, gl.DEPTH_COMPONENT, gl.FLOAT, 4],
})

/**
 * A texture; `deep` makes it an array, with `volume` a volume. wrap: 'clamp', 'repeat', 'sides' for a volume that repeats
 * but not upwards, 'around' for a picture that repeats only from left to right. near: no mixing. levels: true for all.
 */
export function texture(gl, { width, height = width, deep = 0, volume = false, format = 'rgba8', data = null, half = false, levels = 1, near = false, wrap = 'clamp', repeat = false, sharp = 0, compare = false }) {
  if (format === 'r11' && !book(gl).fine) format = 'rgba16f' // some telephones can draw into half floats and into nothing smaller
  const kind = volume ? gl.TEXTURE_3D : deep ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D, t = gl.createTexture(), [inner, outer, type, bytes] = FORMATS(gl)[format]
  const all = levels === true ? Math.floor(Math.log2(Math.max(width, height, volume ? deep : 0))) + 1 : levels, set = (what, value) => gl.texParameteri(kind, what, value)
  if (repeat) wrap = 'repeat'
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(kind, t)
  if (deep) gl.texStorage3D(kind, all, inner, width, height, deep); else gl.texStorage2D(kind, all, inner, width, height)
  const it = {
    texture: t, kind, width, height, deep, levels: all, bytes: width * height * (deep || 1) * bytes * (all > 1 ? volume ? 8 / 7 : 4 / 3 : 1),
    write(d, as = half ? gl.HALF_FLOAT : type) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(kind, t); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); if (deep) gl.texSubImage3D(kind, 0, 0, 0, 0, width, height, deep, outer, as, d); else gl.texSubImage2D(kind, 0, 0, 0, width, height, outer, as, d); return it },
    layer(i, d, as = type) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(kind, t); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texSubImage3D(kind, 0, 0, 0, i, width, height, 1, outer, as, d) },
    mips() { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(kind, t); gl.generateMipmap(kind); return it },
    drop() { gl.deleteTexture(t); book(gl).bytes -= it.bytes },
  }
  if (data) it.write(data)
  set(gl.TEXTURE_MIN_FILTER, near ? gl.NEAREST : all > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR); set(gl.TEXTURE_MAG_FILTER, near ? gl.NEAREST : gl.LINEAR)
  set(gl.TEXTURE_WRAP_S, wrap === 'clamp' ? gl.CLAMP_TO_EDGE : gl.REPEAT); set(gl.TEXTURE_WRAP_T, wrap === 'repeat' || wrap === 'sides' ? gl.REPEAT : gl.CLAMP_TO_EDGE)
  if (deep) set(gl.TEXTURE_WRAP_R, wrap === 'repeat' ? gl.REPEAT : gl.CLAMP_TO_EDGE)
  if (compare) { set(gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); set(gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL) }
  const { more, sharpest } = book(gl); if (sharp && more) gl.texParameterf(kind, more.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(sharp, sharpest))
  book(gl).bytes += it.bytes
  return it
}

/** Draws into textures from now on (one, or several at once), or into one layer (or a list with one for each) or level of them. */
export function into(gl, textures, layer = 0, level = 0) {
  const list = [textures].flat(), b = book(gl)
  b.frame ??= gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER, b.frame)
  for (let i = 0; i < Math.max(list.length, b.attached); i++) {
    const t = list[i]
    if (t?.deep) gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, t.texture, level, layer[i] ?? layer)
    else gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t?.texture ?? null, level)
  }
  if (b.attached !== list.length) { gl.drawBuffers(list.map((_, i) => gl.COLOR_ATTACHMENT0 + i)); b.attached = list.length }
  gl.viewport(0, 0, list[0].width >> level, list[0].height >> level)
}

/** Somewhere to draw with a frame of its own: one texture for each of `formats`, made anew when the size changes. */
export function target(gl, formats, options = {}) {
  const it = {
    width: 0, height: 0, frame: null, textures: [],
    size(width, height) {
      if (width === it.width && height === it.height) return it
      it.forget(); it.width = width; it.height = height
      it.frame = gl.createFramebuffer(); it.textures = formats.map(format => texture(gl, { width, height, format, ...options }))
      gl.bindFramebuffer(gl.FRAMEBUFFER, it.frame)
      it.textures.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, /^depth/.test(formats[i]) ? gl.DEPTH_ATTACHMENT : gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t.texture, 0))
      gl.drawBuffers(formats.filter(f => !/^depth/.test(f)).map((_, i) => gl.COLOR_ATTACHMENT0 + i))
      return it
    },
    bind() { gl.bindFramebuffer(gl.FRAMEBUFFER, it.frame); gl.viewport(0, 0, it.width, it.height); return it },
    get texture() { return it.textures[0] },
    forget() { for (const t of it.textures) t.drop(); if (it.frame) gl.deleteFramebuffer(it.frame); it.frame = null; it.textures = []; it.width = it.height = 0 },
  }
  return it
}

/** The state in which a whole picture is drawn. how: '' in its place, 'added' to it, or 'over' it by its cover. */
export function flat(gl, how = '') {
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.SCISSOR_TEST); gl.disable(gl.STENCIL_TEST); gl.depthMask(false); gl.colorMask(true, true, true, true)
  if (!how) return gl.disable(gl.BLEND)
  gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, how === 'over' ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE)
}
