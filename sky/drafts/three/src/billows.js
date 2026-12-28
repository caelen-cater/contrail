import { ClampToEdgeWrapping, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat, UnsignedByteType, WebGL3DRenderTarget } from 'three'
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

// The light that is known beforehand, in a volume as large as the shell. r: how much cloud lies towards the sun,
// g: how much of the sky is seen, b: how much of the ground is seen.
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
      lamp = vec4(sun, sky, ground, 1.0);
    }`,
  { shell: { value: shell.texture }, layer: { value: 0 }, sunTowards: { value: null }, box: { value: [across, bottom, top, 0] }, thick: { value: 0.045 } })
  return {
    texture,
    bake(sun) {
      pass.uniforms.sunTowards.value = sun
      for (let i = 0; i < floors; i++) { pass.uniforms.layer.value = (i + 0.5) / floors; pass.draw(renderer, target, i) }
      renderer.setRenderTarget(null)
    },
  }
}
