import { BufferGeometry, Float32BufferAttribute, GLSL3, Mesh, NoBlending, OrthographicCamera, RawShaderMaterial } from 'three'

const triangle = new BufferGeometry()
triangle.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
const lens = new OrthographicCamera(-1, 1, 1, -1, 0, 1)

// A shader that covers the whole of a target.
export class Pass {
  constructor(name, fragmentShader, uniforms = {}, defines = {}) {
    this.uniforms = uniforms
    this.material = new RawShaderMaterial({
      name, glslVersion: GLSL3, uniforms, defines, blending: NoBlending, depthTest: false, depthWrite: false,
      vertexShader: 'in vec3 position; out vec2 uv; void main() { uv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `precision highp float; precision highp int; precision highp sampler2D; precision highp sampler3D; precision highp sampler2DArray;\nin vec2 uv;\n${fragmentShader}`,
    })
    this.mesh = new Mesh(triangle, this.material)
    this.mesh.frustumCulled = false
  }
  draw(renderer, target = null, layer = 0) {
    renderer.setRenderTarget(target, layer)
    renderer.render(this.mesh, lens)
  }
  dispose() { this.material.dispose() }
}
