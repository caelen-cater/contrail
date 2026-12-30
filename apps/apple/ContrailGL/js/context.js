// WebGL 2, as much of it as the sky asks for, for a JavaScript engine without a browser around it. Nothing is drawn here:
// every call becomes a few numbers in one long list, which Swift reads and tells Metal (Sources/ContrailGL). So a call costs
// a handful of stores, and there is one step from one language into the other for a frame and not two thousand.
//
// What uniforms are given goes straight to its place in the block of the program that is in use, and the block travels with
// the first draw after a change. Pictures and lists of numbers are handed over at once (`card.take`), and the list says
// from where on they count.

/** The words of the list. Sources/ContrailGL/Word.swift is made from this (tools/words.mjs). */
export const WORDS = ['end', 'use', 'block', 'unit', 'image', 'viewport', 'scissor', 'able', 'blend', 'equation', 'blendColour', 'depthMask', 'depthFunc', 'colourMask', 'clearColour', 'clearDepth', 'clear',
  'offset', 'frame', 'attach', 'attachBuffer', 'drawBuffers', 'texture', 'parameter', 'pixels', 'mips', 'copy', 'drop', 'array', 'attribute', 'enableAttribute', 'divisor', 'elements', 'data', 'subData',
  'renderbuffer', 'blit', 'draw', 'drawElements', 'fence', 'read', 'beginQuery', 'endQuery', 'screen', 'shown', 'keep', 'fresh']
const W = Object.fromEntries(WORDS.map((word, i) => [word, i]))
export const KINDS = ['Texture', 'Buffer', 'Framebuffer', 'Renderbuffer', 'Program', 'Shader', 'VertexArray', 'Query', 'Sync']

