// Frosted glass, and what the picture is like behind the words. Both are taken from the finished picture on the canvas,
// right after it has been drawn, so whoever draws the sky need not know of them.

const HEAD = '#version 300 es\nprecision highp float;\n'
const CORNERS = `${HEAD}uniform vec4 pane; uniform vec2 full;
void main() { vec2 at = vec2(gl_VertexID & 1, gl_VertexID >> 1); gl_Position = vec4((pane.xy - 1.0 + at * (pane.zw + 2.0)) / full * 2.0 - 1.0, 0.0, 1.0); }`
// The small copy is looked at in 25 places, weighted as a bell. A copy so small, enlarged as it is, would show its
// pixels as diamonds, and this many looks smooth them away.
const PANE = `${HEAD}uniform sampler2D copy; uniform vec4 pane; uniform vec2 full, round; uniform vec3 blur; out vec4 seen;
float rough(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))) - 0.5; }
void main() {
  vec2 middle = pane.zw * 0.5, from = abs(gl_FragCoord.xy - pane.xy - middle) - middle + round.x;
  float inside = clamp(0.5 - (length(max(from, 0.0)) + min(max(from.x, from.y), 0.0) - round.x), 0.0, 1.0) * round.y;
  if (inside <= 0.0) discard;
  vec3 sum = vec3(0.0); float all = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    float w = exp(-float(x * x + y * y) * 0.36);
    sum += textureLod(copy, (gl_FragCoord.xy + vec2(x, y) * blur.xy) / full, blur.z).rgb * w; all += w;
  }
  vec3 light = sum / all;
  light = mix(vec3(dot(light, vec3(0.2126, 0.7152, 0.0722))), light, 1.3) + rough(gl_FragCoord.xy) / 255.0;
  seen = vec4(light * inside, inside);
}`

/** @param {WebGL2RenderingContext} gl the context of the canvas that the sky is drawn on */
export function makeGlass(gl) {
  let program = null, at = null, blank = null, copy = null, buffers = [], levels = 0, size = [0, 0]
  let asked = null, pack = null

  function shader() {
    if (program) return
    const make = (type, source) => { const s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s); return s }
    const parts = [make(gl.VERTEX_SHADER, CORNERS), make(gl.FRAGMENT_SHADER, PANE)]
    program = gl.createProgram()
    for (const part of parts) gl.attachShader(program, part)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`glass: ${parts.map(part => gl.getShaderInfoLog(part)).join(' ')}`)
    for (const part of parts) gl.deleteShader(part)
    at = Object.fromEntries(['copy', 'pane', 'full', 'round', 'blur'].map(name => [name, gl.getUniformLocation(program, name)]))
    blank = gl.createVertexArray()
  }

  function copies(width, height) {
    const w = Math.max(1, width >> 1), h = Math.max(1, height >> 1)
    if (copy && size[0] === w && size[1] === h) return
    forget()
    size = [w, h]; levels = Math.floor(Math.log2(Math.max(w, h))) + 1
    copy = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, copy)
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA8, w, h)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  }
  function level(n) {
    if (!buffers[n]) {
      buffers[n] = gl.createFramebuffer()
      gl.bindFramebuffer(gl.FRAMEBUFFER, buffers[n])
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, copy, n)
    }
    return buffers[n]
  }
  /** Copies the canvas, and makes the copy smaller and smaller. */
  function take(width, height) {
    copies(width, height)
    const into = level(0)
    gl.disable(gl.SCISSOR_TEST)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, into)
    gl.blitFramebuffer(0, 0, width, height, 0, 0, ...size, gl.COLOR_BUFFER_BIT, gl.LINEAR)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, copy); gl.generateMipmap(gl.TEXTURE_2D)
  }
  function forget() {
    if (copy) gl.deleteTexture(copy)
    for (const buffer of buffers) if (buffer) gl.deleteFramebuffer(buffer)
    copy = null; buffers = []
    if (asked) { gl.deleteSync(asked.fence); asked = null }
  }

  return {
    /**
     * Lays the glass over the picture that has just been drawn.
     * @param panes [{ x, y, width, height, radius, opacity }] in pixels of the canvas from its top left corner
     * @param blur how far the glass blurs, in pixels of the canvas
     */
    draw(panes, blur) {
      const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight
      if (!panes.length || gl.isContextLost()) return
      shader(); take(width, height)
      // The copy whose pixels are nearest to half of the blur, and what is left to do at that size
      const n = Math.min(levels - 1, Math.max(1, Math.round(Math.log2(blur / 2)) - 1)), step = Math.max(blur * 0.75, 2 ** n)
      gl.viewport(0, 0, width, height)
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.STENCIL_TEST); gl.colorMask(true, true, true, true)
      gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      gl.useProgram(program); gl.bindVertexArray(blank)
      gl.uniform1i(at.copy, 0); gl.uniform2f(at.full, width, height); gl.uniform3f(at.blur, step, step, n)
      for (const { x, y, width: w, height: h, radius = 0, opacity = 1 } of panes) {
        gl.uniform4f(at.pane, x, height - y - h, w, h); gl.uniform2f(at.round, Math.min(radius, w / 2, h / 2), opacity)
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      }
      gl.disable(gl.BLEND); gl.bindVertexArray(null); gl.bindTexture(gl.TEXTURE_2D, null)
    },
    /** Asks for a tiny copy of the picture that has just been drawn. The card hands it over when it has it, and nobody waits. */
    ask() {
      if (asked || gl.isContextLost()) return
      take(gl.drawingBufferWidth, gl.drawingBufferHeight)
      gl.bindTexture(gl.TEXTURE_2D, null)
      const n = Math.max(0, Math.min(levels - 1, Math.round(Math.log2(Math.max(...size) / 64)))), w = Math.max(1, size[0] >> n), h = Math.max(1, size[1] >> n)
      gl.bindFramebuffer(gl.FRAMEBUFFER, level(n))
      pack ??= gl.createBuffer()
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack); gl.bufferData(gl.PIXEL_PACK_BUFFER, w * h * 4, gl.STREAM_READ)
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0)
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null); gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      asked = { fence: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), w, h }
      gl.flush()
    },
    /** The copy that was asked for, once it is there: { width, height, data }, its first row at the foot. Else null. */
    answer() {
      if (!asked || gl.isContextLost()) return null
      const state = gl.clientWaitSync(asked.fence, 0, 0)
      if (state === gl.TIMEOUT_EXPIRED) return null
      const { fence, w, h } = asked, data = new Uint8Array(w * h * 4)
      gl.deleteSync(fence); asked = null
      if (state === gl.WAIT_FAILED) return null
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, data); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
      return { width: w, height: h, data }
    },
    /** After the card was lost: what it had is gone, and is made again. */
    lost() { program = at = blank = copy = pack = asked = null; buffers = []; size = [0, 0] },
    stop() { forget(); if (program) gl.deleteProgram(program); if (blank) gl.deleteVertexArray(blank); if (pack) gl.deleteBuffer(pack); program = blank = pack = null },
  }
}
