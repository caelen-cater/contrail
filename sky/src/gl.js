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
/** The card was taken away while something waited for it. */
export const lost = () => Object.assign(new Error('The graphics card has been taken away'), { why: 'lost' })
/** Whatever is made on this context from now on is written down, so that all of it can be given back at once. */
export function book(gl) {
  if (books.has(gl)) return books.get(gl)
  // Asked once, before the first shader: later an answer would wait for all of them.
  const made = new Map(), more = gl.getExtension('EXT_texture_filter_anisotropic'), beside = gl.getExtension('KHR_parallel_shader_compile'), it = {
    more, sharpest: more ? gl.getParameter(more.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : 1, room: gl.getParameter(gl.MAX_DRAW_BUFFERS), samples: gl.getParameter(gl.MAX_SAMPLES), fine: !!gl.getExtension('EXT_color_buffer_float'),
    beside, took: {}, fresh: 0, quiet: 0, told: 0, hold: false, only: null, stage: '', order: [], waiting: [], asked: new Set(), life: 0, bytes: 0, frame: null, attached: 0,
    /** The card has been taken away and everything with it. */
    again() { for (const name of ['EXT_texture_filter_anisotropic', 'KHR_parallel_shader_compile']) gl.getExtension(name); it.clear() },
    drop() { for (const [thing, kind] of made) gl['delete' + kind]?.(thing); it.clear() },
    clear() { it.life++; const left = [...it.waiting]; made.clear(); it.hold = false; it.only = null; it.fresh = it.quiet = 0; it.waiting = []; it.asked.clear(); it.bytes = 0; it.frame = null; it.attached = 0; for (const one of left) one.tell(lost()) },
  }
  for (const kind of ['Texture', 'Buffer', 'Framebuffer', 'Renderbuffer', 'Program', 'Shader', 'VertexArray']) {
    const create = gl['create' + kind].bind(gl), remove = gl['delete' + kind].bind(gl)
    gl['create' + kind] = (...words) => { const thing = create(...words); if (thing) made.set(thing, kind); return thing }
    gl['delete' + kind] = thing => { made.delete(thing); remove(thing) }
  }
  books.set(gl, it)
  return it
}

/** Half floats that can be drawn into are the one thing beyond plain WebGL 2. */
export const prepare = gl => !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))

/**
 * A program that is told its uniforms by name: `use().set({ sun: [0, 1, 0], picture: texture })`. A name that it does not
 * use is ignored. The card is asked for it when its turn comes (`tend`), or at once if somebody uses it before that, which
 * holds the page up until it is there. `caught` are the values of the vertex shader that are written into a buffer, `cornersOnly` how many textures only that one asks for.
 */