const CONSTANTS = {
  ACTIVE_UNIFORMS: 35718, ARRAY_BUFFER: 34962, BLEND: 3042, BOOL: 35670, CLAMP_TO_EDGE: 33071, COLOR_ATTACHMENT0: 36064, COLOR_ATTACHMENT1: 36065, COLOR_BUFFER_BIT: 16384, COMPARE_REF_TO_TEXTURE: 34894, COMPILE_STATUS: 35713,
  CONSTANT_ALPHA: 32771, CULL_FACE: 2884, DEPTH_ATTACHMENT: 36096, DEPTH_BUFFER_BIT: 256, DEPTH_COMPONENT: 6402, DEPTH_COMPONENT16: 33189, DEPTH_COMPONENT24: 33190, DEPTH_COMPONENT32F: 36012, DEPTH_TEST: 2929, DITHER: 3024,
  DRAW_FRAMEBUFFER: 36009, DYNAMIC_DRAW: 35048, ELEMENT_ARRAY_BUFFER: 34963, FLOAT: 5126, FLOAT_MAT3: 35675, FLOAT_MAT4: 35676, FLOAT_VEC2: 35664, FLOAT_VEC3: 35665, FLOAT_VEC4: 35666, FRAGMENT_SHADER: 35632, FRAMEBUFFER: 36160,
  FRAMEBUFFER_COMPLETE: 36053, FRAMEBUFFER_UNSUPPORTED: 36061, FUNC_ADD: 32774, HALF_FLOAT: 5131, INT: 5124, INTERLEAVED_ATTRIBS: 35980, LEQUAL: 515, LINEAR: 9729, LINEAR_MIPMAP_LINEAR: 9987, LINEAR_MIPMAP_NEAREST: 9985, LINK_STATUS: 35714, MAX: 32776,
  MAX_3D_TEXTURE_SIZE: 32883, MAX_ARRAY_TEXTURE_LAYERS: 35071, MAX_DRAW_BUFFERS: 34852, MAX_SAMPLES: 36183, MAX_TEXTURE_SIZE: 3379, NEAREST: 9728, NONE: 0, ONE: 1, ONE_MINUS_CONSTANT_ALPHA: 32772, ONE_MINUS_SRC_ALPHA: 771,
  PIXEL_PACK_BUFFER: 35051, POINTS: 0, POLYGON_OFFSET_FILL: 32823, QUERY_RESULT: 34918, QUERY_RESULT_AVAILABLE: 34919, R11F_G11F_B10F: 35898, R16F: 33325, R32F: 33326, R8: 33321, READ_FRAMEBUFFER: 36008, RED: 6403, RENDERBUFFER: 36161,
  RENDERER: 7937, REPEAT: 10497, RG: 33319, RG16F: 33327, RG8: 33323, RGB: 6407, RGBA: 6408, RGBA16F: 34842, RGBA32F: 34836, RGBA8: 32856, SAMPLER_2D: 35678, SAMPLER_2D_ARRAY: 36289, SAMPLER_2D_SHADOW: 35682, SAMPLER_3D: 35679,
  SCISSOR_TEST: 3089, SRC_ALPHA: 770, SRC_COLOR: 768, SRGB8_ALPHA8: 35907, STATIC_DRAW: 35044, STENCIL_TEST: 2960, STREAM_DRAW: 35040, STREAM_READ: 35041, SYNC_GPU_COMMANDS_COMPLETE: 37143, TEXTURE0: 33984, TEXTURE_2D: 3553,
  TEXTURE_2D_ARRAY: 35866, TEXTURE_3D: 32879, TEXTURE_BINDING_2D: 32873, TEXTURE_COMPARE_FUNC: 34893, TEXTURE_COMPARE_MODE: 34892, TEXTURE_MAG_FILTER: 10240, TEXTURE_MIN_FILTER: 10241, TEXTURE_WRAP_R: 32882, TEXTURE_WRAP_S: 10242,
  TEXTURE_WRAP_T: 10243, TIMEOUT_EXPIRED: 37147, CONDITION_SATISFIED: 37148, TRIANGLES: 4, TRIANGLE_STRIP: 5, UNPACK_ALIGNMENT: 3317, UNPACK_FLIP_Y_WEBGL: 37440, UNSIGNED_BYTE: 5121, UNSIGNED_INT: 5125, UNSIGNED_SHORT: 5123, VERTEX_SHADER: 35633,
  WAIT_FAILED: 37149, ZERO: 0,
}
const IMAGES = { 3553: 0, 32879: 1, 35866: 2 }
const EXTENSIONS = {
  EXT_color_buffer_float: {}, EXT_color_buffer_half_float: {}, KHR_parallel_shader_compile: { COMPLETION_STATUS_KHR: 37297 }, WEBGL_debug_renderer_info: { UNMASKED_RENDERER_WEBGL: 37446 },
  EXT_texture_filter_anisotropic: { TEXTURE_MAX_ANISOTROPY_EXT: 34046, MAX_TEXTURE_MAX_ANISOTROPY_EXT: 34047 }, EXT_disjoint_timer_query_webgl2: { TIME_ELAPSED_EXT: 35007, GPU_DISJOINT_EXT: 36795 },
}
/** Bytes of a pixel, for what can be drawn into. */
const WIDE = { 33321: 1, 33323: 2, 32856: 4, 35907: 4, 33325: 2, 33327: 4, 34842: 8, 33326: 4, 34836: 16, 35898: 4 }
/** What is meant for another word of the same size goes through these. */
const bits = new DataView(new ArrayBuffer(4))

export class Context {
  /**
   * @param card what Swift gives: list (an ArrayBuffer for the words), run(count), take(numbers), find(vertex, fragment), passed(fence), fetch(buffer, from, bytes), took(query), name, limits
   * @param programs what tools/translate.mjs has written down of every program
   */
  constructor(card, programs, canvas) {
    this.card = card; this.programs = programs; this.canvas = canvas
    this.i = new Int32Array(card.list); this.f = new Float32Array(card.list); this.at = 0; this.full = this.i.length - 64
    this.next = 1; this.program = null; this.unit = 0; this.images = [null, null, null]; this.array = null; this.buffer = null; this.pack = null; this.renderbuffer = null; this.frame = null; this.reading = null; this.gone = false; this.drawn = false
    // Whoever had the card before has let go of it. This is said at once: what is handed over from now on (`take`) is not to be thrown away with the rest.
    this.w0(W.fresh); this.resized(); this.send()
  }
  get drawingBufferWidth() { return this.canvas.width }
  get drawingBufferHeight() { return this.canvas.height }
  isContextLost() { return this.gone }
  getContextAttributes() { return { alpha: false, antialias: false } }
  getError() { return 0 }

