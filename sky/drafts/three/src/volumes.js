import { makeTarget, makeTexture, Pass } from './card.js'
import { FAR, LESS, makePlan, MELT } from './weather/kinds.js'

// Round cells in four sizes, 1/4, 1/8, 1/16 and 1/32 of the tile, one in each channel: 1 in the middle of a cell, less
// towards the creases between them. This is what makes a cauliflower.
export function makeBillows(gl, size = 128) {
  const target = makeTarget(gl, { width: size, height: size, depth: size, format: 'rgba8', mips: true, wrap: 'repeat' })
  const pass = new Pass('Billows', `
    uniform float layer; layout(location = 0) out vec4 cells;
    vec3 point(ivec3 c, int n, uint seed) {
      uvec3 q = uvec3((c % n + n) % n) + seed * 131u;
      q = q * 1664525u + 1013904223u; q.x += q.y * q.z; q.y += q.z * q.x; q.z += q.x * q.y; q ^= q >> 16u; q.x += q.y * q.z; q.y += q.z * q.x; q.z += q.x * q.y;
      return vec3(q >> 8u) / 16777216.0;
    }
    float cell(vec3 at, int n, uint seed) {
      vec3 p = at * float(n), i = floor(p), f = p - i; float near = 9.0, second = 9.0;
      for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
        vec3 o = vec3(x, y, z), d = o + point(ivec3(i) + ivec3(x, y, z), n, seed) - f; float l = dot(d, d);
        if (l < near) { second = near; near = l; } else if (l < second) second = l;
      }
      return clamp(1.0 - near * 0.95, 0.0, 1.0);
    }
    void main() { vec3 at = vec3(uv, layer); cells = vec4(cell(at, 4, 1u), cell(at, 8, 2u), cell(at, 16, 3u), cell(at, 32, 4u)); }`,
  { layer: 0 })
  pass.fill(gl, target); target.texture.mips(); pass.dispose(gl)
  return target.texture
}

// The same cells for one place, on the processor, so that a camera's path can know where a cloud is.
const bits = x => x >>> 0
function point(x, y, z, n, seed) {
  const m = v => ((v % n) + n) % n
  let a = bits(Math.imul(m(x) + seed * 131, 1664525) + 1013904223), b = bits(Math.imul(m(y) + seed * 131, 1664525) + 1013904223), c = bits(Math.imul(m(z) + seed * 131, 1664525) + 1013904223)
  a = bits(a + Math.imul(b, c)); b = bits(b + Math.imul(c, a)); c = bits(c + Math.imul(a, b))
  a = bits(a ^ (a >>> 16)); b = bits(b ^ (b >>> 16)); c = bits(c ^ (c >>> 16))
  a = bits(a + Math.imul(b, c)); b = bits(b + Math.imul(c, a)); c = bits(c + Math.imul(a, b))
  return [(a >>> 8) / 16777216, (b >>> 8) / 16777216, (c >>> 8) / 16777216]
}
function cellsAt(x, y, z) {
  return [4, 8, 16, 32].map((n, k) => {
    const p = [x * n, y * n, z * n], i = p.map(Math.floor), f = p.map((v, j) => v - i[j]); let near = 9
    for (let c = -1; c <= 1; c++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const q = point(i[0] + a, i[1] + b, i[2] + c, n, k + 1), d = (a + q[0] - f[0]) ** 2 + (b + q[1] - f[1]) ** 2 + (c + q[2] - f[2]) ** 2; if (d < near) near = d }
    return Math.min(1, Math.max(0, 1 - near * 0.95))
  })
}

