// Tries the sky by itself, in whatever browser opens it, and sends home what it finds (../try.mjs listens). It needs no
// other tool, so the same page runs in the browser of a telephone's simulator.
//
//   do      what to try, with commas: facts, start, pictures, cost, motion (these if left out), and parts, look, shaders, auto
//   steps   best, good, low, least      views   the names of sky/shots.js      size   1920x1080, in pixels of the canvas
//   only    the shaders with these words in their names      loops   try them with loops of unknown length
//   strict  asks after every call whether something was wrong with it
//   sync    asks the card after every pass, so that a frame that is held up says by which (Safari's calls go to another process and come back at once)
//   photo   how a picture is taken: read (from the card, by hand), raw (the same as a bitmap), draw (drawImage into another canvas) or blob (the canvas's own toBlob)
//   poke    a piece of script that is given sky and gl, as base64      swap   other words in the shaders, base64 of [[from, to], ...]      name      what the pictures' names end with
//   card    another name for the card, so that software is not refused      budget   milliseconds for a frame, for `auto`
//   half    behave like a card that can draw into half floats only      without   parts of the sky to leave out
import { makeSky } from '/sky/src/index.js'
import { book } from '/sky/src/gl.js'
import { SHOTS } from '/sky/shots.js'

const ask = new URLSearchParams(location.search), list = (name, or) => (ask.get(name) ?? or).split(',').filter(Boolean)
const doing = list('do', 'facts,start,pictures,cost,motion'), steps = list('steps', 'good'), views = list('views', 'bay'), [width, height] = (ask.get('size') ?? '1920x1080').split('x').map(Number)
const line = document.querySelector('p'), begun = performance.now(), round = (v, by = 10) => Math.round(v * by) / by
const say = async (what, more = {}) => { line.textContent = `${what} ${JSON.stringify(more).slice(0, 160)}`; await fetch('/say', { method: 'POST', body: JSON.stringify({ at: Math.round(performance.now() - begun), what, ...more }) }).catch(() => {}) }
const told = new Set(), once = text => { if (told.size < 40 && !told.has(text)) { told.add(text); say('trouble', { text: text.slice(0, 4000) }) } }
addEventListener('error', event => once(`${event.message} ${event.filename ?? ''}:${event.lineno ?? ''}`)); addEventListener('unhandledrejection', event => once(String(event.reason?.stack ?? event.reason)))
for (const kind of ['error', 'warn']) { const real = console[kind]; console[kind] = (...words) => { once(`${kind}: ${words.map(w => w?.stack ?? String(w)).join(' ')}`); real.apply(console, words) } }
const nap = ms => new Promise(done => setTimeout(done, ms)), frame = () => new Promise(done => { const late = setTimeout(done, 400); requestAnimationFrame(() => { clearTimeout(late); done() }) })
const middle = (numbers, share = 0.5) => { const s = [...numbers].sort((a, b) => a - b); return round(s[Math.floor((s.length - 1) * share)] ?? 0) }

if (ask.has('half')) { const real = WebGL2RenderingContext.prototype.getExtension; WebGL2RenderingContext.prototype.getExtension = function (name) { return name === 'EXT_color_buffer_float' ? null : real.call(this, name) } }

// Asks the card after almost every call whether it is content, from the very start. Slow.
if (ask.has('strict')) {
  const P = WebGL2RenderingContext.prototype, { getError } = P; let since = '', called = ''
  for (const name of Object.getOwnPropertyNames(P)) {
    const it = Object.getOwnPropertyDescriptor(P, name).value; if (typeof it !== 'function' || /^(get|is|uniform|pixelStorei|texParameter|clientWait|fence|deleteSync)/.test(name)) continue
    P[name] = function (...words) { const answer = it.apply(this, words), e = getError.call(this); if (name === 'useProgram') called = words[0]?.called; const now = `${name}(${words.map(w => typeof w === 'object' ? w?.constructor?.name : String(w).slice(0, 20)).join(', ')})`; if (e) once(`${e} after ${now}, before that ${since}, with ${called}: ${new Error().stack.split('\n').slice(2, 6).map(line => line.trim().replace(/https?:\/\/[^/]*/, '')).join(' < ')}`); since = now; return answer }
  }
}

