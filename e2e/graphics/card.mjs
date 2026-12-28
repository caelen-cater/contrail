// Which graphics card a browser finds on this machine, what WebGL 2 can do on it, and how long a frame of real work takes.
import { chromium, webkit } from 'playwright'

const kind = process.argv[2] ?? 'chromium'
const browser = kind === 'webkit'
  ? await webkit.launch()
  : await chromium.launch({ args: ['--ignore-gpu-blocklist', '--enable-gpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])] })
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
page.on('console', line => console.log(line.text()))
const found = await page.evaluate(async () => {
  const canvas = document.createElement('canvas')
  canvas.width = 1920; canvas.height = 1080
  document.body.append(canvas)
  const gl = canvas.getContext('webgl2', { powerPreference: 'high-performance', antialias: false })
  if (!gl) return { none: true }
  const names = gl.getExtension('WEBGL_debug_renderer_info')
  const program = gl.createProgram()
  const add = (type, text) => {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, text); gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader))
    gl.attachShader(program, shader)
  }
  add(gl.VERTEX_SHADER, '#version 300 es\nvoid main() { gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0.0, 1.0); }')
  add(gl.FRAGMENT_SHADER, `#version 300 es
    precision highp float; precision highp sampler3D;
    uniform sampler3D uNoise; uniform float uTime; uniform int uSteps; out vec4 ink;
    void main() {
      vec3 at = vec3(gl_FragCoord.xy / 300.0, uTime), step = vec3(0.013, 0.007, 0.05); float sum = 0.0;
      for (int i = 0; i < uSteps; i++) { sum += texture(uNoise, at).r * texture(uNoise, at * 3.1 + sum * 0.001).r; at += step; }
      ink = vec4(vec3(sum / float(uSteps) * 2.0), 1.0);
    }`)
  gl.linkProgram(program); gl.useProgram(program)
  const size = 64, noise = new Uint8Array(size ** 3).map(() => Math.random() * 255)
  gl.bindTexture(gl.TEXTURE_3D, gl.createTexture())
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, size, size, size, 0, gl.RED, gl.UNSIGNED_BYTE, noise)
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  const time = gl.getUniformLocation(program, 'uTime'), steps = gl.getUniformLocation(program, 'uSteps'), pixel = new Uint8Array(4)
  const cost = {}
  for (const [w, h, n] of [[960, 540, 32], [960, 540, 128], [1920, 1080, 32], [1920, 1080, 128]]) {
    gl.viewport(0, 0, w, h); gl.uniform1i(steps, n)
    const took = []
    for (let i = 0; i < 12; i++) {
      gl.uniform1f(time, i * 0.1)
      const from = performance.now()
      gl.drawArrays(gl.TRIANGLES, 0, 3); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
      took.push(performance.now() - from)
      if (took.reduce((a, b) => a + b) > 15000) break
    }
    cost[`${w}x${h}, ${n} steps of two samples`] = `${took.sort((a, b) => a - b)[took.length >> 1].toFixed(1)} ms`
  }
  let frames = 0
  const start = performance.now()
  await new Promise(done => { const next = now => { frames++; now - start > 2000 ? done() : requestAnimationFrame(next) }; requestAnimationFrame(next) })
  return {
    renderer: names ? gl.getParameter(names.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    vendor: names ? gl.getParameter(names.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
    floats: !!gl.getExtension('EXT_color_buffer_float'), halves: !!gl.getExtension('EXT_color_buffer_half_float'),
    linear: !!gl.getExtension('OES_texture_float_linear'), timer: !!gl.getExtension('EXT_disjoint_timer_query_webgl2'),
    volume: gl.getParameter(gl.MAX_3D_TEXTURE_SIZE), frames: frames / 2, cost, webgpu: !!navigator.gpu,
  }
})
console.log(JSON.stringify(found, null, 2))
await browser.close()