  // --- the list
  room(words) { if (this.at + words > this.full) this.send() }
  send() { if (this.at) { this.i[this.at] = 0; const n = this.at; this.at = 0; this.card.run(n) } }
  w0(a) { if (this.at > this.full) this.send(); this.i[this.at++] = a }
  w1(a, b) { if (this.at > this.full) this.send(); const { i } = this; let k = this.at; i[k++] = a; i[k++] = b; this.at = k }
  w2(a, b, c) { if (this.at > this.full) this.send(); const { i } = this; let k = this.at; i[k++] = a; i[k++] = b; i[k++] = c; this.at = k }
  w3(a, b, c, d) { if (this.at > this.full) this.send(); const { i } = this; let k = this.at; i[k++] = a; i[k++] = b; i[k++] = c; i[k++] = d; this.at = k }
  w4(a, b, c, d, e) { if (this.at > this.full) this.send(); const { i } = this; let k = this.at; i[k++] = a; i[k++] = b; i[k++] = c; i[k++] = d; i[k++] = e; this.at = k }
  many(...words) { if (this.at > this.full) this.send(); for (const word of words) this.i[this.at++] = word }

  // --- things
  thing(kind) { return { id: this.next++, kind } }
  createTexture() { return Object.assign(this.thing(0), { inner: 0, target: 0 }) }
  createBuffer() { return Object.assign(this.thing(1), { bytes: 0 }) }
  createFramebuffer() { return Object.assign(this.thing(2), { spots: new Map(), buffers: [36064] }) }
  createRenderbuffer() { return this.thing(3) }
  createProgram() { return Object.assign(this.thing(4), { shaders: [], known: null, block: null, bytes: null, whole: null, dirty: true }) }
  createShader(type) { return { type, text: '' } }
  createVertexArray() { return this.thing(6) }
  createQuery() { return this.thing(7) }
  remove(thing) { if (thing?.id && !thing.dead) { thing.dead = true; this.w2(W.drop, thing.kind, thing.id) } }
  deleteTexture(t) { this.remove(t) }
  deleteBuffer(t) { this.remove(t) }
  deleteFramebuffer(t) { this.remove(t); if (this.frame === t) this.frame = null; if (this.reading === t) this.reading = null }
  deleteRenderbuffer(t) { this.remove(t) }
  deleteProgram(t) { this.remove(t) }
  deleteShader() {}
  deleteVertexArray(t) { this.remove(t) }
  deleteQuery(t) { this.remove(t) }
  deleteSync(t) { this.remove(t) }

  // --- what there is
  getExtension(name) { return name === 'WEBGL_lose_context' ? { loseContext: () => { this.at = 0; this.gone = true }, restoreContext() {} } : EXTENSIONS[name] ?? null }
  getParameter(what) {
    const { limits, name } = this.card
    switch (what) {
      case 34047: return 16
      case 36795: return false
      case 34852: return 8
      case 36183: return limits.samples
      case 32883: return 2048
      case 3379: return limits.side
      case 35071: return 2048
      case 7937: case 37446: return name
      case 32873: return this.images[0]
    }
    throw new Error(`Nobody knows the parameter ${what}`)
  }