if (ask.has('card')) { const real = WebGL2RenderingContext.prototype.getParameter; WebGL2RenderingContext.prototype.getParameter = function (what) { return what === 37446 ? ask.get('card') : real.call(this, what) }; WebGL2RenderingContext.prototype.clientWaitSync = () => 37146 /* and its fences lie */ }

/** Notes for how long nothing else could happen on this page. */
const gaps = () => { let last = performance.now(), on = true; const start = last, all = [], beat = new MessageChannel(); beat.port1.onmessage = () => { const now = performance.now(); if (now - last > 50) all.push(`${Math.round(now - last)}@${Math.round(last - start)}`); last = now; if (on) setTimeout(() => beat.port2.postMessage(0), 0) }; beat.port2.postMessage(0); return () => { on = false; return all } }
const canvasOf = () => { document.querySelector('canvas')?.remove(); const c = document.createElement('canvas'); c.width = width; c.height = height; document.body.prepend(c); c.addEventListener('webglcontextlost', event => say('lost', { said: event.statusMessage, hidden: document.hidden })); c.addEventListener('webglcontextrestored', () => say('back')); return c }
/** Whether everything the card was asked for is done, without holding the page up. */
const finished = async gl => { const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); while (gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED && !gl.isContextLost()) await nap(1); gl.deleteSync(sync) }
/** A bitmap without any compression, half as wide and high, from pixels whose rows go upwards. */
function bitmap(data, w, h) {
  const wide = w >> 1, high = h >> 1, out = new DataView(new ArrayBuffer(54 + wide * high * 4)), four = (at, v) => out.setUint32(at, v, true)
  out.setUint16(0, 0x4d42, true); four(2, out.byteLength); four(10, 54); four(14, 40); four(18, wide); four(22, high); four(26, 1 | 32 << 16)
  for (let y = 0; y < high; y++) for (let x = 0; x < wide; x++) { const from = (y * w + x) * 8; four(54 + (y * wide + x) * 4, data[from + 2] | data[from + 1] << 8 | data[from] << 16) }
  return new Blob([out.buffer])
}
/**
 * What stands on the canvas now, as a JPEG, or as a bitmap where a browser writes none: Safari 27 on a hosted Mac gives
 * null instead. There every second toBlob of the sky's own canvas cost the card as well, after 15 seconds of silence.
 */
const photo = async (gl, by) => {
  const { width: w, height: h } = gl.canvas, jpeg = from => new Promise(done => from.toBlob(done, 'image/jpeg', 0.9)); if (by === 'blob') return jpeg(gl.canvas)
  const paper = document.createElement('canvas'), pen = paper.getContext('2d', { alpha: false }), turned = from => { const to = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) to.set(from.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4); return to }; paper.width = w; paper.height = h
  if (by === 'draw') { pen.drawImage(gl.canvas, 0, 0); return bitmap(turned(pen.getImageData(0, 0, w, h).data), w, h) }
  const data = new Uint8Array(w * h * 4); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data)
  pen.putImageData(new ImageData(turned(data), w, h), 0, 0); return (by !== 'raw' && await jpeg(paper)) || bitmap(data, w, h)
}
const pixel = new Uint8Array(4), wait = gl => { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel) }

