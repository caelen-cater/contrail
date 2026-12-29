import { flat, into, program, texture, whole, WHOLE } from '../gl.js'
import { FAR, LESS, MELT } from '../weather/scenes.js'

// Round cells in four sizes, 1/4, 1/8, 1/16 and 1/32 of the tile, one in each channel: 1 in the middle of a cell, less
// towards the creases between them. This is what makes a cauliflower.
export function makeBillows(gl, size = 128) {
  const volume = texture(gl, { width: size, deep: size, volume: true, format: 'rgba8', levels: true, repeat: true })
  const pass = program(gl, WHOLE, `
    in vec2 uv; uniform float layer; layout(location = 0) out vec4 cells;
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
    void main() { vec3 at = vec3(uv, layer); cells = vec4(cell(at, 4, 1u), cell(at, 8, 2u), cell(at, 16, 3u), cell(at, 32, 4u)); }`, 'billows')
  return { volume, *make() { for (let i = 0; i < size; i++) { flat(gl); into(gl, volume, i); pass.use().set({ layer: (i + 0.5) / size }); whole(gl); if (i % 8 === 7) yield } volume.mips(); pass.forget() } }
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

// The shell before it is bent: every tower draws a rectangle on every floor, and the card adds them up.
// r: the sum over the towers, g: the same, but of how torn each is.
function makeShell(gl, { scene, towers }) {
  const { across, bottom, top, base } = scene, list = []
  for (const t of towers) {
    const reach = t.round * 1.15 + FAR
    for (const ox of [-across, 0, across]) for (const oz of [-across, 0, across]) {
      const x = t.x + ox, z = t.z + oz
      if (x + reach + t.lean * t.high > 0 && x - reach < across && z + reach > 0 && z - reach < across) list.push([t, x, z])
    }
  }
  const rows = Math.ceil(list.length / 256) * 2, data = new Float32Array(256 * rows * 4), places = texture(gl, { width: 256, height: rows, format: 'rgba32f', data, near: true })
  const fragment = `
    uniform vec4 box; uniform float layer; flat in vec4 one; flat in vec2 two; in vec2 at; layout(location = 0) out vec4 sum;
    void main() {
      float y = mix(box.y, box.z, layer) - box.w, high = one.w, above = max(0.0, y - max(0.0, high - max(0.0, one.z))), low = y - 0.25 * high;
      float girth = one.z * (1.0 + 0.15 * exp(-low * low / (0.06 * high * high + 1.0)));
      float depth = girth - sqrt(dot(at, at) + above * above * 1.05);
      if (depth < -${FAR}.0) discard;
      float share = exp(min(depth, 300.0) / ${MELT}.0);
      sum = vec4(share, share * two.y, 0.0, 0.0);
    }`, vertex = `
    uniform sampler2D list; uniform vec4 box; uniform float layer; flat out vec4 one; flat out vec2 two; out vec2 at;
    void main() {
      ivec2 i = ivec2(gl_InstanceID & 255, (gl_InstanceID >> 8) * 2);
      one = texelFetch(list, i, 0); two = texelFetch(list, i + ivec2(0, 1), 0).xy;
      float y = mix(box.y, box.z, layer) - box.w, reach = y > one.w + ${FAR}.0 ? 0.0 : max(0.0, one.z * 1.15 + ${FAR}.0);
      at = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * reach;
      gl_Position = vec4((one.xy + vec2(two.x * max(0.0, y), 0.0) + at) / box.x * 2.0 - 1.0, 0.0, 1.0);
    }`, pass = program(gl, vertex, fragment, 'shell')
  return {
    write() { list.forEach(([t, x, z], i) => { const k = ((i >> 8) * 512 + (i & 255)) * 4; data[k] = x; data[k + 1] = z; data[k + 2] = t.r; data[k + 3] = t.h; data[k + 1024] = t.lean; data[k + 1025] = t.weak }); places.write(data) },
    draw(volume, floor) {
      into(gl, volume, floor); flat(gl); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); flat(gl, 'added')
      pass.use().set({ list: places, box: [across, bottom, top, base], layer: (floor + 0.5) / volume.deep }); gl.bindVertexArray(null); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, list.length); flat(gl)
    },
    drop() { pass.forget(); places.drop() },
  }
}