// The shell before it is bent: every body draws a rectangle on every floor, and the card adds them up.
// r: the sum over the bodies, g: the same, but of how torn each is.
const makeShell = list => new Pass('Shell', `
    uniform vec4 box; uniform float height, size; flat in vec4 one, two; in vec2 at; layout(location = 0) out vec4 sum;
    void main() {
      float y = height - box.w, high = one.w, depth;
      if (two.z < -1e4) {
        float above = max(0.0, y - max(0.0, high - max(0.0, one.z))), low = y - 0.25 * high;
        float girth = one.z * (1.0 + 0.15 * exp(-low * low / (0.06 * high * high + 1.0)));
        depth = girth - sqrt(dot(at, at) + above * above * 1.05);
      } else {
        vec2 out2 = vec2(length(at) - one.z, abs(y - 0.5 * (two.z + high)) - 0.5 * (high - two.z)) + two.w;
        depth = two.w - length(max(out2, 0.0)) - min(max(out2.x, out2.y), 0.0);
      }
      if (depth < -${FAR}.0 * size) discard;
      float share = exp(min(depth, 300.0 * size) / (${MELT}.0 * size));
      sum = vec4(share, share * two.y, 0.0, 0.0);
    }`, { list, box: null, height: 0, size: 1 }, {}, {
  many: 1,
  vertex: `
    uniform sampler2D list; uniform vec4 box; uniform float height, size; flat out vec4 one, two; out vec2 at;
    void main() {
      ivec2 i = ivec2(gl_InstanceID & 255, (gl_InstanceID >> 8) * 2);
      one = texelFetch(list, i, 0); two = texelFetch(list, i + ivec2(0, 1), 0);
      float y = height - box.w, far = ${FAR}.0 * size, reach = y > one.w + far || y < two.z - far ? 0.0 : max(0.0, one.z * 1.15 + far);
      at = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * reach;
      gl_Position = vec4((one.xy + vec2(two.x * max(0.0, y), 0.0) + at) / box.x * 2.0 - 1.0, 0.0, 1.0);
    }`,
})

// A closed ceiling: how deep a place lies between its two uneven faces.
const makeSheet = billows => new Pass('Sheet', `
    uniform sampler3D billows; uniform vec4 box, face; uniform vec3 cells; uniform float height, size, seed; layout(location = 0) out vec4 sum;
    vec4 look(float often, float at) { return textureLod(billows, vec3(uv * often + seed * 0.37, at).xzy, 0.0) - 0.62; }
    void main() {
      float y = height - box.w;
      vec4 a = look(cells.x, 0.13), b = look(cells.y, 0.57), c = look(cells.z, 0.31);
      float below = face.x - face.z * (1.5 * a.r + 1.1 * b.r + 0.9 * b.g + 0.6 * c.g), above = face.y + face.w * (1.4 * a.g + b.r + 0.6 * c.r);
      float depth = min(y - below, above - y);
      sum = vec4(exp(clamp(depth, -${FAR}.0 * size, 300.0 * size) / (${MELT}.0 * size)) * vec2(1.0, clamp(0.35 - depth / 260.0, 0.0, 0.8)), 0.0, 0.0);
    }`, { billows, box: null, face: null, cells: null, height: 0, size: 1, seed: 0 })

// Bends the shell, so that no cloud looks like the bodies it was built from, and tears some of its sides.
const BEND = 8000, STRENGTH = [330, 210, 120, 60], OFF = [[0, 0, 0], [0.31, 0.47, 0.11], [0.73, 0.19, 0.59]]
const makeBend = billows => new Pass('Bend', `
    uniform sampler3D shell, billows; uniform vec4 box; uniform float height, size, level, share; layout(location = 0) out vec4 bent; // share: how much of the volume the layer fills
    float push(vec3 at, vec3 off) { return size * dot(textureLod(billows, at / (${BEND}.0 * size) + off, 0.0) - 0.74, vec4(${STRENGTH.map(x => x.toFixed(1)).join(', ')})); }
    void main() {
      vec3 at = vec3(uv.x * box.x, height, uv.y * box.x);
      vec3 way = vec3(push(at, vec3(0.0)), push(at, vec3(${OFF[1].join(', ')})), push(at, vec3(${OFF[2].join(', ')})));
      way.y *= level > 0.5 ? 0.8 * smoothstep(0.0, 500.0 * size, at.y - box.w) : 0.35;
      vec3 from = at + way; vec2 s = textureLod(shell, vec3(from.xz / box.x, min((from.y - box.y) / (box.z - box.y) * share, share)), 0.0).rg;
      s = vec2(size * max(-${FAR}.0, ${MELT}.0 * log(max(s.r, 1e-6)) - ${LESS}.0), s.r > 1e-6 ? s.g / s.r : 0.5);
      float sides = textureLod(billows, at / (${BEND}.0 * size) + vec3(0.55, 0.23, 0.87), 1.0).g;
      s.g = clamp(s.g + 0.75 * smoothstep(0.62, 0.35, sides) , 0.0, 1.0);
      if (level > 0.5) s.r = min(s.r, (at.y - box.w) * 1.1 + 25.0 * size);
      bent = vec4(s, 0.0, 1.0);
    }`, { shell: null, billows, box: null, height: 0, size: 1, level: 1, share: 1 })

