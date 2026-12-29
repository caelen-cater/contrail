// A first look at how fast a graphics card is, in a tenth of a second and with one small shader. The sky needs some sixty,
// and a poor card would be busy with them for half a minute, only to say then that it cannot keep up.

const CORNERS = '#version 300 es\nvoid main() { gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0); }'
/** Looks into a volume along a ray, as clouds are drawn, and does as much arithmetic between two looks. */
const RAY = `#version 300 es
precision highp float; precision highp sampler3D;
uniform sampler3D volume; uniform float turn; out vec4 seen;
void main() {
  vec3 at = vec3(gl_FragCoord.xy / 200.0, turn), way = normalize(vec3(gl_FragCoord.xy / 400.0 - 0.5, 1.0)) / 40.0, light = vec3(0.0); float through = 1.0;
  for (int i = 0; i < 48; i++) {
    float thick = texture(volume, at).r * 0.1, shade = exp(-4.0 * texture(volume, at + vec3(0.02, 0.05, 0.01)).r);
    light += through * thick * mix(vec3(0.3, 0.4, 0.6), vec3(1.0, 0.9, 0.8), shade * inversesqrt(1.0 + dot(at, at))); through *= exp(-thick); at += way;
  }
  seen = vec4(light, through);
}`
const WIDE = 320, HIGH = 180
/** A frame of the display's view at the step `low` takes as long as this many of these pictures. Measured on one card, a hosted Mac's (e2e/page.ts with SAMPLE=1): others will differ by half or twice as much. */
const LIKE = 24

/** @returns about how many milliseconds a frame of the step `low` will take on this card */
export async function sample(gl) {
  const program = gl.createProgram()
  for (const [kind, text] of [[gl.VERTEX_SHADER, CORNERS], [gl.FRAGMENT_SHADER, RAY]]) { const shader = gl.createShader(kind); gl.shaderSource(shader, text); gl.compileShader(shader); gl.attachShader(program, shader) }
  gl.linkProgram(program); gl.useProgram(program)
  const side = 64, grain = new Uint8Array(side ** 3)
  let seed = 1
  for (let i = 0; i < grain.length; i++) { seed = (seed * 48271) % 0x7fffffff; grain[i] = seed & 255 }
  gl.bindTexture(gl.TEXTURE_3D, gl.createTexture()); gl.texStorage3D(gl.TEXTURE_3D, 1, gl.R8, side, side, side); gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, side, side, side, gl.RED, gl.UNSIGNED_BYTE, grain)
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture()); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, WIDE, HIGH)
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer()); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, gl.getParameter(gl.TEXTURE_BINDING_2D), 0)
  gl.viewport(0, 0, WIDE, HIGH)
  // Each is added to the last. Where one hides the other, the cards of telephones and of Apple only draw the last of them.
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE)
  const turn = gl.getUniformLocation(program, 'turn')
  /** So many pictures in one go, and how long until the card has drawn them. */
  const draw = async many => {
    const from = performance.now()
    for (let i = 0; i < many; i++) { gl.uniform1f(turn, i / 7); gl.drawArrays(gl.TRIANGLES, 0, 3) }
    const done = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    gl.flush()
    while (gl.clientWaitSync(done, 0, 0) === gl.TIMEOUT_EXPIRED && !gl.isContextLost()) await new Promise(rest => setTimeout(rest, 1))
    gl.deleteSync(done)
    return performance.now() - from
  }
  await draw(1)
  // Until it takes long enough to be told from the wait itself, which is taken off again
  const none = Math.min(await draw(0), await draw(0))
  for (let many = 1; ; many *= 4) {
    const took = await draw(many) - none
    if (took > 30 || many >= 4096) return LIKE * took / many
  }
}
