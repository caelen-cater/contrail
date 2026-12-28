// The little that the sky needs of WebGL 2: textures, targets and shaders that cover a whole target. Everything that is
// drawn here is one triangle, so the same shaders can be used from GLES 3 and, translated, from Metal.

const triangles = new WeakMap()
const triangle = gl => {
  if (!triangles.has(gl)) {
    const shape = gl.createVertexArray(), points = gl.createBuffer()
    gl.bindVertexArray(shape); gl.bindBuffer(gl.ARRAY_BUFFER, points)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null)
    triangles.set(gl, shape)
  }
  return triangles.get(gl)
}

// Half floats that can be drawn into are the one thing beyond plain WebGL 2.
export const prepare = gl => !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))

const formats = gl => ({
  rgba16f: [gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT], rg16f: [gl.RG16F, gl.RG, gl.FLOAT], rgba32f: [gl.RGBA32F, gl.RGBA, gl.FLOAT], rgba8: [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE], r8: [gl.R8, gl.RED, gl.UNSIGNED_BYTE],
})

// A picture, or a volume where there is a depth. wrap: 'repeat', 'clamp', or 'sides' for one that repeats but not upwards.
export function makeTexture(gl, { width, height, depth = 0, format = 'rgba16f', data = null, smooth = true, mips = false, wrap = 'clamp', keen = false }) {
  const kind = depth ? gl.TEXTURE_3D : gl.TEXTURE_2D, [inner, outer, type] = formats(gl)[format], texture = gl.createTexture()
  gl.bindTexture(kind, texture)
  const levels = mips ? Math.floor(Math.log2(Math.max(width, height, depth))) + 1 : 1
  if (depth) gl.texStorage3D(kind, levels, inner, width, height, depth); else gl.texStorage2D(kind, levels, inner, width, height)
  if (data) {
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    if (depth) gl.texSubImage3D(kind, 0, 0, 0, 0, width, height, depth, outer, type, data); else gl.texSubImage2D(kind, 0, 0, 0, width, height, outer, type, data)
    if (mips) gl.generateMipmap(kind)
  }
  const near = smooth ? gl.LINEAR : gl.NEAREST, around = wrap === 'clamp' ? gl.CLAMP_TO_EDGE : gl.REPEAT
  gl.texParameteri(kind, gl.TEXTURE_MAG_FILTER, near); gl.texParameteri(kind, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : near)
  gl.texParameteri(kind, gl.TEXTURE_WRAP_S, around); gl.texParameteri(kind, gl.TEXTURE_WRAP_T, around)
  if (depth) gl.texParameteri(kind, gl.TEXTURE_WRAP_R, wrap === 'repeat' ? gl.REPEAT : gl.CLAMP_TO_EDGE)
  const slant = keen && gl.getExtension('EXT_texture_filter_anisotropic')
  if (slant) gl.texParameterf(kind, slant.TEXTURE_MAX_ANISOTROPY_EXT, 8)
  gl.bindTexture(kind, null)
  return { texture, kind, width, height, depth, dispose: () => gl.deleteTexture(texture), write(more) { gl.bindTexture(kind, texture); gl.texSubImage2D(kind, 0, 0, 0, width, height, outer, type, more); gl.bindTexture(kind, null) }, mips() { gl.bindTexture(kind, texture); gl.generateMipmap(kind); gl.bindTexture(kind, null) } }
}

// Somewhere to draw: `count` pictures of one size, or one volume, which is drawn floor by floor.
export function makeTarget(gl, options) {
  const { width, height, depth = 0, count = 1 } = options, textures = Array.from({ length: count }, () => makeTexture(gl, options)), buffer = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER, buffer)
  textures.forEach((t, i) => depth ? gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, t.texture, 0, 0) : gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t.texture, 0))
  gl.drawBuffers(textures.map((_, i) => gl.COLOR_ATTACHMENT0 + i))
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  return { width, height, depth, buffer, textures, texture: textures[0], clear(floor = 0) { gl.bindFramebuffer(gl.FRAMEBUFFER, buffer); if (depth) gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, textures[0].texture, 0, floor); gl.colorMask(true, true, true, true); gl.disable(gl.SCISSOR_TEST); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT) }, dispose() { gl.deleteFramebuffer(buffer); textures.forEach(t => t.dispose()) } }
}

const HEAD = 'precision highp float; precision highp int; precision highp sampler2D; precision highp sampler3D;\n'
const VERTEX = '#version 300 es\nlayout(location = 0) in vec2 point; out vec2 uv; void main() { uv = point * 0.5 + 0.5; gl_Position = vec4(point, 0.0, 1.0); }'