// How deep a place lies inside a cloud, as the volume says it, for a camera's path.
export function depthIn(plan, x, y, z) {
  const { scene: { base }, form: { size, flat } } = plan, mod = v => v - Math.floor(v), rise = Math.min(1, Math.max(0, (y - base) / (500 * size))), bend = BEND * size
  const push = off => size * cellsAt(mod(x / bend + off[0]), mod(y / bend + off[1]), mod(z / bend + off[2])).reduce((sum, c, k) => sum + (c - 0.74) * STRENGTH[k], 0)
  const depth = plan.straight(x + push(OFF[0]), y + push(OFF[1]) * (flat ? 0.8 * rise * rise * (3 - 2 * rise) : 0.35), z + push(OFF[2]))
  return flat ? Math.min((y - base) * 1.1 + 25 * size, depth) : depth
}

// The light that is known beforehand, in a volume as large as the shell. r: how much cloud lies towards the sun,
// g: how much of the sky is seen, b: how much of the ground is seen, a: how much sunlight is left.
const makeLamp = () => new Pass('Lamp', `
    uniform sampler3D shell; uniform float height; uniform vec4 box; uniform vec3 part, sunTowards, soft; // part: where the layer's floors are in the shell; soft: from which depth to which, and how thick it is
    vec3 inPart(vec3 at) { return vec3(at.xz / box.x, part.x + clamp((at.y - box.y) / (box.z - box.y), part.z, 1.0 - part.z) * part.y); }
    layout(location = 0) out vec4 lamp;
    float dense(vec3 at) { return soft.z * smoothstep(soft.x, soft.y, textureLod(shell, inPart(at), 0.0).r); }
    float along(vec3 at, vec3 way, float far, int steps) {
      float sum = 0.0, last = 0.0;
      for (int i = 0; i < steps; i++) {
        float next = far * pow(float(i + 1) / float(steps), 1.6), middle = 0.5 * (last + next);
        vec3 p = at + way * middle;
        if (p.y > box.z || p.y < box.y) break;
        sum += dense(p) * (next - last); last = next;
      }
      return sum;
    }
    void main() {
      vec3 at = vec3(uv.x * box.x, height, uv.y * box.x);
      float far = min(max(14000.0, (box.z - box.y) * 2.5), (box.z - at.y) / max(0.02, sunTowards.y) + 60.0);
      float sun = along(at, sunTowards, far, 28);
      float sky = 0.0, high = box.z - at.y + 60.0, wide = max(2600.0, (box.z - box.y) * 0.6);
      sky += 0.28 * exp(-0.22 * along(at, vec3(0, 1, 0), high, 7));
      for (int i = 0; i < 6; i++) { float a = float(i) * 1.0472 + 0.3; sky += 0.12 * exp(-0.22 * along(at, normalize(vec3(cos(a), 0.75, sin(a))), min(wide, high * 1.67), 6)); }
      float ground = 0.0, depth = at.y - box.y + 60.0;
      ground += 0.4 * exp(-0.22 * along(at, vec3(0, -1, 0), depth, 5));
      for (int i = 0; i < 3; i++) { float a = float(i) * 2.0944; ground += 0.2 * exp(-0.22 * along(at, normalize(vec3(cos(a), -0.8, sin(a))), min(2000.0, depth * 1.6), 5)); }
      lamp = vec4(sun, sky, ground, exp(-0.45 * sun));
    }`, { shell: null, height: 0, sunTowards: null, soft: null, box: null, part: null })

