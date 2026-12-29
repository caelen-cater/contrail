// Lightning that is only seen as light within a thunderstorm: soft, never more than two flashes in a second, and none for
// people who want less motion (`weather.lightning: 0`). When it comes follows from the time and the seed.
import { CLOUD_FORM } from '../clouds/clouds.js'
import { flat, program, whole, WHOLE } from '../gl.js'
import { lot, smooth } from '../math.js'

const SLOT = 7 // seconds in which there is one flash at most

/** One discharge: up within a twentieth of a second, down within a third, and often once more, weaker. */
const stroke = t => t < 0 ? 0 : smooth(0, 0.05, t) * Math.exp(-t * 7.5)
/**
 * What shines at a moment: [{ at: [x, y, z] metres, power 0 to 1, wide }].
 * `storms` are the tallest clouds of a thunderstorm: { x, z, base, top }.
 */
export function flashes(time, seed, storms, much = 1) {
  const all = []
  if (!storms.length || much <= 0) return all
  for (const slot of [Math.floor(time / SLOT) - 1, Math.floor(time / SLOT)]) {
    const luck = k => lot(slot, seed * 31 + k); if (luck(1) > 0.72 * much) continue
    const since = time - slot * SLOT - luck(2) * (SLOT - 2), storm = storms[Math.floor(luck(3) * storms.length)], second = luck(4) < 0.6 ? stroke(since - 0.55 - 0.3 * luck(5)) * 0.65 : 0, power = (stroke(since) + second) * (0.45 + 0.55 * luck(6)) * 1.45
    if (power < 0.004) continue
    const way = luck(7) * 2 * Math.PI, out = 2600 * Math.sqrt(luck(8)), high = storm.base + (storm.top - storm.base) * (0.22 + 0.5 * luck(9))
    all.push({ at: [storm.x + Math.cos(way) * out, high, storm.z + Math.sin(way) * out], power, wide: 1500 + 1500 * luck(10) })
  }
  return all
}

const GLOW = air => `${air} ${CLOUD_FORM}
in vec2 uv; layout(location = 0) out vec4 ink;
uniform mat4 fromClip, fromView; uniform vec4 flash; uniform float power; // where it is and how far it shines
void main() {
  vec4 view = fromClip * vec4(uv * 2.0 - 1.0, 1.0, 1.0); vec3 ray = normalize((fromView * vec4(view.xyz / view.w, 0.0)).xyz);
  vec4 cloud = textureLod(cloudsLight, uv, 0.0); if (cloud.a < 0.01) discard;
  // Beside an edge the distance is a mean of two clouds, a place in the empty air between them: then a pixel a little further on knows better.
  vec3 at = eye, to = vec3(1e9); float solid = 0.0; vec2 one = 3.0 / vec2(textureSize(cloudsWhere, 0));
  for (int i = 0; i < 5 && solid < 0.5; i++) {
    vec2 off = i == 0 ? vec2(0.0) : i == 1 ? vec2(one.x, 0.0) : i == 2 ? vec2(-one.x, 0.0) : i == 3 ? vec2(0.0, one.y) : vec2(0.0, -one.y);
    vec3 p = eye + ray * textureLod(cloudsWhere, uv + off, 0.0).a * 1e3; float high = heightOf(p), here = 0.0;
    for (int n = 0; n < cloudLayers; n++) here = max(here, smoothstep(-420.0, -180.0, shellAt(n, airOf(n, p, high)).r / cloudForm[n].x));
    if (here > solid) { solid = here; at = p; }
  }
  to = flash.xyz - at; float far = length(to), wide = flash.w; if (solid <= 0.0 || far > wide * 6.0) discard;
  // How much cloud lies between the light and the place where one looks at the cloud.
  float dense = 0.0; for (int i = 0; i < 5; i++) { vec3 p = at + to * (float(i) + 0.4) / 5.0; float high = heightOf(p); for (int n = 0; n < cloudLayers; n++) if (high > cloudBox[n].y && high < cloudBox[n].z) dense += smoothstep(-60.0, 260.0, shellAt(n, airOf(n, p, high)).r / cloudForm[n].x) * far / 5.0; }
  float glow = exp(-dense / wide * 0.9) / (1.0 + 1.6 * pow(far / wide, 2.0)) + 0.10 * exp(-far / wide); glow *= smoothstep(6.0, 2.5, far / wide);
  vec3 left, air = airTo(at, left);
  ink = vec4(mix(vec3(0.72, 0.80, 1.0), vec3(1.0), glow) * left * glow * power * cloud.a * solid, 0.0);
}`

export function makeLightning(gl, air) {
  const glow = program(gl, WHOLE, GLOW(air.source), 'lightning')
  return {
    /** Adds the light of the flashes to the clouds of a finished scene. */
    draw(frame, scene, values, all) {
      if (!all.length) return
      flat(gl, 'added'); gl.bindFramebuffer(gl.FRAMEBUFFER, scene.frame); gl.viewport(0, 0, scene.width, scene.height); glow.use().set(values)
      // By day a storm is so bright that lightning in it is hardly seen.
      for (const { at, power, wide } of all) { glow.set({ flash: [...at, wide], power: power * (0.10 + 1.25 * frame.night) }); whole(gl) }
      flat(gl)
    },
  }
}
/** The storms that a camera sees, for `flashes`: the tallest cloud of every layer that thunders, where the wind has it now, ahead rather than behind. */
export function stormsOf(layers, wayOf, { position: [x, , z], forward }) {
  return layers.filter(({ layer }) => layer.kind === 'storm' && (layer.less ?? 0) < 200).map(({ layer, plan: { heaps, scene: { across, base, top } } }) => {
    const [h] = heaps, way = wayOf(layer), near = v => v - Math.round(v / across) * across, dx = near(h.x + way[0] - x), dz = near(h.z + way[1] - z), all = []
    for (const i of [-1, 0, 1]) for (const k of [-1, 0, 1]) { const u = dx + i * across, v = dz + k * across, far = Math.hypot(u, v); all.push({ x: x + u, z: z + v, base, top, far: far * ((u * forward[0] + v * forward[2]) / far > 0.5 ? 1 : 3) }) }
    return all.sort((a, b) => a.far - b.far)[0]
  })
}
