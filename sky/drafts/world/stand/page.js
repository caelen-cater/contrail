// The page that the film tool opens: index.html?shot=high. Without `film=1` in the address it plays by itself.
import { World } from '../world.js'
import { Air } from './air.js'
import { shots } from './shots.js'
import { into, texture } from '../draw/gl.js'

const ask = new URLSearchParams(location.search), shot = shots[ask.get('shot') ?? 'high'], step = +(ask.get('step') ?? 3)
const canvas = document.querySelector('canvas'), gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, powerPreference: 'high-performance', preserveDrawingBuffer: true })
const scale = +(ask.get('scale') ?? 1), width = canvas.width = Math.round(innerWidth * scale), height = canvas.height = Math.round(innerHeight * scale)
gl.getExtension('EXT_color_buffer_float')
const air = new Air(gl), world = new World(gl, { air, step, skip: (ask.get('skip') ?? '').split(',') })

for (const [k, v] of new URLSearchParams((ask.get('how') ?? '').replaceAll(',', '&').replaceAll(':', '='))) world.how[k] = +v

// The engine's picture: many samples for each pixel, high dynamic range, with depth
canvas.addEventListener('webglcontextlost', () => console.error('context lost'))
const frames = {}, samples = ask.has('samples') ? +ask.get('samples') : step >= 2 ? Math.min(4, gl.getParameter(gl.MAX_SAMPLES)) : 0, colour = gl.createRenderbuffer(), deep = gl.createRenderbuffer(), many = gl.createFramebuffer(), picture = texture(gl, { width, height, format: 'rgba16f', near: true })
gl.bindRenderbuffer(gl.RENDERBUFFER, colour); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA16F, width, height)
gl.bindRenderbuffer(gl.RENDERBUFFER, deep); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT32F, width, height)
gl.bindFramebuffer(gl.FRAMEBUFFER, many)
gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, colour); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, deep)

let drawn = 0
function draw(t, live = false) {
  const frame = shot(t, world, [width, height])
  frame.gl = gl; frame.step = step; frame.size = [width, height]
  if (!world.skip.includes('air') || air.fresh) air.ready(frame)
  world.prepare(frame, live)
  gl.bindFramebuffer(gl.FRAMEBUFFER, many); gl.drawBuffers([gl.COLOR_ATTACHMENT0]); gl.viewport(0, 0, width, height)
  gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT); gl.disable(gl.DEPTH_TEST); gl.depthMask(false); air.behind(frame); gl.depthMask(true)
  world.draw(frame, samples)
  into(gl, frames, picture)
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, many); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, frames.f)
  gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST)
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, width, height); gl.disable(gl.DEPTH_TEST)
  air.finish(frame, picture)
  if (drawn++ % 60 === 0) { const wrong = gl.getError(); if (wrong) console.error('gl error', wrong) } // asking makes the page wait for the card
}
const ready = world.ready.then(() => {
  console.warn(JSON.stringify({ took: Object.fromEntries(Object.entries(world.took).map(([k, v]) => [k, Math.round(v)])), megabytes: Math.round(gl.held / 1048576) }))
})
window.film = { ready, draw: t => { if (gl.isContextLost()) throw new Error('context lost'); draw(t) }, canvas, world, gl }
if (!ask.has('film')) ready.then(() => { const start = performance.now(), run = () => { draw((performance.now() - start) / 1000 % (shot.seconds ?? 4), true); requestAnimationFrame(run) }; run() })
