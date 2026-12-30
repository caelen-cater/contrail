// Small things that the sky does with WebGL, each with an answer in numbers. A browser gives the same ones (tools/parts.mjs), so what is
// asked for here is WebGL's own way and not what this module makes of it.

const HEAD = '#version 300 es\nprecision highp float; precision highp int; precision highp sampler2D; precision highp sampler3D; precision highp sampler2DArray; precision highp sampler2DShadow;\n'
const WHOLE = `${HEAD}out vec2 uv; void main() { uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0); }`
const pass = body => [WHOLE, `${HEAD}in vec2 uv; ${body}`]
const TEXTS = {
  place: pass('out vec4 o; void main() { o = vec4(gl_FragCoord.xy / 4.0, uv.y, 1.0); }'),
  flat: pass('uniform vec4 tone; out vec4 o; void main() { o = tone; }'),
  copy: pass('uniform sampler2D source; uniform float level; out vec4 o; void main() { o = textureLod(source, uv, level); }'),
  pick: pass('uniform sampler2D source; uniform ivec2_ at; out vec4 o; void main() { o = texelFetch(source, ivec2(at), 0); }').map(text => text.replace('uniform ivec2_ at', 'uniform vec2 at')),
  layer: pass('uniform sampler2DArray stack; uniform float n, by; out vec4 o; void main() { o = vec4(texture(stack, vec3(uv, n)).rgb * by, 1.0); }'),
  /** Heights of a map, looked up by a corner and by a pixel. */
  corner: [`${HEAD}uniform sampler2DArray heights, facts; out vec2 uv; flat out vec4 seen; void main() { uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); seen = vec4(texelFetch(heights, ivec3(1, 2, 1), 0).r / 1000.0, texelFetch(heights, ivec3(3, 0, 0), 0).r / 1000.0, textureLod(facts, vec3(0.625, 0.375, 1.0), 0.0).ra); gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0); }`, `${HEAD}flat in vec4 seen; out vec4 o; void main() { o = seen; }`],
  pixel: pass('uniform sampler2DArray heights, facts; out vec4 o; void main() { o = vec4(texelFetch(heights, ivec3(1, 2, 1), 0).r / 1000.0, texelFetch(heights, ivec3(3, 0, 0), 0).r / 1000.0, textureLod(facts, vec3(0.625, 0.375, 1.0), 0.0).ra); }'),
  deep: pass('uniform sampler3D volume; out vec4 o; void main() { o = texture(volume, vec3(uv, 0.5)); }'),
  two: pass('layout(location = 0) out vec4 a; layout(location = 1) out vec4 b; void main() { a = vec4(1.0, 0.0, 0.0, 1.0); b = vec4(0.0, 1.0, 0.0, 1.0); }'),
  slope: pass('out vec4 o; void main() { o = vec4(dFdy(gl_FragCoord.y) * 0.5 + 0.5, dFdx(gl_FragCoord.x) * 0.5 + 0.5, gl_FrontFacing ? 1.0 : 0.0, 1.0); }'),
  shade: pass('uniform sampler2DShadow depth; out vec4 o; void main() { o = vec4(texture(depth, vec3(0.5, 0.5, 0.2)), texture(depth, vec3(0.5, 0.5, 0.8)), 0.0, 1.0); }'),
  array: pass('uniform float few[3]; uniform vec3 some[2]; uniform mat3 turn; uniform int whole_; uniform bool yes; out vec4 o; void main() { vec3 v = turn * vec3(1.0, 0.0, 0.0); o = vec4(few[2], some[1].z, yes ? v.y : 0.0, float(whole_) / 10.0); }'),
  box: [`${HEAD}layout(location = 0) in vec2 corner; layout(location = 1) in vec4 where_; uniform float far; out vec4 tone; void main() { tone = vec4(where_.zw, 0.0, 1.0); gl_Position = vec4(corner * 0.5 + where_.xy, far, 1.0); }`, `${HEAD}in vec4 tone; out vec4 o; void main() { o = tone; }`],
  point: [`${HEAD}void main() { gl_PointSize = 2.0; gl_Position = vec4(0.5, 0.5, 0.0, 1.0); }`, `${HEAD}out vec4 o; void main() { o = vec4(gl_PointCoord, 1.0, 1.0); }`],
}
export const EXTRA = Object.entries(TEXTS).map(([name, [vertex, fragment]]) => ({ vertex, fragment, name: `part: ${name}` }))