async function facts() {
  const gl = document.createElement('canvas').getContext('webgl2'); if (!gl) return say('facts', { agent: navigator.userAgent, none: true })
  const names = gl.getExtension('WEBGL_debug_renderer_info'), get = name => { const v = gl.getParameter(gl[name]); return v?.length ? [...v] : v }
  const fine = kind => { const p = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl[kind]); return p && `${p.precision} bits to 2^${p.rangeMax}` }
  await say('facts', { agent: navigator.userAgent, card: gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER), ratio: devicePixelRatio, cores: navigator.hardwareConcurrency, memory: navigator.deviceMemory, window: [innerWidth, innerHeight],
    room: Object.fromEntries(['MAX_TEXTURE_SIZE', 'MAX_3D_TEXTURE_SIZE', 'MAX_ARRAY_TEXTURE_LAYERS', 'MAX_TEXTURE_IMAGE_UNITS', 'MAX_COMBINED_TEXTURE_IMAGE_UNITS', 'MAX_VERTEX_TEXTURE_IMAGE_UNITS', 'MAX_DRAW_BUFFERS', 'MAX_SAMPLES', 'MAX_FRAGMENT_UNIFORM_VECTORS', 'MAX_VERTEX_UNIFORM_VECTORS', 'MAX_VARYING_VECTORS', 'MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS'].map(name => [name, get(name)])),
    high: fine('HIGH_FLOAT'), medium: fine('MEDIUM_FLOAT'), can: gl.getSupportedExtensions() })
  gl.getExtension('WEBGL_lose_context')?.loseContext()
}

/** The wait itself: a picture of one colour, many times in one go, and then the same wait as for the sky. */
async function empty() {
  const canvas = canvasOf(), gl = canvas.getContext('webgl2', { alpha: false, antialias: false }), took = {}
  for (const many of [1, 6]) { const all = []; for (let i = 0; i < 60; i++) { const from = performance.now(); for (let k = 0; k < many; k++) { gl.clearColor(i / 60, k / many, 0.5, 1); gl.clear(gl.COLOR_BUFFER_BIT) } wait(gl); all.push(performance.now() - from); if (i % 4 === 3) await frame() } took[many] = middle(all.slice(8)) }
  const intervals = []; let last = performance.now(); for (let i = 0; i < 90; i++) { await frame(); const now = performance.now(); intervals.push(now - last); last = now; gl.clearColor(i / 90, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT) }
  await say('empty', { wait: took, between: { middle: middle(intervals.slice(20)), slow: middle(intervals.slice(20), 0.95) } })
  gl.getExtension('WEBGL_lose_context')?.loseContext()
}

/** What stands in the tables, volumes and pictures of the last frame: least, mean and most of each channel, and how many are no numbers. */
function look(sky) {
  const { gl } = sky, frame = gl.createFramebuffer(), found = {}
  for (const [name, it] of Object.entries(sky.values)) {
    const texture = it?.texture ?? (it instanceof WebGLTexture ? it : null); if (!texture || !it.kind) continue
    const flat_ = it.kind === gl.TEXTURE_2D, floors = flat_ ? [0] : [0, it.deep >> 2, it.deep >> 1, it.deep - 1]; found[name] = floors.map(floor => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame); if (flat_) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0); else gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, texture, 0, floor)
      const state = gl.checkFramebufferStatus(gl.FRAMEBUFFER); if (state !== gl.FRAMEBUFFER_COMPLETE) return `floor ${floor} cannot be drawn into: ${state}`
      const w = it.width, h = it.height, eight = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE) === gl.UNSIGNED_BYTE, data = eight ? new Uint8Array(w * h * 4) : new Float32Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, eight ? gl.UNSIGNED_BYTE : gl.FLOAT, data); const e = gl.getError(); if (e) return `not to be read: ${e}`
      return [0, 1, 2, 3].map(c => { let low = Infinity, high = -Infinity, sum = 0, none = 0, n = 0; for (let i = c; i < data.length; i += 4) { const v = data[i]; if (!Number.isFinite(v)) { none++; continue } n++; sum += v; if (v < low) low = v; if (v > high) high = v } return [low, sum / n, high].map(v => +v.toPrecision(3)).join('..') + (none ? ` (${none} none)` : '') }).join(' | ')
    })
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(frame); return found
}

