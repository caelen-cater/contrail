// How another part draws into the scene: an aircraft's trail as a row of soft puffs that grow old. Only an example.
import { SCENE } from './picture.js'

const PUFFS = 900, SPEED = 235, HIGH = 10400

const CORNER = SCENE + `
uniform mat3 uLook; uniform vec3 uHead, uAlong; uniform vec2 uCarried;
out vec2 vTo; flat out vec4 vInk;
void main() {
  float age = 0.6 + pow(float(gl_InstanceID) / ${PUFFS}.0, 1.6) * 420.0, r = 5.0 + 4.2 * pow(age, 0.55);
  vec3 middle = uHead - uAlong * ${SPEED}.0 * age + vec3(uCarried.x, 0.0, uCarried.y) * age;
  middle.y -= 60.0 * (1.0 - exp(-age / 40.0));
  middle += (toss(ivec3(gl_InstanceID, 3, 9)) - 0.5) * r * 1.2;
  vTo = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  gl_Position = uNow * vec4(middle + (normalize(uLook[0]) * vTo.x + normalize(uLook[1]) * vTo.y) * r * 2.2, 1.0);
  float turn = dot(normalize(middle - uEye), uKey), thick = 0.55 * exp(-age / 260.0) * smoothstep(0.6, 1.4, age);
  vec3 light = sunAt(middle) * 0.0795775 * (0.9 + 0.6 * pow(max(turn, 0.0), 8.0) * 6.0) + (skyAt(middle, vec3(0, 1, 0)) + skyAt(middle, vec3(0, -1, 0))) * 0.16;
  vec4 air = airTo(middle);
  vInk = vec4(light * leftOf(middle) + air.rgb, thick) * vec4(vec3(1.0), cloudsLeave(middle));
}`
const PUFF = `
in vec2 vTo; flat in vec4 vInk; out vec4 ink;
void main() { float a = vInk.a * exp(-dot(vTo, vTo) * 3.2) * (1.0 - smoothstep(0.7, 1.0, length(vTo))) * 0.5; ink = vec4(vInk.rgb * a, a); }`

/** A part for `sky(canvas, { parts: [trail({ from, along })] })`. */
export const trail = ({ from, along, since = 0 }) => {
  let puffs
  return (values, { gl, program }) => {
    puffs ??= program('puffs', PUFF, CORNER)
    const way = SPEED * (values.uTime - since)
    puffs.use(values, { uHead: [from[0] + along[0] * way, HIGH, from[1] + along[1] * way], uAlong: [along[0], 0, along[1]], uCarried: [10, 0] })
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, PUFFS)
    gl.disable(gl.BLEND)
  }
}