export function program(gl, vertex, fragment, name = '', caught = [], cornersOnly = 0) {
  const own = book(gl), make = (kind, text) => { const s = gl.createShader(kind); gl.shaderSource(s, text.startsWith('#version') ? text : HEAD + text); gl.compileShader(s); return s }
  let p = null, shaders = [], fence = null, since = 0, under = 1, used = false, tell
  const done = new Promise((yes, no) => { tell = wrong => wrong ? no(wrong) : yes() }); done.catch(() => {}) // whoever uses it is told as well
  let writes = null, places = null, images = []
  const it = {
    name, stage: own.stage, done, tell, get known() { return !!writes }, gone: false,
    /** Gives the card its text. */
    ask() {
      if (p || it.gone || gl.isContextLost()) return it
      if (!(p = gl.createProgram())) return it
      since = performance.now(); under = Math.min(4, own.asked.size + 1)
      p.called = name; shaders = [make(gl.VERTEX_SHADER, vertex), make(gl.FRAGMENT_SHADER, fragment)]; vertex = fragment = ''
      for (const s of shaders) gl.attachShader(p, s)
      if (caught.length) gl.transformFeedbackVaryings(p, caught, gl.INTERLEAVED_ATTRIBS)
      gl.linkProgram(p); if (!own.beside) fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush()
      return it
    },
    /** Whether the card has made it, or has failed. A browser that cannot say so makes one after the other, and so a fence behind this one tells. */
    get there() { return it.gone || !!writes || (p && (own.beside ? gl.getProgramParameter(p, own.beside.COMPLETION_STATUS_KHR) : passed(gl, fence))) },
    check() {
      if (writes || it.gone || gl.isContextLost()) return it
      it.ask()
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        for (const s of shaders) if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
          const said = gl.getShaderInfoLog(s) ?? '', line = +(/ERROR: \d+:(\d+)/.exec(said)?.[1] ?? 0), text = gl.getShaderSource(s).split('\n')
          throw new Error(`${name}: ${said}\n${text.slice(Math.max(0, line - 3), line + 2).join('\n')}`)
        }
        throw new Error(`${name}: ${gl.getProgramInfoLog(p) || 'the card refused this program'}`)
      }
      for (const s of shaders) gl.deleteShader(s)
      if (fence) gl.deleteSync(fence)
      own.asked.delete(it); if (own.waiting.includes(it)) own.waiting.splice(own.waiting.indexOf(it), 1)
      writes = new Map(); places = new Map(); own.took[name] = Math.round(performance.now() - since)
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
      tell()
      return it
    },
    use() { if (!writes) it.check(); if (!used) { used = true; own.fresh += (own.took[name] ?? 0) / under } gl.useProgram(p); return it },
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
    forget() { it.gone = true; own.asked.delete(it); if (own.waiting.includes(it)) own.waiting.splice(own.waiting.indexOf(it), 1); tell(); if (p) gl.deleteProgram(p) },
  }
  own.waiting.push(it); tend(gl)
  return it
}

/**
 * Asks the card for the programs that are waiting: the stages in the order of `book.order`, and no more at once than the
 * processor can work on while the page goes on. Where the browser cannot say when one is there, one after the other: any
 * question to the card would otherwise wait for all that it has been asked for, which took half a minute in Firefox on Windows.
 */
async function tend(gl) {
  const own = book(gl), { life } = own; if (own.tending === life) return
  own.tending = life; const most = own.beside ? Math.min(8, Math.max(2, (globalThis.navigator?.hardwareConcurrency ?? 4) - 1)) : 1
  await null // whoever asks for one asks for more
  while (own.life === life && own.waiting.length) {
    if (gl.isContextLost()) break
    const start = performance.now(); if (start < own.quiet) { await later(20); continue }
    for (const one of [...own.asked]) if (one.there) { own.asked.delete(one); try { one.check() } catch (wrong) { one.tell(wrong) } own.waiting = own.waiting.filter(other => other !== one); if (performance.now() - start > 8) break }
    while (!own.hold && own.asked.size < most && performance.now() - start < 8) {
      const place = one => { const at = own.order.indexOf(one.stage); return at < 0 ? own.order.length : at }, next = own.waiting.reduce((best, one) => own.asked.has(one) || own.only?.has(one.stage) === false || (best && place(best) <= place(one)) ? best : one, null)
      if (!next) break
      own.asked.add(next.ask())
    }
    await later()
  }
  if (own.tending === life) own.tending = null
}

/** Waits until the programs are there that `which` picks, by the `stage` that the book was at when they were made. Rejects with what is wrong with one of them. */
export async function allLinked(gl, which = () => true) { await Promise.all(book(gl).waiting.filter(which).map(one => one.done)) }
/**
 * Whether the card has come as far as a fence. Whoever asks says now and then that there is nothing left to say, or a
 * browser that does its drawing in another process may never look. Not with every question: after a hundred of those
 * Firefox waits until all is done, and a page stood still for as long as the largest program took.
 */
export const passed = (gl, fence) => { const own = book(gl), now = performance.now(); if (now - own.told > 100) { own.told = now; gl.flush() } return gl.clientWaitSync(fence, 0, 0) !== gl.TIMEOUT_EXPIRED }
/** What `make` asks for belongs to this stage: programs that may come later than others, see `tend`. */
export const staged = (gl, stage, make) => { const own = book(gl), was = own.stage; own.stage = stage; const made = make(); own.stage = was; return made }
const later = (ms = 1) => new Promise(done => setTimeout(done, ms))