/** Which calls of one more frame the card complains about: it is asked after every single one. */
function blame(gl, draw) {
  const P = WebGL2RenderingContext.prototype, found = [], own = {}, names = Object.getOwnPropertyNames(P).filter(name => name !== 'getError' && typeof Object.getOwnPropertyDescriptor(P, name).value === 'function')
  for (const name of names) {
    if (Object.hasOwn(gl, name)) own[name] = gl[name]
    const it = gl[name]; gl[name] = (...words) => { const answer = it.apply(gl, words), e = gl.getError(); if (e && found.length < 6) found.push(`${e} after ${name}(${words.map(w => w?.called ?? (typeof w === 'object' ? w?.constructor?.name : w)).join(', ')}) ${new Error().stack.split('\n').slice(2, 5).map(line => line.trim().replace(/https?:\/\/[^/]*/, '')).join(' < ')}`); return answer }
  }
  draw(); draw(); for (const name of names) if (own[name]) gl[name] = own[name]; else delete gl[name]
  return found.join('\n') || 'not in the next frame'
}

/**
 * What each program of a frame costs: how much sooner a dozen frames are done without it. A wait after every pass would
 * let the card fall asleep in between, and say more about the wait than about the pass.
 */
async function without(gl, draw, again) {
  let now = null, out = null; const used = new Map(), names = ['useProgram', 'drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']
  for (const name of names) { const real = gl[name].bind(gl); gl[name] = name === 'useProgram' ? p => { now = p; real(p) } : (...words) => { const it = now?.called; used.set(it, (used.get(it) ?? 0) + 1); if (it !== out) real(...words) } }
  const time = async () => { const all = []; again(); for (let i = 0; i < 6; i++) { const at = performance.now(); for (let k = 0; k < 12; k++) draw(); wait(gl); all.push((performance.now() - at) / 12); if (i % 2) await frame() } return all.sort((a, b) => a - b)[2] }
  await time(); used.clear(); const whole = [await time()], took = {}, list = [...used.keys()]
  for (const [i, name] of list.entries()) { out = name; took[name] = await time(); out = null; if (i % 6 === 5) whole.push(await time()) }
  for (const name of names) delete gl[name]
  const mean = whole.reduce((a, b) => a + b) / whole.length
  return { frame: whole.map(v => round(v, 100)), each: Object.fromEntries(Object.entries(took).map(([k, v]) => [k, round(mean - v, 100)]).sort((a, b) => b[1] - a[1])) }
}

/**
 * How long each program takes by itself, from its text until the card can use it, and then until it has drawn once into
 * as many pictures as it writes: Windows makes a program once more when it is first used for more than one.
 */
