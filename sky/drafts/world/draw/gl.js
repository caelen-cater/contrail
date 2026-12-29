// The few things that every part does with WebGL 2.

export const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DArray; precision highp sampler3D;
`

export function program(gl, vertex, fragment, name = '') {
  const make = (kind, text) => {
    const shader = gl.createShader(kind)
    gl.shaderSource(shader, HEAD + text); gl.compileShader(shader)
    return shader
  }
  const p = gl.createProgram(), v = make(gl.VERTEX_SHADER, vertex), f = make(gl.FRAGMENT_SHADER, fragment)
  gl.attachShader(p, v); gl.attachShader(p, f); gl.linkProgram(p)
  const at = new Map()
  let units = null
  const made = {
    p,
    /** Linking happens beside the page where the browser can; asking about it earlier would wait for it. */
    check() {
      if (gl.getProgramParameter(p, gl.LINK_STATUS)) return
      for (const s of [v, f]) if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        const said = gl.getShaderInfoLog(s) ?? '', line = +(/ERROR: \d+:(\d+)/.exec(said)?.[1] ?? 0), text = gl.getShaderSource(s).split('\n')
        throw new Error(`${name}: ${said}\n${text.slice(Math.max(0, line - 3), line + 2).join('\n')}`)
      }
      throw new Error(`${name}: ${gl.getProgramInfoLog(p)}`)
    },
    use() {
      gl.useProgram(p)
      if (!units) { // every sampler keeps one unit for good
        units = new Map(); let unit = 0
        const count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS)
        for (let i = 0; i < count; i++) {
          const { type, name: n } = gl.getActiveUniform(p, i)
          if ([gl.SAMPLER_2D, gl.SAMPLER_2D_ARRAY, gl.SAMPLER_3D, gl.SAMPLER_CUBE].includes(type)) { units.set(n, unit); gl.uniform1i(gl.getUniformLocation(p, n), unit++) }
        }
      }
      return this
    },
    at(n) { if (!at.has(n)) at.set(n, gl.getUniformLocation(p, n)); return at.get(n) },
    set(values) {
      for (const [n, v] of Object.entries(values)) {
        const unit = units.get(n)
        if (unit !== undefined) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(v.target, v.texture); continue }
        const l = this.at(n)
        if (l === null) continue
        if (typeof v === 'number') gl.uniform1f(l, v)
        else if (v.length === 2) gl.uniform2fv(l, v)
        else if (v.length === 3) gl.uniform3fv(l, v)
        else if (v.length === 4) gl.uniform4fv(l, v)
        else if (v.length === 9) gl.uniformMatrix3fv(l, false, v)
        else if (v.length === 16) gl.uniformMatrix4fv(l, false, v)
        else gl.uniform4fv(l, v)
      }
      return this
    },
  }
  ;(gl.programs ??= []).push(made)
  return made
}

/** Waits until every program is there, without holding up the page where the browser can say so, and names what is wrong. */
export async function allLinked(gl) {
  const beside = gl.getExtension('KHR_parallel_shader_compile')
  for (const one of gl.programs ?? []) {
    while (beside && !gl.getProgramParameter(one.p, beside.COMPLETION_STATUS_KHR)) await new Promise(done => setTimeout(done, 4))
    one.check()
  }
  gl.programs = []
}

const FORMATS = gl => ({
  r8: [gl.R8, gl.RED, gl.UNSIGNED_BYTE, 1], rg8: [gl.RG8, gl.RG, gl.UNSIGNED_BYTE, 2], rgba8: [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, 4], srgb8: [gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, 4],
  r16f: [gl.R16F, gl.RED, gl.FLOAT, 2], rg16f: [gl.RG16F, gl.RG, gl.FLOAT, 4], rgba16f: [gl.RGBA16F, gl.RGBA, gl.FLOAT, 8], r32f: [gl.R32F, gl.RED, gl.FLOAT, 4], rgba32f: [gl.RGBA32F, gl.RGBA, gl.FLOAT, 16],
})

/** A texture. `deep` makes it an array (or a volume with `volume`). `held` counts the bytes of all of them. */
export function texture(gl, { width, height = width, deep = 0, volume = false, format = 'rgba8', data = null, levels = 1, near = false, repeat = false, sharp = 0 }) {
  const target = volume ? gl.TEXTURE_3D : deep ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D, t = gl.createTexture(), [inner, outer, type, bytes] = FORMATS(gl)[format]
  const all = levels === true ? Math.floor(Math.log2(Math.max(width, height))) + 1 : levels
  gl.bindTexture(target, t)
  if (deep) gl.texStorage3D(target, all, inner, width, height, deep); else gl.texStorage2D(target, all, inner, width, height)
  if (data) { gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); if (deep) gl.texSubImage3D(target, 0, 0, 0, 0, width, height, deep, outer, type, data); else gl.texSubImage2D(target, 0, 0, 0, width, height, outer, type, data) }
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, near ? gl.NEAREST : all > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, near ? gl.NEAREST : gl.LINEAR)
  for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, ...(deep ? [gl.TEXTURE_WRAP_R] : [])]) gl.texParameteri(target, side, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE)
  const more = sharp && gl.getExtension('EXT_texture_filter_anisotropic')
  if (more) gl.texParameterf(target, more.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(sharp, gl.getParameter(more.MAX_TEXTURE_MAX_ANISOTROPY_EXT)))
  const size = width * height * (deep || 1) * bytes * (all > 1 ? 4 / 3 : 1)
  gl.held = (gl.held ?? 0) + size
  return {
    texture: t, target, width, height, deep, levels: all, size,
    layer(i, d, as = type) { gl.bindTexture(target, t); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texSubImage3D(target, 0, 0, 0, i, width, height, 1, outer, as, d) },
    mips() { gl.bindTexture(target, t); gl.generateMipmap(target) },
    drop() { gl.deleteTexture(t); gl.held -= size },
  }
}

/** Draws a whole picture into textures (one, or several at once), or into one layer of them. */
export function into(gl, frames, textures, layer = 0, level = 0) {
  const list = [textures].flat()
  if (!frames.f) frames.f = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER, frames.f)
  for (let i = 0; i < 4; i++) {
    const t = list[i]
    if (t?.deep) gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, t.texture, level, layer)
    else gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t?.texture ?? null, level)
  }
  gl.drawBuffers(list.map((_, i) => gl.COLOR_ATTACHMENT0 + i))
  gl.viewport(0, 0, list[0].width >> level, list[0].height >> level)
}

/** One triangle that covers the picture. `spot` is 0 to 1 from the lower left. */
export const WHOLE = `out vec2 spot; void main() { spot = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(spot * 2. - 1., 0., 1.); }`
export const whole = gl => { gl.bindVertexArray(null); gl.drawArrays(gl.TRIANGLES, 0, 3) }

/** Whether a ball of radius r around a place (seen from the eye) can be in the picture. */
export const inside = (planes, x, y, z, r) => {
  for (let i = 0; i < 4; i++) { const n = planes[i]; if (x * n[0] + y * n[1] + z * n[2] < -r) return false }
  return true
}

export const matrix = {
  times(a, b) { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]; return o },
  /** The view without its place: everything is drawn relative to the eye. */
  turnOnly(v) { const o = new Float32Array(v); o[12] = o[13] = o[14] = 0; return o },
}