/**
 * What a program is first used for takes the card about as long as making it did. Safari answers no question before that is
 * done, whoever asks stands still, and the page with it. So nobody asks for so long. Elsewhere this is over at once.
 */
const PATIENT = /Apple/.test(globalThis.navigator?.vendor ?? '')
export async function breather(gl) {
  const own = book(gl), rest = Math.min(own.fresh, 2500); own.fresh = 0; if (!PATIENT || rest < 40) return
  own.quiet = performance.now() + rest; await later(rest)
}

/**
 * For long work in many pieces: called after each. It lets the card have a few of them at a time, more as long as that is
 * quickly done and fewer when it is not, so that a page can go on drawing and the card always has something to do. Throws
 * when the card is gone or the sky was stopped meanwhile.
 */
export function pacer(gl) {
  const under = [], own = book(gl), { life } = own; let some = 1, done = 0, since = performance.now()
  const here = () => { if (own.life !== life) throw lost() } // nobody goes on for a sky that has been stopped
  const breathe = async () => { if (performance.now() - since > 6) { await later(); since = performance.now(); here() } } // the processor has work of its own between them
  return async () => {
    if (own.fresh > 40) { await breather(gl); here() }
    if (++done < some) return breathe()
    done = 0; under.push(gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)); gl.flush()
    if (under.length < 3) return breathe()
    const one = under.shift(), start = performance.now(); if (!one) return
    while (!gl.isContextLost() && performance.now() - start < 4000 && !passed(gl, one)) await later()
    gl.deleteSync(one); const took = performance.now() - start
    if (took < 6) { some = Math.min(some * 2, 32); await later() } else if (took > 16) some = Math.max(1, some >> 1)
    since = performance.now(); here()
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

/**
 * Into how many half float pictures the card can draw at once. It says a number, but what counts is how many bytes a pixel
 * of all of them has together: a telephone may promise eight and refuse five, and what is drawn then is lost without a word.
 */
export function together(gl, most) {
  const frame = gl.createFramebuffer(), made = []; gl.bindFramebuffer(gl.FRAMEBUFFER, frame); let good = 1
  for (let i = 0; i < most; i++) {
    const t = gl.createTexture(); made.push(t); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, 4, 4); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0)
    gl.drawBuffers(made.map((_, k) => gl.COLOR_ATTACHMENT0 + k)); if ((i & 1) && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) break
    if (i & 1) good = i + 1
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(frame); for (const t of made) gl.deleteTexture(t)
  return good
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
  const spots = formats.map((format, i) => /^depth/.test(format) ? gl.DEPTH_ATTACHMENT : gl.COLOR_ATTACHMENT0 + i)
  const it = {
    width: 0, height: 0, frame: null, textures: [],
    size(width, height) {
      if (width === it.width && height === it.height) return it
      it.forget(); it.width = width; it.height = height
      it.frame = gl.createFramebuffer(); it.textures = formats.map(format => texture(gl, { width, height, format, ...options }))
      gl.bindFramebuffer(gl.FRAMEBUFFER, it.frame)
      it.textures.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, spots[i], gl.TEXTURE_2D, t.texture, 0))
      gl.drawBuffers(formats.filter(f => !/^depth/.test(f)).map((_, i) => gl.COLOR_ATTACHMENT0 + i))
      return it
    },
    /** `anew`: all of it will be drawn. Then the card need not fetch what was there before, which is most of the cost of a light pass on a telephone or a Mac. */
    bind(anew = false) { gl.bindFramebuffer(gl.FRAMEBUFFER, it.frame); if (anew) gl.invalidateFramebuffer(gl.FRAMEBUFFER, spots); gl.viewport(0, 0, it.width, it.height); return it },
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