// Bends the shell, so that no cloud looks like the cylinders it was built from, and tears some of its sides.
const BEND = 8000, STRENGTH = [330, 210, 120, 60], OFF = [[0, 0, 0], [0.31, 0.47, 0.11], [0.73, 0.19, 0.59]]
const makeBend = (gl, { across, bottom, top, base }) => program(gl, WHOLE, `
    in vec2 uv; uniform sampler3D shell, billows; uniform float layer, base; uniform vec3 box; layout(location = 0) out vec4 bent;
    float push(vec3 at, vec3 off) { return dot(textureLod(billows, at / ${BEND}.0 + off, 0.0) - 0.74, vec4(${STRENGTH.map(x => x.toFixed(1)).join(', ')})); }
    void main() {
      vec3 at = vec3(uv.x * box.x, mix(box.y, box.z, layer), uv.y * box.x);
      vec3 way = vec3(push(at, vec3(0.0)), push(at, vec3(${OFF[1].join(', ')})), push(at, vec3(${OFF[2].join(', ')})));
      way.y *= 0.8 * smoothstep(0.0, 500.0, at.y - base);
      vec3 from = at + way; vec2 s = textureLod(shell, vec3(from.xz / box.x, (from.y - box.y) / (box.z - box.y)), 0.0).rg;
      s = vec2(max(-${FAR}.0, ${MELT}.0 * log(max(s.r, 1e-6)) - ${LESS}.0), s.r > 1e-6 ? s.g / s.r : 0.5);
      float sides = textureLod(billows, at / ${BEND}.0 + vec3(0.55, 0.23, 0.87), 1.0).g;
      s.g = clamp(s.g + 0.75 * smoothstep(0.62, 0.35, sides) , 0.0, 1.0);
      s.r = min(s.r, (at.y - base) * 1.1 + 25.0);
      bent = vec4(s, 0.0, 1.0);
    }`, 'bend')

// How deep a place lies inside a cloud, as the volume says it, for a camera's path.
export function depthIn(plan, x, y, z) {
  const { base } = plan.scene, mod = v => v - Math.floor(v), rise = Math.min(1, Math.max(0, (y - base) / 500))
  const push = off => cellsAt(mod(x / BEND + off[0]), mod(y / BEND + off[1]), mod(z / BEND + off[2])).reduce((sum, c, k) => sum + (c - 0.74) * STRENGTH[k], 0)
  return Math.min((y - base) * 1.1 + 25, plan.straight(x + push(OFF[0]), y + push(OFF[1]) * 0.8 * rise * rise * (3 - 2 * rise), z + push(OFF[2])))
}

// The light that is known beforehand, in a volume as large as the shell. r: how much cloud lies towards the sun,
// g: how much of the sky is seen, b: how much of the ground is seen, a: how much sunlight is left.
const makeLamp = gl => program(gl, WHOLE, `
    in vec2 uv; uniform sampler3D shell; uniform float layer; uniform vec3 sunTowards; uniform vec4 box; uniform float thick; // box: across, bottom, top
    layout(location = 0) out vec4 lamp;
    float dense(vec3 at) { float e = textureLod(shell, vec3(at.xz / box.x, (at.y - box.y) / (box.z - box.y)), 0.0).r; return thick * smoothstep(-35.0, 70.0, e); }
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
      vec3 at = vec3(uv.x * box.x, mix(box.y, box.z, layer), uv.y * box.x);
      float far = min(14000.0, (box.z - at.y) / max(0.02, sunTowards.y) + 60.0);
      float sun = along(at, sunTowards, far, 28);
      float sky = 0.0, height = box.z - at.y + 60.0;
      sky += 0.28 * exp(-0.22 * along(at, vec3(0, 1, 0), height, 7));
      for (int i = 0; i < 6; i++) { float a = float(i) * 1.0472 + 0.3; sky += 0.12 * exp(-0.22 * along(at, normalize(vec3(cos(a), 0.75, sin(a))), min(2600.0, height * 1.67), 6)); }
      float ground = 0.0, depth = at.y - box.y + 60.0;
      ground += 0.4 * exp(-0.22 * along(at, vec3(0, -1, 0), depth, 5));
      for (int i = 0; i < 3; i++) { float a = float(i) * 2.0944; ground += 0.2 * exp(-0.22 * along(at, normalize(vec3(cos(a), -0.8, sin(a))), min(2000.0, depth * 1.6), 5)); }
      lamp = vec4(sun, sky, ground, exp(-0.45 * sun));
    }`, 'lamp')

