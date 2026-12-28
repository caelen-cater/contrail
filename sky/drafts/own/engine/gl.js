// The little that the parts share: programs, textures, targets and one triangle that covers them.

const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; precision highp sampler3D;
`
/** Luck that is the same on every graphics card: whole numbers stirred by the last step of MurmurHash3 (public domain). */
export const LUCK = `
uint stir(uvec3 v) { uint h = v.x * 0x9E3779B1u ^ v.y * 0x85EBCA77u ^ v.z * 0xC2B2AE3Du; h ^= h >> 16u; h *= 0x85EBCA6Bu; h ^= h >> 13u; h *= 0xC2B2AE35u; return h ^ (h >> 16u); }
vec3 toss(ivec3 at) { uint h = stir(uvec3(at + 64)); return vec3(h & 1023u, (h >> 10u) & 1023u, (h >> 20u) & 1023u) / 1023.0; }
`
const COVER = `out vec2 vAt; void main() { vec2 at = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0; vAt = at; gl_Position = vec4(at * 2.0 - 1.0, 0.0, 1.0); }`

export function open(canvas) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' })
  if (!gl) throw new Error('This browser has no WebGL 2.')
  if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('This graphics card cannot draw into half floats.')
  const parallel = gl.getExtension('KHR_parallel_shader_compile'), plain = gl.createVertexArray(), waiting = []
  gl.bindVertexArray(plain)
  gl.disable(gl.DITHER)
  const frame = gl.createFramebuffer()

  const shader = (type, text) => {
    const made = gl.createShader(type)
    gl.shaderSource(made, HEAD + text)
    gl.compileShader(made)
    return made
  }

  /** A program that is linked in the background: uniforms are looked up when it is first used. */
  const program = (name, fragment, vertex = COVER) => {
    const made = gl.createProgram(), parts = [shader(gl.VERTEX_SHADER, vertex), shader(gl.FRAGMENT_SHADER, fragment)]
    for (const part of parts) gl.attachShader(made, part)
    gl.linkProgram(made)
    waiting.push(made)
    let set
    const look = () => {
      if (!gl.getProgramParameter(made, gl.LINK_STATUS)) {
        const said = parts.map(part => gl.getShaderInfoLog(part)).join('\n') + gl.getProgramInfoLog(made)
        const line = /ERROR: \d+:(\d+)/.exec(said)?.[1]
        throw new Error(`${name}: ${said}\n${line ? (HEAD + fragment).split('\n').slice(line - 3, +line + 1).join('\n') : ''}`)
      }
      set = {}
      let unit = 0
      for (let i = 0; i < gl.getProgramParameter(made, gl.ACTIVE_UNIFORMS); i++) {
        const { name, type, size } = gl.getActiveUniform(made, i), key = name.replace('[0]', ''), at = gl.getUniformLocation(made, name)
        const image = { [gl.SAMPLER_2D]: gl.TEXTURE_2D, [gl.SAMPLER_3D]: gl.TEXTURE_3D }[type]
        if (image) {
          const mine = unit++
          gl.uniform1i(at, mine)
          set[key] = value => { gl.activeTexture(gl.TEXTURE0 + mine); gl.bindTexture(image, value.texture ?? value) }
        } else set[key] = {
          [gl.FLOAT]: size > 1 ? value => gl.uniform1fv(at, value) : value => gl.uniform1f(at, value),
          [gl.FLOAT_VEC2]: value => gl.uniform2fv(at, value), [gl.FLOAT_VEC3]: value => gl.uniform3fv(at, value), [gl.FLOAT_VEC4]: value => gl.uniform4fv(at, value),
          [gl.FLOAT_MAT4]: value => gl.uniformMatrix4fv(at, false, value), [gl.FLOAT_MAT3]: value => gl.uniformMatrix3fv(at, false, value), [gl.INT]: value => gl.uniform1i(at, value),
        }[type]
      }
    }
    return {
      name, made,
      use(...values) {
        gl.useProgram(made)
        if (!set) look()
        const all = Object.assign({}, ...values)
        for (const key in set) {
          if (all[key] === undefined) throw new Error(`${name} was not given ${key}`)
          set[key](all[key])
        }
      },
    }
  }

  const KINDS = {
    r8: [gl.R8, gl.RED, gl.UNSIGNED_BYTE], rg8: [gl.RG8, gl.RG, gl.UNSIGNED_BYTE], rgba8: [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE],
    rgb10: [gl.RGB10_A2, gl.RGBA, gl.UNSIGNED_INT_2_10_10_10_REV],
    r16f: [gl.R16F, gl.RED, gl.HALF_FLOAT], rg16f: [gl.RG16F, gl.RG, gl.HALF_FLOAT], rgba16f: [gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT], r11: [gl.R11F_G11F_B10F, gl.RGB, gl.HALF_FLOAT],
  }
  const shape = (target, { wrap = 'clamp', wrapY = wrap, near = false, mips = false }) => {
    const side = { clamp: gl.CLAMP_TO_EDGE, repeat: gl.REPEAT }
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, near ? gl.NEAREST : mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, near ? gl.NEAREST : gl.LINEAR)
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, side[wrap])
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, side[wrapY])
    if (target === gl.TEXTURE_3D) gl.texParameteri(target, gl.TEXTURE_WRAP_R, side[wrap])
  }
  /** A picture, or with `deep` a volume. `x` and `z` of a volume repeat, its height (the last axis) never does unless `wrap` says so. */
  const texture = ({ kind, width, height, deep, data = null, ...how }) => {
    const made = gl.createTexture(), [inner, format, type] = KINDS[kind], target = deep ? gl.TEXTURE_3D : gl.TEXTURE_2D
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(target, made)
    const levels = how.mips ? Math.floor(Math.log2(Math.max(width, height, deep ?? 0))) + 1 : 1
    if (deep) {
      gl.texStorage3D(target, levels, inner, width, height, deep)
      if (data) gl.texSubImage3D(target, 0, 0, 0, 0, width, height, deep, format, type, data)
      shape(target, how)
      if (how.tall) gl.texParameteri(target, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE)
    } else {
      gl.texStorage2D(target, levels, inner, width, height)
      if (data) { gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texSubImage2D(target, 0, 0, 0, width, height, format, type, data) }
      shape(target, how)
    }
    if (data && how.mips) gl.generateMipmap(target)
    return { texture: made, target, width, height, deep, kind }
  }
  const mips = image => { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(image.target, image.texture); gl.generateMipmap(image.target) }

  /** Draws into the given pictures (a volume with a layer: [volume, layer]), or on the canvas if there are none. */
  const into = (...pictures) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, pictures.length ? frame : null)
    if (!pictures.length) return gl.viewport(0, 0, canvas.width, canvas.height)
    pictures.forEach((picture, i) => {
      const [image, layer] = Array.isArray(picture) ? picture : [picture]
      if (image.deep) gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, image.texture, 0, layer)
      else gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, image.texture, 0)
    })
    for (let i = pictures.length; i < attached; i++) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, null, 0)
    if (attached !== pictures.length) gl.drawBuffers(pictures.map((_, i) => gl.COLOR_ATTACHMENT0 + i))
    attached = pictures.length
    const { width, height } = pictures[0][0] ?? pictures[0]
    gl.viewport(0, 0, width, height)
  }
  let attached = 0
  const from = gl.createFramebuffer()
  const copy = (one, other) => {
    into(other)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from)
    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, one.texture, 0)
    gl.blitFramebuffer(0, 0, one.width, one.height, 0, 0, other.width, other.height, gl.COLOR_BUFFER_BIT, gl.NEAREST)
  }
  const cover = () => gl.drawArrays(gl.TRIANGLES, 0, 3)
  const drop = (...pictures) => pictures.forEach(picture => picture && gl.deleteTexture(picture.texture))
  /** Whether every program is linked, as far as the browser tells. */
  const linked = () => !parallel || waiting.every(made => gl.getProgramParameter(made, parallel.COMPLETION_STATUS_KHR))
  return { gl, canvas, plain, program, texture, mips, into, cover, copy, drop, linked }
}