/** The maps of the land as pictures, in rows: those of `names`, each with its layers from the smallest land to the largest. */
export function maps(gl, world, names = { heights: 0.004, facts: 0.02, slopes: 2, useful: 1, woods: 1, surface: 0.004, 'trees.book': 1, 'trees.ways': 1 }) {
  const p = gl.createProgram(); for (const [i, type] of [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER].entries()) { const s = gl.createShader(type); gl.shaderSource(s, TEXTS.layer[i]); gl.compileShader(s); gl.attachShader(p, s) }
  gl.linkProgram(p); gl.useProgram(p); const at = name => gl.getUniformLocation(p, name), list = Object.entries(names), w = gl.drawingBufferWidth / 5, h = gl.drawingBufferHeight / list.length
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.SCISSOR_TEST); gl.colorMask(true, true, true, true); gl.bindVertexArray(null); gl.uniform1i(at('stack'), 0); gl.activeTexture(gl.TEXTURE0)
  list.forEach(([name, by], row) => { for (let n = 0; n < 5; n++) { gl.viewport(Math.round(n * w), Math.round((list.length - 1 - row) * h), Math.round(w), Math.round(h)); gl.bindTexture(gl.TEXTURE_2D_ARRAY, name.split('.').reduce((it, key) => it[key], world).texture); gl.uniform1f(at('n'), n); gl.uniform1f(at('by'), by); gl.drawArrays(gl.TRIANGLES, 0, 3) } })
}

