// The grain that vapour is made of: four kinds of noise in one cube that repeats without a seam.
//   red    rounded heaps, the cauliflower of a cloud's edge, in three sizes
//   green  the same, twice as fine
//   blue   soft swells
//   alpha  thin folds, for wisps and fibres
// Further cubes hold the same grain drawn out along one line through the cube, `ALONG`: what an eye or a film sees of
// grain that rushes past in that direction. The line does not follow the cube's sides, so something long and thin that
// runs along it, such as a trail, goes 19 times through the cube at other places before anything comes again.
import { HEAD, WHOLE, program } from './gl.js'

const [a, b, c] = [13, 11, 9], length = Math.hypot(a, b, c)
export const LAP = length                               // in cubes, how far one goes along ALONG until everything repeats
export const ALONG = [a / length, b / length, c / length]
const side = Math.hypot(b, a)
const ACROSS = [-b / side, a / side, 0]
const UPWARDS = [ALONG[1] * ACROSS[2] - ALONG[2] * ACROSS[1], ALONG[2] * ACROSS[0] - ALONG[0] * ACROSS[2], ALONG[0] * ACROSS[1] - ALONG[1] * ACROSS[0]]
/** Turns (along, across, up) into places in the cube: the three columns of a matrix. */
export const INTO = [...ALONG, ...ACROSS, ...UPWARDS]
/** How far, in cubes, the grain of each cube is drawn out. */
export const DRAWN = [0, 0.16, 0.55, 1.8]

const MAKE = `${HEAD}
in vec2 at; out vec4 grain;
uniform float layer; uniform float cells;
uvec3 pcg(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 lots(ivec3 cell, int round, uint seed) {
  cell = ((cell % round) + round) % round;
  return vec3(pcg(uvec3(cell) + uvec3(seed, seed * 7u, seed * 13u))) / 4294967295.;
}
float heap(vec3 p, int round, uint seed) {
  p *= float(round);
  ivec3 cell = ivec3(floor(p)); vec3 in_ = fract(p);
  float near = 9.;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec3 to = ivec3(x, y, z);
    vec3 away = vec3(to) + lots(cell + to, round, seed) - in_;
    near = min(near, dot(away, away));
  }
  return 1. - min(sqrt(near), 1.);
}
float swell(vec3 p, int round, uint seed) {
  p *= float(round);
  ivec3 cell = ivec3(floor(p)); vec3 f = fract(p), u = f * f * f * (f * (f * 6. - 15.) + 10.);
  float sum = 0.;
  for (int i = 0; i < 8; i++) {
    ivec3 to = ivec3(i & 1, (i >> 1) & 1, i >> 2);
    vec3 way = lots(cell + to, round, seed) * 2. - 1., w = mix(1. - u, u, vec3(to));
    sum += dot(way, f - vec3(to)) * w.x * w.y * w.z;
  }
  return sum;
}
void main() {
  vec3 p = vec3(at, layer);
  vec3 bent = p + .035 * vec3(swell(p, 4, 91u), swell(p, 4, 92u), swell(p, 4, 93u)) + .012 * vec3(swell(p, 9, 94u), swell(p, 9, 95u), swell(p, 9, 96u));
  float h1 = heap(bent, 4, 1u), h2 = heap(bent, 9, 2u), h3 = heap(bent, 18, 3u), h4 = heap(bent, 34, 4u);
  float s1 = swell(p, 3, 11u), s2 = swell(p, 6, 12u), s3 = swell(p, 12, 13u), s4 = swell(p, 24, 14u);
  float red = h1 * .56 + h2 * .28 + h3 * .16, green = h2 * .54 + h3 * .29 + h4 * .17;
  float blue = s1 + s2 * .5 + s3 * .25;
  float fold = (1. - abs(s2) * 2.4) * .5 + (1. - abs(s3) * 2.4) * .3 + (1. - abs(s4) * 2.4) * .2;
  // each is moved and stretched so that its middle is at one half and nine tenths of it lie between .15 and .85
  grain = vec4((red - .47) * 1.75 + .5, (green - .47) * 1.75 + .5, blue * .78 + .5, (fold - .66) * 1.5 + .5);
}`

const DRAW_OUT = `${HEAD}
in vec2 at; out vec4 grain;
uniform sampler3D from; uniform float layer, reach, level; uniform vec3 along;
void main() {
  vec4 sum = vec4(0.);
  const int N = 40;
  for (int i = 0; i < N; i++) sum += textureLod(from, vec3(at, layer) + along * reach * ((float(i) + .5) / float(N) - .5), level);
  grain = sum / float(N);
  // some of the contrast that was lost comes back: eyes follow what rushes past and see more than a film does
  grain = (grain - .5) * (1. + vec4(.9, 1.7, .55, .9) * min(1., reach * 2.)) + .5;
}`

export function makeGrain(gl, size = 128) {
  const make = program(gl, WHOLE, MAKE), draw = program(gl, WHOLE, DRAW_OUT), frame = gl.createFramebuffer(), cubes = []
  gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.SCISSOR_TEST)
  for (const [i, reach] of DRAWN.entries()) {
    const n = i ? size >> 1 : size, cube = gl.createTexture(), from = i ? draw : make
    from.use()
    gl.bindTexture(gl.TEXTURE_3D, cube)
    gl.texStorage3D(gl.TEXTURE_3D, Math.log2(n) + 1, gl.RGBA8, n, n, n)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, side, gl.REPEAT)
    gl.viewport(0, 0, n, n)
    for (let z = 0; z < n; z++) {
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, cube, 0, z)
      from.set({ from: cubes[0], layer: (z + 0.5) / n, reach, level: 0, along: ALONG }).whole()
    }
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, null, 0, 0)
    gl.bindTexture(gl.TEXTURE_3D, cube)
    gl.generateMipmap(gl.TEXTURE_3D)
    cubes.push(cube)
  }
  gl.deleteFramebuffer(frame); make.forget(); draw.forget()
  return cubes
}