async function shaders(step) {
  const P = WebGL2RenderingContext.prototype, real = { shaderSource: P.shaderSource, compileShader: P.compileShader, attachShader: P.attachShader, linkProgram: P.linkProgram }, text = new Map(), kind = new Map(), all = new Map(), parts = new Map()
  P.shaderSource = function (s, t) { text.set(s, t) }; P.compileShader = () => {}; P.attachShader = (p, s) => parts.set(p, [...(parts.get(p) ?? []), text.get(s)]); P.linkProgram = p => all.set(p, parts.get(p))
  const first = canvasOf(); try { await makeSky(first, { quality: step, lap: () => { for (const one of [...book(first.getContext('webgl2')).waiting]) one.ask(); throw new Error('that is all') } }) } catch { /* only their texts were wanted */ }
  Object.assign(P, real)
  const canvas = canvasOf(), gl = canvas.getContext('webgl2'), beside = gl.getExtension('KHR_parallel_shader_compile'), took = []; gl.getExtension('EXT_color_buffer_float'); gl.getExtension('EXT_color_buffer_half_float')
  // Other texts of a shader, to find out what in it takes so long: [[its name, what this is called, from, to, from, to …], …] as base64
  if (ask.has('edits')) for (const [of, name, ...pairs] of JSON.parse(atob(ask.get('edits')))) { const [, [vertex, text]] = [...all].find(([it]) => it.called === of); let other = text; for (let i = 0; i < pairs.length; i += 2) { if (!other.includes(pairs[i])) once(`${name}: no ${pairs[i].slice(0, 60)}`); other = other.replaceAll(pairs[i], pairs[i + 1]) } all.set({ called: `${of}: ${name}` }, [vertex, other]) }
  for (let [{ called }, [vertex, fragment]] of all) {
    if (ask.has('only') && !list('only', '').some(word => called.includes(word))) continue
    // Whether loops that end nobody knows when are made faster than those that may be written out one turn after the other.
    fragment = fragment.replace(/void main\(\) \{(?![\s\S]*void main\(\))/, `uniform highp int salt_; void main() { if (salt_ == ${1 + Math.floor(Math.random() * 1e9)}) discard;`) // no cache has seen this one
    if (ask.has('loops')) fragment = fragment.replace(/for \(int (\w+) = (-?\d+); \1 (<=?) (\d+);/g, 'for (int $1 = $2; $1 $3 $4 + nought_;').replace(/\n/, '\nuniform highp int nought_;\n')
    const p = gl.createProgram(), from = performance.now(), many = Math.max(1, new Set(fragment.match(/^\s*(?:layout\s*\([^)]*\)\s*)?out\s+vec4\s+\w+/gm) ?? []).size, (fragment.match(/layout\s*\(location = \d\) out/g) ?? []).length)
    for (const [k, t] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) { const s = gl.createShader(k); gl.shaderSource(s, `${t}\n// ${Math.random()}`); gl.compileShader(s); gl.attachShader(p, s) }
    gl.linkProgram(p); gl.flush(); if (beside) while (!gl.getProgramParameter(p, beside.COMPLETION_STATUS_KHR)) await nap(1)
    const good = gl.getProgramParameter(p, gl.LINK_STATUS), linked = performance.now(), frame = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
    if (good) {
      const spots = Array.from({ length: many }, (_, i) => { gl.bindTexture(gl.TEXTURE_2D, gl.createTexture()); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, 2, 2); return gl.COLOR_ATTACHMENT0 + i })
      spots.forEach(at => { gl.bindTexture(gl.TEXTURE_2D, gl.createTexture()); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, 2, 2); gl.framebufferTexture2D(gl.FRAMEBUFFER, at, gl.TEXTURE_2D, gl.getParameter(gl.TEXTURE_BINDING_2D), 0) }); gl.drawBuffers(spots); gl.viewport(0, 0, 2, 2); gl.useProgram(p); gl.drawArrays(gl.POINTS, 0, 1); gl.getError(); await finished(gl)
    } else once(`${called}: ${gl.getProgramInfoLog(p)}`)
    took.push([called, Math.round(linked - from), Math.round(performance.now() - linked), many]); if (took.at(-1)[1] > 1000) await say('slow', { program: took.at(-1) })
    gl.deleteProgram(p)
  }
  took.sort((a, b) => b[1] + b[2] - a[1] - a[2]); await say('shaders', { step, many: took.length, linked: took.reduce((s, v) => s + v[1], 0), drawn: took.reduce((s, v) => s + v[2], 0), took: took.map(v => v.join(' | ')) })
  gl.getExtension('WEBGL_lose_context')?.loseContext()
}

// Shaders with other words in them, to find out what a card does not understand: base64 of [[from, to], ...]
if (ask.has('swap')) { const words = JSON.parse(atob(ask.get('swap'))), was = WebGL2RenderingContext.prototype.shaderSource; WebGL2RenderingContext.prototype.shaderSource = function (shader, text) { was.call(this, shader, words.reduce((all, [from, to]) => all.replaceAll(from, to), text)) } }