/** @returns {{ name: string, got: string, wanted: string }[]} what is not as it should be */
export function parts(gl) {
  const wrong = [], use = name => {
    const p = gl.createProgram(); for (const [i, type] of [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER].entries()) { const s = gl.createShader(type); gl.shaderSource(s, TEXTS[name][i]); gl.compileShader(s); gl.attachShader(p, s) }
    gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`${name}: ${gl.getProgramInfoLog(p)}`)
    gl.useProgram(p); return key => gl.getUniformLocation(p, key)
  }
  const make = (inner, w, h, { levels = 1, deep = 0, kind = deep ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D, near = true } = {}) => {
    const t = gl.createTexture(); gl.bindTexture(kind, t); if (deep) gl.texStorage3D(kind, levels, inner, w, h, deep); else gl.texStorage2D(kind, levels, inner, w, h)
    gl.texParameteri(kind, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_NEAREST : near ? gl.NEAREST : gl.LINEAR); gl.texParameteri(kind, gl.TEXTURE_MAG_FILTER, near ? gl.NEAREST : gl.LINEAR); for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(kind, side, gl.CLAMP_TO_EDGE); return t
  }
  const into = (...textures) => { const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); textures.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0)); gl.drawBuffers(textures.map((_, i) => gl.COLOR_ATTACHMENT0 + i)); gl.viewport(0, 0, 4, 4); return f }
  const whole = () => { gl.bindVertexArray(null); gl.drawArrays(gl.TRIANGLES, 0, 3) }
  const read = (x, y) => { const bytes = new Uint8Array(4); gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, bytes); return [...bytes] }
  const is = (name, got, wanted, by = 2) => { if (got.some((v, i) => Math.abs(v - wanted[i]) > by)) wrong.push({ name, got: got.join(' '), wanted: wanted.join(' ') }) }
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.SCISSOR_TEST); gl.disable(gl.CULL_FACE)

  // Handed over before anything was drawn.
  const early = make(gl.RGBA8, 4, 4); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 4, 4, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(64).fill(90))
  const a = make(gl.RGBA8, 4, 4); into(a); use('place'); whole()
  is('the first row is the foot', read(1, 0), [96, 32, 32, 255]); is('and the last one the top', read(3, 3), [223, 223, 223, 255])
  const b = make(gl.RGBA8, 4, 4); into(b); let at = use('copy'); gl.uniform1i(at('source'), 0); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, a); whole(); is('a picture is found where it was drawn', read(1, 0), [96, 32, 32, 255])
  gl.bindTexture(gl.TEXTURE_2D, early); whole(); is('what was handed over first is there', read(1, 0), [90, 90, 90, 90]); gl.bindTexture(gl.TEXTURE_2D, a)
  at = use('pick'); gl.uniform1i(at('source'), 0); gl.uniform2f(at('at'), 2, 1); whole(); is('a pixel is found by its number', read(0, 0), [159, 96, 96, 255])
  use('slope'); whole(); is('slopes go up and to the right, and a triangle shows its face', read(2, 2), [255, 255, 255, 255])
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight); use('place'); whole(); is('the canvas is no other', read(1, 0), [96, 32, Math.round(0.5 / gl.drawingBufferHeight * 255), 255])

  // Numbers that are handed over begin at the foot as well.
  const bytes = new Uint8Array(4 * 4 * 4).map((_, i) => i * 4), c = make(gl.RGBA8, 4, 4); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 4, 4, gl.RGBA, gl.UNSIGNED_BYTE, bytes)
  into(b); at = use('copy'); gl.uniform1i(at('source'), 0); gl.uniform1f(at('level'), 0); gl.bindTexture(gl.TEXTURE_2D, c); whole(); is('numbers lie as they were given', read(1, 2), [144, 148, 152, 156])
  const half = make(gl.RGBA16F, 4, 4, { levels: 3 }); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 4, 4, gl.RGBA, gl.FLOAT, new Float32Array(64).map((_, i) => i % 4 === 3 ? 1 : (i >> 2) < 8 ? 0.25 : 0.75)); gl.generateMipmap(gl.TEXTURE_2D)
  gl.uniform1f(at('level'), 2); whole(); is('smaller levels are the mean', read(0, 0), [128, 128, 128, 255]); gl.uniform1f(at('level'), 1); whole(); is('and keep foot and top apart', read(0, 0), [64, 64, 64, 255])

  const eight = make(gl.RGBA8, 8, 8, { levels: 4 }); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 8, 8, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(256).fill(200)); gl.generateMipmap(gl.TEXTURE_2D)
  for (const level of [1, 2, 3]) { gl.bindTexture(gl.TEXTURE_2D, eight); gl.uniform1f(at('level'), level); whole(); is(`level ${level} of four`, read(0, 0), [200, 200, 200, 200]) }
  const drawn = make(gl.RGBA16F, 4, 4, { levels: 3 }); into(drawn); const fill = use('flat'); gl.uniform4f(fill('tone'), 0.2, 0.4, 0.6, 1); whole(); gl.bindTexture(gl.TEXTURE_2D, drawn); gl.generateMipmap(gl.TEXTURE_2D); into(b); at = use('copy'); gl.uniform1i(at('source'), 0); gl.uniform1f(at('level'), 2); whole(); is('smaller levels of what was drawn', read(0, 0), [51, 102, 153, 255])
  gl.uniform1f(at('level'), 0); const wiped = into(drawn); gl.clearColor(0, 1, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); into(b); whole(); is('a picture that was only wiped', read(0, 0), [0, 255, 0, 255]); gl.deleteFramebuffer(wiped)

  // Mixing, by a cover, by a constant, and parts of a picture.
  gl.clearColor(0, 0, 1, 1); gl.clear(gl.COLOR_BUFFER_BIT); at = use('flat'); gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.uniform4f(at('tone'), 0.5, 0, 0, 0.5); whole(); is('over by its cover', read(0, 0), [128, 0, 128, 255])
  gl.blendColor(0, 0, 0, 0.25); gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA); gl.uniform4f(at('tone'), 1, 1, 1, 1); whole(); is('by a constant', read(0, 0), [160, 64, 160, 255])
  gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE); gl.uniform4f(at('tone'), 0, 0.5, 0, 0); whole(); is('added, and its cover left alone', read(0, 0), [160, 192, 160, 255]); gl.disable(gl.BLEND)
  gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, 4, 1); gl.uniform4f(at('tone'), 1, 0, 0, 1); whole(); gl.disable(gl.SCISSOR_TEST); is('a part of it', read(0, 0), [255, 0, 0, 255]); is('and no more', read(0, 1), [160, 192, 160, 255])
  gl.colorMask(false, true, false, false); gl.uniform4f(at('tone'), 0, 1, 1, 0); whole(); gl.colorMask(true, true, true, true); is('one colour of four', read(0, 0), [255, 255, 0, 255])

  // Several at once, layers and volumes.
  const d = make(gl.RGBA8, 4, 4), both = into(b, d); use('two'); whole(); is('the first of two', read(0, 0), [255, 0, 0, 255]); gl.deleteFramebuffer(both)
  into(d); is('the second of two', read(0, 0), [0, 255, 0, 255])
  const stack = make(gl.RGBA8, 4, 4, { deep: 3 }), f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); at = use('flat')
  for (let i = 0; i < 3; i++) { gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, stack, 0, i); gl.uniform4f(at('tone'), i / 2, 0, 0, 1); whole() }
  into(b); at = use('layer'); gl.uniform1i(at('stack'), 0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, stack); gl.uniform1f(at('n'), 2); gl.uniform1f(at('by'), 1); whole(); is('a layer of a stack', read(0, 0), [255, 0, 0, 255])
  const land = new ArrayBuffer(4096), heights = make(gl.R32F, 4, 4, { deep: 2 }), facts = gl.createTexture()
  for (const i of [0, 1]) gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, 4, 4, 1, gl.RED, gl.FLOAT, new Float32Array(land, 128 + i * 64, 16).map((_, k) => (i + 1) * 100 + k * 10))
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, facts); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA16F, 4, 4, 2); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  for (const i of [0, 1]) { const own = new Uint16Array(land, 1024 + i * 128, 64); for (let k = 0; k < 64; k++) own[k] = k % 4 === 3 ? 0x3c00 : i ? 0x3800 : 0x3400; gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, 4, 4, 1, gl.RGBA, gl.HALF_FLOAT, own) }
  for (const who of ['pixel', 'corner']) { at = use(who); gl.uniform1i(at('heights'), 0); gl.uniform1i(at('facts'), 1); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, heights); gl.activeTexture(gl.TEXTURE0 + 1); gl.bindTexture(gl.TEXTURE_2D_ARRAY, facts); whole(); is(`a ${who} looks into a map`, read(0, 0), [74, 33, 128, 255]) }
  gl.activeTexture(gl.TEXTURE0)
  const volume = make(gl.RGBA8, 4, 4, { deep: 2, kind: gl.TEXTURE_3D, near: false }); into(a); gl.bindTexture(gl.TEXTURE_3D, volume); gl.copyTexSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, 0, 0, 4, 4); into(d); gl.copyTexSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 1, 0, 0, 4, 4)
  into(b); at = use('deep'); gl.uniform1i(at('volume'), 0); whole(); is('between two layers of a volume', read(1, 0), [48, 143, 16, 255], 3)

  // Depth, lists, elements, many of one thing, several samples.
  const depth = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, depth); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT32F, 4, 4); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL)
  into(b); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0); gl.clearColor(0, 0, 0, 1); gl.clearDepth(1); gl.depthMask(true); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL)
  const list = gl.createVertexArray(); gl.bindVertexArray(list); const corners = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, corners); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
  const places = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, places); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.5, -0.5, 1, 0, 0.5, 0.5, 0, 1]), gl.DYNAMIC_DRAW); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 16, 0); gl.vertexAttribDivisor(1, 1)
  const elements = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, elements); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 2, 1, 3]), gl.STATIC_DRAW)
  at = use('box'); gl.uniform1f(at('far'), 0); gl.enable(gl.CULL_FACE); gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, 2); gl.disable(gl.CULL_FACE)
  is('the first of two boxes, at the foot', read(0, 0), [255, 0, 0, 255]); is('the second, at the top', read(3, 3), [0, 255, 0, 255]); is('and nothing beside them', read(3, 0), [0, 0, 0, 255])
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array([-0.5, -0.5, 0.5, 0.5])); gl.uniform1f(at('far'), 0.5); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 1); is('what lies behind is not seen', read(0, 0), [255, 0, 0, 255])
  gl.uniform1f(at('far'), -0.8); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 1); is('and what lies before it is', read(0, 0), [128, 128, 0, 255]); gl.bindVertexArray(null); gl.disable(gl.DEPTH_TEST)
  into(d); at = use('shade'); gl.uniform1i(at('depth'), 0); gl.bindTexture(gl.TEXTURE_2D, depth); gl.viewport(0, 0, 4, 4); whole(); is('a depth that is compared, between four pixels', read(0, 0), [191, 128, 0, 255])
  gl.enable(gl.DEPTH_TEST); into(b); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0); gl.clearDepth(0.5); gl.clear(gl.DEPTH_BUFFER_BIT); gl.disable(gl.DEPTH_TEST); into(d); whole(); is('and hides what is further', read(0, 0), [255, 0, 0, 255])
  // New memory is empty, and a depth that nobody has wiped is far away. Whoever wipes it while it may not be written wipes nothing.
  const fresh = gl.createRenderbuffer(), new_ = make(gl.RGBA8, 4, 4); into(new_); gl.bindRenderbuffer(gl.RENDERBUFFER, fresh); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, 4, 4); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, fresh)
  gl.clearDepth(0); gl.depthMask(false); gl.clear(gl.DEPTH_BUFFER_BIT); gl.depthMask(true); gl.clearDepth(1); gl.enable(gl.DEPTH_TEST); gl.bindVertexArray(list); at = use('box'); gl.uniform1f(at('far'), 0.5); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 1); gl.bindVertexArray(null); gl.disable(gl.DEPTH_TEST)
  is('a depth that nobody has wiped', read(0, 0), [128, 128, 0, 255]); is('and a new picture', read(3, 0), [0, 0, 0, 0])
  const many = gl.createFramebuffer(), buffer = gl.createRenderbuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, many); gl.bindRenderbuffer(gl.RENDERBUFFER, buffer); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, 4, gl.RGBA8, 4, 4); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, buffer)
  gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); at = use('flat'); gl.uniform4f(at('tone'), 1, 1, 1, 1); gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, 4, 2); whole(); gl.disable(gl.SCISSOR_TEST)
  const to = into(b); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, many); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to); gl.blitFramebuffer(0, 0, 4, 4, 0, 0, 4, 4, gl.COLOR_BUFFER_BIT, gl.NEAREST); gl.bindFramebuffer(gl.FRAMEBUFFER, to); is('several samples become one', read(0, 1), [255, 255, 255, 255]); is('the right way up', read(0, 2), [0, 0, 0, 255])
  const small = make(gl.RGBA8, 2, 2); const less = into(small); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, to); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, less); gl.blitFramebuffer(0, 0, 4, 4, 0, 0, 2, 2, gl.COLOR_BUFFER_BIT, gl.LINEAR); gl.bindFramebuffer(gl.FRAMEBUFFER, less); is('smaller, its foot', read(0, 0), [255, 255, 255, 255]); is('smaller, its top', read(0, 1), [0, 0, 0, 255])

  // What a program is told.
  into(b); at = use('array'); gl.uniform1fv(at('few[0]') ?? at('few'), new Float32Array([0.1, 0.2, 0.3])); gl.uniform3fv(at('some[0]') ?? at('some'), [0, 0, 0, 0, 0, 0.4]); gl.uniformMatrix3fv(at('turn'), false, [0, 0.5, 0, 1, 0, 0, 0, 0, 1]); gl.uniform1i(at('whole_'), 7); gl.uniform1i(at('yes'), 1); whole(); is('lists, a matrix, a whole number and a yes', read(0, 0), [77, 102, 128, 179])
  gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); use('point'); gl.bindVertexArray(null); gl.drawArrays(gl.POINTS, 0, 1); is('a point begins at its upper left', read(2, 3), [64, 64, 255, 255]); is('and ends at its lower right', read(3, 2), [191, 191, 255, 255])
  return wrong
}