// Shell and lamp, and how they are made anew beside the pictures while the light moves and the clouds live.
export function makeVolumes(gl, plan, billows) {
  const { scene } = plan, { grid, floors, across, bottom, top, base } = scene, shape = { deep: floors, volume: true, wrap: 'sides' }
  const wide = () => texture(gl, { ...shape, width: grid, format: 'rg16f' }), small = () => texture(gl, { ...shape, width: grid / 2, format: 'rgba16f' })
  const towers = makeShell(gl, plan), lamp = makeLamp(gl), bend = makeBend(gl, scene)
  let straight = wide(), now = { shell: wide(), lamp: small() }, next = {}, work = null, made = null, lit = null
  // One piece of work is one floor of one volume.
  function* make(time, light, clouds, to) {
    if (clouds) {
      plan.at(time); towers.write()
      for (let i = 0; i < floors; i++) { towers.draw(straight, i); yield }
      for (let i = 0; i < floors; i++) { flat(gl); into(gl, to.shell, i); bend.use().set({ shell: straight, billows: billows.volume, layer: (i + 0.5) / floors, box: [across, bottom, top], base }); whole(gl); yield }
    }
    const shell = (clouds ? to : now).shell
    for (let i = 0; i < floors; i++) { flat(gl); into(gl, to.lamp, i); lamp.use().set({ shell, sunTowards: light, layer: (i + 0.5) / floors, box: [across, bottom, top, 0], thick: 0.065 }); whole(gl); yield }
  }
  const away = light => lit ? Math.hypot(light[0] - lit[0], light[1] - lit[1], light[2] - lit[2]) : 9
  return {
    billows: billows.volume, get shell() { return now.shell }, get lamp() { return now.lamp },
    /** All of it, piece by piece, at the start. */
    *start(time, light) { yield* make(time, light, true, now); work = null; made = time; lit = light; if (!plan.living) { straight.drop(); towers.drop(); straight = null } },
    /**
     * Follows the light and the clouds, `pieces` at a time, or all at once when what is there would be wrong (`now`). The
     * light is taken in steps too small to see, so that the same moment gets the same shade whatever came before.
     */
    follow(time, light, pieces, whole_ = false) {
      const step = 512, want = light.map(v => Math.round(v * step) / step), clouds = plan.living && Math.abs(time - made) > (whole_ ? 0 : 1)
      if (whole_ && (clouds || away(want) > 1e-4) || away(want) > 0.12) {
        for (const _ of make(time, want, plan.living && time !== made, now)); work = null; made = plan.living ? time : made; lit = want
        return true
      }
      if (!work && !clouds && away(want) < 1e-4) return true
      if (!work) { next.lamp ??= small(); if (clouds) next.shell ??= wide(); work = Object.assign(make(time, want, clouds, next), { time, light: want, clouds }) }
      for (let i = 0; i < pieces; i++) if (work.next().done) {
        const was = { ...now }; now = { shell: work.clouds ? next.shell : now.shell, lamp: next.lamp }; next = { shell: work.clouds ? was.shell : next.shell, lamp: was.lamp }
        if (work.clouds) made = work.time; lit = work.light; work = null
        return false
      }
      return false
    },
    get made() { return made },
  }
}
