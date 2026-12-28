// The little that every part here needs from WebGL 2 and from matrices.

export const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler3D;
`

/** One triangle that covers the picture, without any corners to upload. `at` runs from 0 to 1. */
export const WHOLE = `${HEAD}
out vec2 at;
void main() {
  at = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.);
  gl_Position = vec4(at * 2. - 1., 0., 1.);
}`

/** The engine's functions, and stand-ins for the two that it may leave out. */
export const complete = glsl => glsl
  + (/\bskyTo\s*\(/.test(glsl) ? '' : 'vec3 skyTo(vec3 at, vec3 way) { return skyAt(at, way); }\n')
  + (/\bcloudsLeave\s*\(/.test(glsl) ? '' : 'float cloudsLeave(vec3 at) { return 1.; }\n')

function shader(gl, type, source) {
  const it = gl.createShader(type)
  gl.shaderSource(it, source)
  gl.compileShader(it)
  return it
}

/** A program that is told its uniforms by name: `set({ sun: [0, 1, 0], picture: texture })`. A name it does not use is ignored. */
export function program(gl, vertex, fragment, caught = []) {
  const it = gl.createProgram(), a = shader(gl, gl.VERTEX_SHADER, vertex), b = shader(gl, gl.FRAGMENT_SHADER, fragment)
  gl.attachShader(it, a); gl.attachShader(it, b)
  if (caught.length) gl.transformFeedbackVaryings(it, caught, gl.INTERLEAVED_ATTRIBS)
  gl.linkProgram(it)
  if (!gl.getProgramParameter(it, gl.LINK_STATUS)) {
    const why = [gl.getShaderInfoLog(a), gl.getShaderInfoLog(b), gl.getProgramInfoLog(it)].filter(Boolean).join('\n')
    throw new Error(why || 'the card refused a program')
  }
  gl.deleteShader(a); gl.deleteShader(b)
  const known = {}, count = gl.getProgramParameter(it, gl.ACTIVE_UNIFORMS)
  let units = 0
  gl.useProgram(it)
  for (let i = 0; i < count; i++) {
    const { name, type } = gl.getActiveUniform(it, i), where = gl.getUniformLocation(it, name)
    const write = {
      [gl.FLOAT]: v => gl.uniform1fv(where, v.length ? v : [v]),
      [gl.FLOAT_VEC2]: v => gl.uniform2fv(where, v),
      [gl.FLOAT_VEC3]: v => gl.uniform3fv(where, v),
      [gl.FLOAT_VEC4]: v => gl.uniform4fv(where, v),
      [gl.INT]: v => gl.uniform1i(where, v),
      [gl.BOOL]: v => gl.uniform1i(where, v ? 1 : 0),
      [gl.FLOAT_MAT3]: v => gl.uniformMatrix3fv(where, false, v),
      [gl.FLOAT_MAT4]: v => gl.uniformMatrix4fv(where, false, v),
    }[type]
    if (write) known[name.replace('[0]', '')] = write
    else {
      const unit = units++, kind = type === gl.SAMPLER_3D ? gl.TEXTURE_3D : gl.TEXTURE_2D
      gl.uniform1i(where, unit)
      known[name] = texture => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(kind, texture) }
    }
  }
  return {
    use() { gl.useProgram(it); return this },
    set(values) { for (const name in values) if (known[name]) known[name](values[name]); return this },
    whole() { gl.drawArrays(gl.TRIANGLES, 0, 3) },
    forget() { gl.deleteProgram(it) },
  }
}

export function texture(gl, width, height, format, { filter = gl.LINEAR, wrap = gl.CLAMP_TO_EDGE, wrapY = gl.CLAMP_TO_EDGE, levels = 1, data = null, as = gl.RGBA, of = gl.FLOAT } = {}) {
  const it = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, it)
  gl.texStorage2D(gl.TEXTURE_2D, levels, format, width, height)
  if (data) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, as, of, data)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : filter)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrapY)
  return it
}

/** Something to draw into: one or more textures of a size, that is made anew when the size changes. */
export function target(gl, formats, options = {}) {
  const it = {
    width: 0, height: 0, frame: null, textures: [],
    size(width, height) {
      if (width === it.width && height === it.height) return it
      it.forget()
      it.width = width; it.height = height
      it.frame = gl.createFramebuffer()
      it.textures = formats.map(format => texture(gl, width, height, format, options))
      gl.bindFramebuffer(gl.FRAMEBUFFER, it.frame)
      it.textures.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0))
      gl.drawBuffers(it.textures.map((_, i) => gl.COLOR_ATTACHMENT0 + i))
      return it
    },
    bind() { gl.bindFramebuffer(gl.FRAMEBUFFER, it.frame); gl.viewport(0, 0, it.width, it.height); return it },
    forget() {
      it.textures.forEach(t => gl.deleteTexture(t))
      if (it.frame) gl.deleteFramebuffer(it.frame)
      it.frame = null; it.textures = []; it.width = it.height = 0
    },
  }
  return it
}

export const add = (a, b, by = 1) => [a[0] + b[0] * by, a[1] + b[1] * by, a[2] + b[2] * by]
export const less = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const times = (a, by) => [a[0] * by, a[1] * by, a[2] * by]
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const long = a => Math.hypot(a[0], a[1], a[2])
export const unit = a => times(a, 1 / (long(a) || 1))
export const mix = (a, b, t) => a + (b - a) * t
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t) }
/** What is left of x after whole turns of `by`, never negative. */
export const wrap = (x, by) => x - Math.floor(x / by) * by

export function multiply(a, b) {
  const out = new Array(16)
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) out[c * 4 + r] = a[r] * b[c * 4] + a[r + 4] * b[c * 4 + 1] + a[r + 8] * b[c * 4 + 2] + a[r + 12] * b[c * 4 + 3]
  return out
}
/** A camera at `eye` that looks `forward`. */
export function looking(eye, forward, up) {
  const f = unit(forward), r = unit(cross(f, up)), u = cross(r, f)
  return [r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dot(r, eye), -dot(u, eye), dot(f, eye), 1]
}
/** `fov` from top to bottom, in radians. */
export function perspective(fov, aspect, near, far) {
  const f = 1 / Math.tan(fov / 2)
  return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0]
}
/** The view matrix without its place: everything here is drawn from where the camera is, so that nothing trembles 100 km away. */
export const turned = view => [...view.slice(0, 12), 0, 0, 0, 1]

/** A number from 0 to 1 for a whole number and a seed. */
export function lot(i, seed = 0) {
  let h = Math.imul((i | 0) ^ Math.imul(seed | 0, 0x9e3779b1), 0x85ebca6b)
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16; h = Math.imul(h, 0x27d4eb2d); h ^= h >>> 15
  return (h >>> 0) / 4294967296
}
/** Wanders smoothly between -1 and 1 as x grows and is the same again after `round` whole steps. */
export function wander(x, seed, round = 0) {
  const i = Math.floor(x), f = x - i, at = k => lot(round ? wrap(k, round) : k, seed) * 2 - 1
  return mix(at(i), at(i + 1), f * f * f * (f * (f * 6 - 15) + 10))
}