  // --- programs
  shaderSource(shader, text) { shader.text = text }
  getShaderSource(shader) { return shader.text }
  compileShader() {}
  getShaderParameter() { return true }
  getShaderInfoLog() { return '' }
  getProgramInfoLog(program) { return program.wrong ?? '' }
  attachShader(program, shader) { program.shaders[shader.type === 35633 ? 0 : 1] = shader }
  linkProgram(program) {
    const [vertex, fragment] = program.shaders, at = this.card.find(vertex.text, fragment.text, program.called ?? ''), known = this.programs[at]
    program.shaders = []
    if (!known) { program.wrong = `nobody has translated this program (${program.called ?? 'without a name'})`; return }
    program.known = known; program.block = new Float32Array(Math.max(4, known.bytes >> 2)); program.ints = new Int32Array(program.block.buffer); program.words = program.block.length
    program.places = new Map(known.uniforms.map(([name, type, size, offset, stride], n) => [name, { program, type, size, at: offset < 0 ? n : offset >> 2, step: stride >> 2, image: offset < 0 }]))
    this.w2(W.use, program.id, at)
    if (this.program) this.w2(W.use, this.program.id, -1)
  }
  getProgramParameter(program, what) { return what === 35718 ? program.known?.uniforms.length ?? 0 : !!program.known }
  getActiveUniform(program, i) { const [name, type, size] = program.known.uniforms[i]; return { name: size > 1 ? `${name}[0]` : name, type, size } }
  getUniformLocation(program, name) { return program.places?.get(name.endsWith('[0]') ? name.slice(0, -3) : name) ?? null }
  useProgram(program) { this.program = program; if (program) this.w2(W.use, program.id, -1) }
  uniform1i(at, v) {
    if (!at) return
    const { program } = at
    if (at.image) this.w3(W.image, program.id, at.at, v); else if (at.type === 5126) { program.block[at.at] = v; program.dirty = true } else { program.ints[at.at] = v; program.dirty = true }
  }
  uniform1f(at, v) { if (at) { const { program } = at; program.block[at.at] = v; program.dirty = true } }
  uniform2f(at, x, y) { if (at) { const { program } = at, { block } = program, k = at.at; block[k] = x; block[k + 1] = y; program.dirty = true } }
  uniform3f(at, x, y, z) { if (at) { const { program } = at, { block } = program, k = at.at; block[k] = x; block[k + 1] = y; block[k + 2] = z; program.dirty = true } }
  uniform4f(at, x, y, z, w) { if (at) { const { program } = at, { block } = program, k = at.at; block[k] = x; block[k + 1] = y; block[k + 2] = z; block[k + 3] = w; program.dirty = true } }
  spread(at, v, wide) {
    if (!at) return
    const { program, step } = at, { block } = program, n = v.length; let k = at.at
    program.dirty = true
    if (n === wide || at.size === 1) { for (let j = 0; j < wide; j++) block[k + j] = v[j]; return }
    if (step === wide) { block.set(n > at.size * wide ? v.slice(0, at.size * wide) : v, k); return }
    for (let j = 0, all = Math.min(n, at.size * wide); j < all; j += wide, k += step) for (let c = 0; c < wide; c++) block[k + c] = v[j + c]
  }
  uniform1fv(at, v) { this.spread(at, v, 1) }
  uniform2fv(at, v) { this.spread(at, v, 2) }
  uniform3fv(at, v) { this.spread(at, v, 3) }
  uniform4fv(at, v) { this.spread(at, v, 4) }
  uniformMatrix3fv(at, _, v) { if (at) { const { program } = at, { block } = program, k = at.at; for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) block[k + c * 4 + r] = v[c * 3 + r]; program.dirty = true } }
  uniformMatrix4fv(at, _, v) { if (at) { const { program } = at; program.block.set(v, at.at); program.dirty = true } }

  // --- textures
  activeTexture(unit) { this.unit = unit - 33984 }
  bindTexture(target, t) { const kind = IMAGES[target]; this.images[kind] = t; this.w3(W.unit, this.unit, kind, t ? t.id : 0) }
  texStorage2D(target, levels, inner, width, height) { this.store(target, levels, inner, width, height, 1) }
  texStorage3D(target, levels, inner, width, height, depth) { this.store(target, levels, inner, width, height, depth) }
  store(target, levels, inner, width, height, depth) { const kind = IMAGES[target], t = this.images[kind]; t.inner = inner; this.many(W.texture, t.id, kind, levels, inner, width, height, depth) }
  texParameteri(target, what, value) { this.w3(W.parameter, this.images[IMAGES[target]].id, what, value) }
  texParameterf(target, what, value) { this.w3(W.parameter, this.images[IMAGES[target]].id, what, value) }
  pixelStorei(what, value) { if (what === 37440 && value) throw new Error('Nothing here is turned upside down') }
  texSubImage2D(target, level, x, y, width, height, format, type, numbers) { this.put(target, level, x, y, 0, width, height, 1, format, type, numbers) }
  texSubImage3D(target, level, x, y, z, width, height, depth, format, type, numbers) { this.put(target, level, x, y, z, width, height, depth, format, type, numbers) }
  put(target, level, x, y, z, width, height, depth, format, type, numbers) { this.many(W.pixels, this.images[IMAGES[target]].id, level, x, y, z, width, height, depth, format, type, this.card.take(numbers)) }
  generateMipmap(target) { this.w1(W.mips, this.images[IMAGES[target]].id) }
  copyTexSubImage3D(target, level, x, y, z, fromX, fromY, width, height) { this.many(W.copy, this.images[IMAGES[target]].id, level, x, y, z, fromX, fromY, width, height) }

  // --- lists of numbers
  bindBuffer(target, buffer) {
    if (target === 34963) this.w1(W.elements, buffer ? buffer.id : 0)
    else if (target === 35051) this.pack = buffer
    else this.buffer = buffer
    if (target === 34963) this.element = buffer
  }
  bufferData(target, numbers) {
    const buffer = target === 34963 ? this.element : target === 35051 ? this.pack : this.buffer
    if (typeof numbers === 'number') { buffer.bytes = numbers; this.w3(W.data, buffer.id, -1, numbers) } else { buffer.bytes = numbers.byteLength; this.w3(W.data, buffer.id, this.card.take(numbers), numbers.byteLength) }
  }
  bufferSubData(target, from, numbers) { if (numbers.length) this.w3(W.subData, (target === 34963 ? this.element : this.buffer).id, from, this.card.take(numbers)) }
  getBufferSubData(target, from, numbers) { this.send(); this.card.fetch(this.pack.id, from, numbers) }
  bindVertexArray(array) { this.array = array; this.w1(W.array, array ? array.id : 0) }
  enableVertexAttribArray(i) { this.w1(W.enableAttribute, i) }
  vertexAttribPointer(i, size, type, normal, stride, offset) { if (type !== 5126) throw new Error('Corners are told in floats'); this.many(W.attribute, i, size, stride || size * 4, offset, this.buffer.id) }
  vertexAttribDivisor(i, by) { this.w2(W.divisor, i, by) }

  // --- where it is drawn
  bindFramebuffer(target, frame) { if (target !== 36009) this.reading = frame; if (target !== 36008) this.frame = frame; this.w2(W.frame, target === 36009 ? 1 : target === 36008 ? 2 : 3, frame ? frame.id : 0) }
  framebufferTexture2D(target, spot, _, t, level) { this.spot(target, spot, t, level, -1) }
  framebufferTextureLayer(target, spot, t, level, layer) { this.spot(target, spot, t, level, layer) }
  spot(target, spot, t, level, layer) { const frame = target === 36008 ? this.reading : this.frame; if (t) frame.spots.set(spot, t); else frame.spots.delete(spot); this.many(W.attach, frame.id, spot === 36096 ? 8 : spot - 36064, t ? t.id : 0, level, layer) }
  bindRenderbuffer(_, buffer) { this.renderbuffer = buffer }
  renderbufferStorageMultisample(_, samples, inner, width, height) { this.renderbuffer.inner = inner; this.many(W.renderbuffer, this.renderbuffer.id, samples, inner, width, height) }
  renderbufferStorage(_, inner, width, height) { this.renderbufferStorageMultisample(_, 1, inner, width, height) }
  framebufferRenderbuffer(target, spot, _, buffer) { const frame = target === 36008 ? this.reading : this.frame; frame.spots.set(spot, buffer); this.w3(W.attachBuffer, frame.id, spot === 36096 ? 8 : spot - 36064, buffer ? buffer.id : 0) }
  drawBuffers(list) { if (this.frame) this.frame.buffers = list; this.many(W.drawBuffers, this.frame ? this.frame.id : 0, list.length, ...list.map(spot => spot ? spot - 36064 : -1)) }
  readBuffer() {}
  /** A card promises eight pictures at once, and refuses them when a pixel of all of them together is too large. */
  checkFramebufferStatus() { let bytes = 0; for (const [spot, t] of this.frame?.spots ?? []) if (spot !== 36096) bytes += WIDE[t.inner] ?? 4; return bytes > this.card.limits.pixel ? 36061 : 36053 }
  viewport(x, y, width, height) { this.w4(W.viewport, x, y, width, height) }
  scissor(x, y, width, height) { this.w4(W.scissor, x, y, width, height) }

  // --- how it is drawn
  able(what, on) { const n = what === 3042 ? 0 : what === 2929 ? 1 : what === 2884 ? 2 : what === 3089 ? 3 : what === 32823 ? 4 : -1; if (n >= 0) this.w2(W.able, n, on) }
  enable(what) { this.able(what, 1) }
  disable(what) { this.able(what, 0) }
  blendFunc(from, to) { this.w4(W.blend, from, to, from, to) }
  blendFuncSeparate(from, to, fromCover, toCover) { this.w4(W.blend, from, to, fromCover, toCover) }
  blendEquation(how) { this.w1(W.equation, how) }
  blendColor(r, g, b, a) { this.floats(W.blendColour, r, g, b, a) }
  clearColor(r, g, b, a) { this.floats(W.clearColour, r, g, b, a) }
  floats(word, r, g, b, a) { if (this.at > this.full) this.send(); let k = this.at; this.i[k++] = word; this.f[k++] = r; this.f[k++] = g; this.f[k++] = b; this.f[k++] = a; this.at = k }
  clearDepth(v) { bits.setFloat32(0, v); this.w1(W.clearDepth, bits.getInt32(0)) }
  polygonOffset(slope, units) { bits.setFloat32(0, slope); const a = bits.getInt32(0); bits.setFloat32(0, units); this.w2(W.offset, a, bits.getInt32(0)) }
  depthMask(on) { this.w1(W.depthMask, on ? 1 : 0) }
  depthFunc(how) { this.w1(W.depthFunc, how) }
  colorMask(r, g, b, a) { this.w1(W.colourMask, (r ? 1 : 0) | (g ? 2 : 0) | (b ? 4 : 0) | (a ? 8 : 0)) }
  clear(what) { if (!this.frame) this.drawn = true; this.w1(W.clear, what) }
  blitFramebuffer(x0, y0, x1, y1, X0, Y0, X1, Y1, what, how) { this.many(W.blit, x0, y0, x1, y1, X0, Y0, X1, Y1, what, how) }

  /** What the program has been told since it last drew. */
  tell() {
    const { program } = this; if (!this.frame) this.drawn = true; if (!program.dirty) return
    program.dirty = false; const n = program.words
    this.room(n + 8); this.i[this.at] = W.block; this.i[this.at + 1] = n; this.f.set(program.block, this.at + 2); this.at += n + 2
  }
  drawArrays(mode, first, count) { this.tell(); this.w4(W.draw, mode, first, count, 1) }
  drawArraysInstanced(mode, first, count, times) { if (times > 0) { this.tell(); this.w4(W.draw, mode, first, count, times) } }
  drawElements(mode, count, type, from) { this.tell(); this.many(W.drawElements, mode, count, type, from, 1) }
  drawElementsInstanced(mode, count, type, from, times) { if (times > 0) { this.tell(); this.many(W.drawElements, mode, count, type, from, times) } }

  // --- how far it is
  flush() { this.send() }
  finish() { this.send() }
  fenceSync() { const fence = this.thing(8); this.w1(W.fence, fence.id); this.send(); return fence }
  clientWaitSync(fence) { return fence.dead || this.card.passed(fence.id) ? 37148 : 37147 }
  beginQuery(_, query) { this.w1(W.beginQuery, query.id) }
  endQuery() { this.w0(W.endQuery) }
  getQueryParameter(query, what) { const took = this.card.took(query.id); return what === 34919 ? took >= 0 : Math.max(0, took) }
  readPixels(x, y, width, height, format, type, into) {
    if (typeof into === 'number') return this.many(W.read, x, y, width, height, this.pack.id, into)
    const own = this.createBuffer(); this.w3(W.data, own.id, -1, width * height * 4); this.many(W.read, x, y, width, height, own.id, 0); this.send(); this.card.fetch(own.id, 0, into); this.remove(own)
  }

  // --- the canvas
  resized() { this.w2(W.screen, this.canvas.width, this.canvas.height) }
  /** The picture on the canvas is done, and is to be seen. */
  show() { this.drawn = false; this.w0(W.shown); this.send() }
  /** The picture on the canvas is kept, to stand before the next ones. */
  keep() { this.w0(W.keep); this.send() }
}
Object.assign(Context.prototype, CONSTANTS)