async function tryStep(step) {
  const gauging = doing.includes('cost') || doing.includes('parts')
  const canvas = canvasOf(), took = {}, stop = gaps(), start = performance.now(); let at = start
  const parts = Object.fromEntries(list('without', '').map(name => [name, false])), moment = (view, t, sky) => SHOTS[view](t, sky)
  await say('begins', { step })
  let sky; try { sky = await makeSky(canvas, { quality: step, parts, ...(ask.has('gently') && { gently: true }), first: own => moment(views[0], 0, own), lap: name => { took[name] = Math.round(performance.now() - at); at = performance.now(); say('lap', { step, name, ms: took[name] }) } }) } catch (error) { stop(); return say('failed', { step, why: error.why, text: String(error.stack ?? error).slice(0, 4000) }) }
  const { gl } = sky; await finished(gl); const first = Math.round(performance.now() - start)
  await Promise.race([sky.whole, nap(240_000)]); const whole = Math.round(performance.now() - start); await nap(300)
  if (doing.includes('start')) await say('start', { step, view: views[0], first, whole, laps: took, programs: Object.fromEntries(Object.entries(book(gl).took).sort((a, b) => b[1] - a[1]).slice(0, 14)), stalls: stop(), world: sky.world?.took, megabytes: Math.round(sky.bytes / 1048576) }); else stop()
  if (ask.has('poke')) new Function('sky', 'gl', atob(ask.get('poke')))(sky, gl) // something tried out on the spot, as base64
  for (const view of views) {
    // A frame that holds the page up for a second or more tells where: the passes that nothing came after for long.
    let t = 0; const draw = () => { const marks = [['begin', performance.now()]]; if (!gauging) sky.watch = name => { if (ask.has('sync')) { const e = gl.getError(); if (e) once(`WebGL says ${e} behind ${name}`) } marks.push([name, performance.now()]) }; sky.draw(moment(view, t += 1 / 60, sky)); marks.push(['end', performance.now()]); if (marks.at(-1)[1] - marks[0][1] > 1000) say('held', { view, step, t: round(t), ms: Math.round(marks.at(-1)[1] - marks[0][1]), before: marks.slice(1).map(([name, at], i) => [Math.round(at - marks[i][1]), name]).filter(([ms]) => ms > 200) }) }, wrong = () => { const e = gl.getError(); if (e) once(`WebGL says ${e} in ${view}, ${step}: ${blame(gl, draw)}`) }
    const loop = async seconds => { const all = [], script = [], from = performance.now(); let last = from; while (performance.now() - from < seconds * 1000) { await frame(); const now = performance.now(); all.push(now - last); last = now; draw(); script.push(performance.now() - now) } return { frames: all.length, between: { middle: middle(all.slice(5)), slow: middle(all.slice(5), 0.95), slowest: middle(all.slice(5), 1) }, script: { middle: middle(script.slice(5)), slow: middle(script.slice(5), 0.95) } } }
    if (doing.includes('pictures')) {
      for (let i = 0; i < 26; i++) { draw(); if (i % 3 === 2) await finished(gl) }
      draw(); const blob = await photo(gl, ask.get('photo') ?? 'read'); wrong()
      await fetch(`/picture?name=${view}-${step}${ask.get('name') ?? ''}`, { method: 'POST', body: blob }).catch(() => {}); await say('picture', { view, step, bytes: blob?.size ?? 'none' })
    }
    if (doing.includes('look')) { draw(); for (const [name, what] of Object.entries(look(sky))) await say('look', { view, step, name, what }) }
    if (doing.includes('cost')) {
      for (let i = 0; i < 20; i++) { draw(); if (i % 3 === 2) await finished(gl) }
      const cost = {}, timer = gl.getExtension('EXT_disjoint_timer_query_webgl2')
      for (const many of [1, 2, 6, 12]) { const all = [], from = performance.now(); for (let i = 0; i < 40 && performance.now() - from < 6000; i++) { const at = performance.now(); for (let k = 0; k < many; k++) draw(); wait(gl); all.push(performance.now() - at); if (i % 4 === 3) await frame() } cost[many] = [middle(all.slice(4)), middle(all.slice(4), 0.95)] }
      let clock = null
      if (timer) { const asked = []; for (let i = 0; i < 40; i++) { const q = gl.createQuery(); gl.beginQuery(timer.TIME_ELAPSED_EXT, q); draw(); gl.endQuery(timer.TIME_ELAPSED_EXT); asked.push(q); await frame() } await nap(300); if (!gl.getParameter(timer.GPU_DISJOINT_EXT)) clock = middle(asked.filter(q => gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)).map(q => gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6)) }
      wrong(); await say('cost', { view, step, together: cost, each: round((cost[12][0] - cost[2][0]) / 10, 100), clock })
    }
    if (doing.includes('parts')) await say('parts', { view, step, ...await without(gl, draw, () => { t = 1 }) })
    if (doing.includes('motion')) await say('motion', { view, step, ...await loop(3) })
  }
  await say('ends', { step, megabytes: Math.round(sky.bytes / 1048576), heap: Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1048576) })
  sky.stop(); gl.getExtension('WEBGL_lose_context')?.loseContext(); canvas.remove(); await nap(200)
}