// Floors of one volume, shared out among the layers. When they do not suffice, the volume becomes higher.
function makeStack(gl, shape) {
  const pieces = new Set(); let target = null
  return {
    get target() { return target ??= makeTarget(gl, { ...shape, depth: 1 }) },   // a sky without clouds needs something to look up too
    place(floors) {
      let first = 0
      for (const p of [...pieces].sort((a, b) => a.first - b.first)) { if (p.first - first >= floors) break; first = p.first + p.floors }
      if (!target || first + floors > target.depth) {
        const old = target; target = makeTarget(gl, { ...shape, depth: first + floors })
        if (old) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, old.buffer); gl.bindTexture(gl.TEXTURE_3D, target.texture.texture)
          for (const p of pieces) for (let i = p.first; i < p.first + p.floors; i++) { gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, old.texture.texture, 0, i); gl.copyTexSubImage3D(gl.TEXTURE_3D, 0, 0, 0, i, 0, 0, old.width, old.height) }
          gl.bindTexture(gl.TEXTURE_3D, null); gl.bindFramebuffer(gl.FRAMEBUFFER, null); old.dispose()
        }
      }
      const piece = { first, floors }; pieces.add(piece)
      return piece
    },
    free(piece) { pieces.delete(piece) },
    // The first floor and how many, as shares of the volume.
    part: p => [p.first / target.depth, p.floors / target.depth],
    dispose() { target?.dispose() },
  }
}

/**
 * The volumes of all layers, and how they are made anew beside the pictures while the sun moves and the clouds live: a
 * layer gets a second set of floors, and the shaders are told when all of it is ready.
 */
