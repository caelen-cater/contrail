import { ClampToEdgeWrapping, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat, RGFormat, UnsignedByteType, WebGL3DRenderTarget } from 'three'
import { Pass } from './pass.js'

// Round cells in four sizes, 1/4, 1/8, 1/16 and 1/32 of the tile, one in each channel: 1 in the middle of a cell, less
// towards the creases between them. This is what makes a cauliflower.
export function makeBillows(renderer, size = 128) {
  const target = new WebGL3DRenderTarget(size, size, size, { depthBuffer: false, format: RGBAFormat, type: UnsignedByteType, generateMipmaps: false })
  const { texture } = target
  texture.minFilter = LinearMipmapLinearFilter; texture.magFilter = LinearFilter
  texture.wrapS = texture.wrapT = texture.wrapR = RepeatWrapping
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
  { layer: { value: 0 } })
  for (let i = 0; i < size; i++) { pass.uniforms.layer.value = (i + 0.5) / size; pass.draw(renderer, target, i) }
  renderer.setRenderTarget(null)
  const gl = renderer.getContext()
  renderer.state.bindTexture(gl.TEXTURE_3D, renderer.properties.get(texture).__webglTexture)
  gl.generateMipmap(gl.TEXTURE_3D)
  renderer.state.unbindTexture()
  pass.dispose()
  return target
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

// Bends the shell, so that no cloud looks like the cylinders it was built from, and tears some of its sides.
const BEND = 8000, STRENGTH = [330, 210, 120, 60], OFF = [[0, 0, 0], [0.31, 0.47, 0.11], [0.73, 0.19, 0.59]]
export function bendShell(renderer, shell, billows) {
  const { grid, floors, across, bottom, top, base } = shell.scene
  const target = new WebGL3DRenderTarget(grid, grid, floors, { depthBuffer: false, format: RGFormat, type: HalfFloatType, generateMipmaps: false })
  const { texture } = target
  texture.minFilter = texture.magFilter = LinearFilter
  texture.wrapS = texture.wrapT = RepeatWrapping; texture.wrapR = ClampToEdgeWrapping
  const pass = new Pass('Bend', `
    uniform sampler3D shell, billows; uniform float layer, base; uniform vec3 box; layout(location = 0) out vec4 bent;
    float push(vec3 at, vec3 off) { return dot(textureLod(billows, at / ${BEND}.0 + off, 0.0) - 0.74, vec4(${STRENGTH.map(x => x.toFixed(1)).join(', ')})); }
    void main() {
      vec3 at = vec3(uv.x * box.x, mix(box.y, box.z, layer), uv.y * box.x);
      vec3 way = vec3(push(at, vec3(0.0)), push(at, vec3(${OFF[1].join(', ')})), push(at, vec3(${OFF[2].join(', ')})));
      way.y *= 0.8 * smoothstep(0.0, 500.0, at.y - base);
      vec3 from = at + way; vec2 s = textureLod(shell, vec3(from.xz / box.x, (from.y - box.y) / (box.z - box.y)), 0.0).rg;
      float sides = textureLod(billows, at / ${BEND}.0 + vec3(0.55, 0.23, 0.87), 1.0).g;
      s.g = clamp(s.g + 0.75 * smoothstep(0.62, 0.35, sides) , 0.0, 1.0);
      s.r = min(s.r, (at.y - base) * 1.1 + 25.0);
      bent = vec4(s, 0.0, 1.0);
    }`, { shell: { value: shell.texture }, billows: { value: billows.texture }, layer: { value: 0 }, box: { value: [across, bottom, top] }, base: { value: base } })
  for (let i = 0; i < floors; i++) { pass.uniforms.layer.value = (i + 0.5) / floors; pass.draw(renderer, target, i) }
  renderer.setRenderTarget(null)
  pass.dispose()
  const straight = shell.depth, mod = v => v - Math.floor(v)
  const push = (x, y, z, off) => cellsAt(mod(x / BEND + off[0]), mod(y / BEND + off[1]), mod(z / BEND + off[2])).reduce((sum, c, k) => sum + (c - 0.74) * STRENGTH[k], 0)
  shell.depth = (x, y, z) => {
    const rise = Math.min(1, Math.max(0, (y - base) / 500))
    return Math.min((y - base) * 1.1 + 25, straight(x + push(x, y, z, OFF[0]), y + push(x, y, z, OFF[1]) * 0.8 * rise * rise * (3 - 2 * rise), z + push(x, y, z, OFF[2])))
  }
  shell.texture.dispose()
  shell.texture = texture
  return shell
}

// The light that is known beforehand, in a volume as large as the shell. r: how much cloud lies towards the sun,
// g: how much of the sky is seen, b: how much of the ground is seen, a: how much sunlight is left.
export function makeLamp(renderer, shell, grid, floors) {
  const target = new WebGL3DRenderTarget(grid, grid, floors, { depthBuffer: false, format: RGBAFormat, type: HalfFloatType, generateMipmaps: false })
  const { texture } = target
  texture.minFilter = texture.magFilter = LinearFilter
  texture.wrapS = texture.wrapT = RepeatWrapping; texture.wrapR = ClampToEdgeWrapping
  const { across, bottom, top } = shell.scene
  const pass = new Pass('Lamp', `
    uniform sampler3D shell; uniform float layer; uniform vec3 sunTowards; uniform vec4 box; uniform float thick; // box: across, bottom, top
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
    }`,
  { shell: { value: shell.texture }, layer: { value: 0 }, sunTowards: { value: null }, box: { value: [across, bottom, top, 0] }, thick: { value: 0.065 } })
  return {
    texture,
    bake(sun) {
      pass.uniforms.sunTowards.value = sun
      for (let i = 0; i < floors; i++) { pass.uniforms.layer.value = (i + 0.5) / floors; pass.draw(renderer, target, i) }
      renderer.setRenderTarget(null)
    },
  }
}