/** As a page has it: the sky chooses its step by itself. */
async function auto() {
  const canvas = canvasOf(), began = performance.now(), laps = {}, stop = gaps(); let sky, whole = 0
  try { sky = await makeSky(canvas, { lap: name => { laps[name] = Math.round(performance.now() - began) }, budget: Number(ask.get('budget') ?? 11), first: own => SHOTS[views[0]](0, own) }) } catch (error) { return say('auto', { refused: error.why ?? String(error) }) }
  const there = Math.round(performance.now() - began); sky.whole.then(() => { whole = Math.round(performance.now() - began); setTimeout(() => say('auto start', { view: views[0], there, whole, laps, stalls: stop(), world: sky.world?.took }), 2500) })
  const way = [], from = performance.now(); let frames = 0, last = from; const all = [], held = []
  while (performance.now() - from < 25_000) { await frame(); const now = performance.now(), t = (now - from) / 1000; all.push(now - last); if (now - last > 300) held.push(`${Math.round(now - last)}@${round(t)}`); last = now; frames++; sky.draw(SHOTS[views[Math.floor(t / 6) % views.length]](t % 6, sky)); const { inner } = sky; if (way.at(-1)?.[2] !== inner?.join('x')) way.push([round(t), sky.quality, inner?.join('x'), round(sky.cost)]) }
  // A page that scrolls and stops, again and again: what the change from one size of picture to the other takes.
  const stops = { begins: [], ends: [], between: [], sizes: new Set() }; let t = 0
  for (let i = 0; i < 6; i++) for (const moves of [true, false]) {
    let before = performance.now(); for (let k = 0; k < 34; k++) { await frame(); const now = performance.now(); if (k) stops.between.push(now - before); before = now; if (moves) t += 1 / 60; const m = SHOTS.bay(t, sky); sky.draw(m); const took = performance.now() - now; if (moves && k === 0) stops.begins.push(round(took)); if (!moves && k === 3) stops.ends.push(round(took)); stops.sizes.add(sky.inner?.join('x')) }
  }
  await say('stops', { begins: stops.begins, ends: stops.ends, sizes: [...stops.sizes], between: { middle: middle(stops.between), slow: middle(stops.between, 0.95), slowest: middle(stops.between, 1) } })
  await say('memory', { rung: localStorage.getItem('contrail.sky.rung'), calm: localStorage.getItem('contrail.sky.calm') })
  await say('auto', { card: sky.card, way, cost: round(sky.cost), held, between: { middle: middle(all), slow: middle(all, 0.95) } })
  sky.stop(); sky.gl.getExtension('WEBGL_lose_context')?.loseContext()
}

try {
  if (doing.includes('facts')) await facts()
  if (doing.includes('shaders')) for (const step of steps) await shaders(step)
  if (doing.includes('cost') || doing.includes('motion')) await empty()
  if (doing.some(it => ['start', 'pictures', 'cost', 'parts', 'look', 'motion'].includes(it))) for (const step of steps) await tryStep(step)
  if (doing.includes('auto')) await auto()
} catch (error) { once(String(error.stack ?? error)) }
await say('done')