export function makeVolumes(gl, { grid = 320 } = {}) {
  const billows = makeBillows(gl), list = { value: null }, shellPass = makeShell(list), sheetPass = makeSheet(billows), bendPass = makeBend(billows), lampPass = makeLamp()
  const shape = { width: grid, height: grid, wrap: 'sides' }, shells = makeStack(gl, { ...shape, format: 'rg16f' }), lamps = makeStack(gl, { ...shape, width: grid / 2, height: grid / 2 }), layers = new Map()
  let straight = null, work = null

  // The bodies as the shader reads them: once more on the other side where they reach over the seam.
  function makeList({ scene: { across }, form, bodies }) {
    const all = [], far = FAR * form.size
    for (const b of bodies) {
      const reach = b.round * 1.15 + far
      for (const ox of [-across, 0, across]) for (const oz of [-across, 0, across]) {
        const x = b.x + ox, z = b.z + oz
        if (x + reach + b.lean * b.high > 0 && x - reach < across && z + reach > 0 && z - reach < across) all.push([b, x, z])
      }
    }
    const rows = Math.max(1, Math.ceil(all.length / 256)) * 2, data = new Float32Array(256 * rows * 4), texture = makeTexture(gl, { width: 256, height: rows, format: 'rgba32f', data, smooth: false })
    return {
      texture, many: all.length, dispose: () => texture.dispose(),
      write() { all.forEach(([b, x, z], i) => { const k = ((i >> 8) * 512 + (i & 255)) * 4; data[k] = x; data[k + 1] = z; data[k + 2] = b.r; data[k + 3] = b.h; data[k + 1024] = b.lean; data[k + 1025] = b.torn; data[k + 1026] = b.low ?? -1e5; data[k + 1027] = b.edge ?? 0 }); texture.write(data) },
    }
  }

  // One piece of work is one floor of one volume. `into` becomes the layer's new { shell, lamp }.
  function* make(it, time, sun, clouds, into) {
    const { plan: { scene, form, sheet, seed }, plan, list: own } = it, { floors, across, bottom, top, base } = scene, box = [across, bottom, top, base], { size } = form, heightOf = i => bottom + (i + 0.5) / floors * (top - bottom)
    if (clouds) {
      if (!straight || straight.depth < floors) { straight?.dispose(); straight = makeTarget(gl, { ...shape, depth: floors, format: 'rg16f' }) }
      into.shell = shells.place(floors)
      plan.at(time); own.write()
      for (let i = 0; i < floors; i++) {
        straight.clear(i); Pass.adding = true
        if (sheet) { Object.assign(sheetPass.given, { box, size, face: [sheet.low, sheet.high, sheet.uneven, sheet.swell], cells: sheet.cells, seed: seed % 97, height: heightOf(i) }); sheetPass.draw(gl, straight, i) }
        if (own.many) { list.value = own.texture; shellPass.many = own.many; Object.assign(shellPass.given, { box, size, height: heightOf(i) }); shellPass.draw(gl, straight, i) }
        Pass.adding = false; yield
      }
      for (let i = 0; i < floors; i++) { Object.assign(bendPass.given, { shell: straight.texture, box, size, level: form.flat, share: floors / straight.depth, height: heightOf(i) }); bendPass.draw(gl, shells.target, into.shell.first + i); yield }
    }
    into.lamp = lamps.place(floors)
    const soft = [-35 * size * form.soft, 70 * size * form.soft, form.thick * 0.4333]
    for (let i = 0; i < floors; i++) {
      Object.assign(lampPass.given, { shell: shells.target.texture, sunTowards: sun, soft, box, part: [...shells.part((into.shell ?? it.now.shell)), 0.5 / floors], height: heightOf(i) })
      lampPass.draw(gl, lamps.target, into.lamp.first + i); yield
    }
  }
  const drop = ({ shell, lamp }) => { if (shell) shells.free(shell); if (lamp) lamps.free(lamp) }
  function finish({ it, time, sun, into }) {
    const was = it.now
    it.now = { shell: into.shell ?? was.shell, lamp: into.lamp }
    if (was) drop({ shell: into.shell && was.shell, lamp: was.lamp })
    if (into.shell) it.made = time
    it.sun = sun
  }

  return {
    billows, get shell() { return shells.target.texture }, get lamp() { return lamps.target.texture },
    // The layer with this key. It is made at once if it is not there and `now` says so, else beside the next pictures.
    get(layer, time, sun, now) {
      let it = layers.get(layer.key)
      if (!it) { const plan = makePlan(layer); it = { plan, list: makeList(plan), now: null, made: 0, sun: null }; layers.set(layer.key, it) }
      if (!it.now && now) this.whole(it, time, sun)
      it.asked = true
      return it
    },
    whole(it, time, sun) {
      if (work?.it === it) { drop(work.into); work = null }
      const into = {}; for (const _ of make(it, time, sun, true, into)); finish({ it, time, sun, into })
    },
    // A few pieces of work in every frame, for the layer that needs it most.
    some(time, sun, count) {
      for (let i = 0; i < count; i++) {
        if (!work) {
          const all = [...layers.values()].filter(it => it.asked), age = it => Math.abs(time - it.made), it = all.find(it => !it.now) ?? all.find(it => it.sun !== sun) ?? all.filter(it => it.plan.living && age(it) > 1).sort((a, b) => age(b) - age(a))[0]
          if (!it) return
          const into = {}; work = { it, time, sun, into, job: make(it, time, sun, it.plan.living || !it.now, into) }
        }
        if (work.job.next().done) { finish(work); work = null }
      }
    },
    // Where the layer's floors are in the shell and in the lamp.
    parts: it => [...shells.part(it.now.shell), ...lamps.part(it.now.lamp)],
    // What nobody has asked for since the last time gives its floors back.
    tidy() { for (const [key, it] of layers) { if (!it.asked && work?.it !== it) { if (it.now) drop(it.now); it.list.dispose(); layers.delete(key) } it.asked = false } },
    dispose() { billows.dispose(); for (const it of layers.values()) it.list.dispose(); straight?.dispose(); shells.dispose(); lamps.dispose(); for (const p of [shellPass, sheetPass, bendPass, lampPass]) p.dispose(gl) },
  }
}