// A shader and what it is given (Pass.adding: put the result onto what is there): numbers, lists of numbers, matrices of 16 numbers, and textures.
export class Pass {
  // With a `vertex` shader of its own it draws `many` rectangles instead of the triangle.
  constructor(name, fragment, given = {}, defines = {}, { vertex = null, many = 0 } = {}) {
    this.name = name; this.given = given; this.vertex = vertex && `#version 300 es\n${HEAD}${vertex}`; this.many = many
    this.source = `#version 300 es\n${Object.entries(defines).map(([k, v]) => `#define ${k} ${v}\n`).join('')}${HEAD}${vertex ? '' : 'in vec2 uv;\n'}${fragment}`
  }
  // Compiling can go on beside the page where the browser is able to: start all shaders first, then ask for the first.
  start(gl) {
    if (this.program) return this
    const make = (type, source) => { const s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s); return s }
    this.program = gl.createProgram(); this.shaders = [make(gl.VERTEX_SHADER, this.vertex ?? VERTEX), make(gl.FRAGMENT_SHADER, this.source)]
    for (const s of this.shaders) gl.attachShader(this.program, s)
    gl.linkProgram(this.program)
    return this
  }
  link(gl) {
    this.start(gl)
    if (!gl.getProgramParameter(this.program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`${this.name}: ${gl.getShaderInfoLog(this.shaders[1]) || gl.getShaderInfoLog(this.shaders[0]) || gl.getProgramInfoLog(this.program)}`)
    for (const s of this.shaders) gl.deleteShader(s)
    this.slots = []; let unit = 0
    for (let i = 0, n = gl.getProgramParameter(this.program, gl.ACTIVE_UNIFORMS); i < n; i++) {
      const { name, type } = gl.getActiveUniform(this.program, i), at = gl.getUniformLocation(this.program, name)
      const image = type === gl.SAMPLER_2D || type === gl.SAMPLER_3D
      this.slots.push({ name: name.replace('[0]', ''), at, type, unit: image ? unit++ : -1, last: null })
    }
    gl.useProgram(this.program)
    for (const s of this.slots) if (s.unit >= 0) gl.uniform1i(s.at, s.unit)
  }
  // how: 'over' lays the result over what is there, by its cover.
  draw(gl, target = null, floor = 0, size = null, how = Pass.adding ? 'added' : '') {
    if (!this.slots) this.link(gl)
    gl.bindFramebuffer(gl.FRAMEBUFFER, target && target.buffer)
    if (target?.depth) gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, target.texture.texture, 0, floor)
    const [w, h] = target ? [target.width, target.height] : size ?? [gl.drawingBufferWidth, gl.drawingBufferHeight]
    gl.viewport(0, 0, w, h)
    if (how) { gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, how === 'over' ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE) } else gl.disable(gl.BLEND)
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.SCISSOR_TEST); gl.disable(gl.STENCIL_TEST); gl.colorMask(true, true, true, true)
    gl.useProgram(this.program)
    for (const s of this.slots) {
      const given = this.given[s.name], value = given && 'value' in Object(given) ? given.value : given
      if (s.unit >= 0) { gl.activeTexture(gl.TEXTURE0 + s.unit); gl.bindTexture(s.type === gl.SAMPLER_3D ? gl.TEXTURE_3D : gl.TEXTURE_2D, value?.texture ?? null); continue }
      if (value == null) throw new Error(`${this.name} was not given ${s.name}`)
      switch (s.type) {
        case gl.FLOAT: gl.uniform1f(s.at, value); break
        case gl.INT: case gl.BOOL: gl.uniform1i(s.at, value); break
        case gl.FLOAT_VEC2: gl.uniform2fv(s.at, value); break
        case gl.FLOAT_VEC3: gl.uniform3fv(s.at, value); break
        case gl.FLOAT_VEC4: gl.uniform4fv(s.at, value); break
        case gl.FLOAT_MAT4: gl.uniformMatrix4fv(s.at, false, value); break
        default: throw new Error(`${this.name}: ${s.name} is of a kind that is not known here`)
      }
    }
    gl.bindVertexArray(triangle(gl))
    if (this.many) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.many); else gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.bindVertexArray(null)
  }
  // Every floor of a volume.
  fill(gl, volume) { for (let i = 0; i < volume.depth; i++) { this.given.layer = (i + 0.5) / volume.depth; this.draw(gl, volume, i) } gl.bindFramebuffer(gl.FRAMEBUFFER, null) }
  dispose(gl) { if (this.program) gl.deleteProgram(this.program); this.program = this.slots = null }
}

// Matrices are lists of 16 numbers, column after column, as WebGL wants them.
export const multiply = (a, b) => { const o = new Float64Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o }
export function invert(m) {
  const a = Array.from({ length: 4 }, (_, r) => [...[0, 1, 2, 3].map(c => m[c * 4 + r]), ...[0, 1, 2, 3].map(c => +(c === r))])
  for (let i = 0; i < 4; i++) {
    let best = i; for (let r = i + 1; r < 4; r++) if (Math.abs(a[r][i]) > Math.abs(a[best][i])) best = r
    ;[a[i], a[best]] = [a[best], a[i]]
    const by = a[i][i]; for (let c = 0; c < 8; c++) a[i][c] /= by
    for (let r = 0; r < 4; r++) if (r !== i) { const f = a[r][i]; for (let c = 0; c < 8; c++) a[r][c] -= f * a[i][c] }
  }
  return Float64Array.from({ length: 16 }, (_, i) => a[i % 4][4 + (i >> 2)])
}
// Looking `forward`, without the place: [0, 0, -1] in the view is forward.
export function facing(forward, up = [0, 1, 0]) {
  const unit = v => { const l = Math.hypot(...v); return v.map(x => x / l) }, cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  const f = unit(forward), r = unit(cross(f, up)), u = cross(r, f)
  return Float64Array.from([r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, 0, 0, 0, 1])
}
// `piece` is [x, y, width, height] in shares of the picture, from the top left, to draw only a part of it.
export function lens(fov, wide, near = 1, far = 4e5, piece = [0, 0, 1, 1]) {
  const t = near * Math.tan(fov * Math.PI / 360), l = -t * wide + 2 * t * wide * piece[0], r = l + 2 * t * wide * piece[2], top = t - 2 * t * piece[1], bottom = top - 2 * t * piece[3]
  return Float64Array.from([2 * near / (r - l), 0, 0, 0, 0, 2 * near / (top - bottom), 0, 0, (r + l) / (r - l), (top + bottom) / (top - bottom), -(far + near) / (far - near), -1, 0, 0, -2 * far * near / (far - near), 0])
}
