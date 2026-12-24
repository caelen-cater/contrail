// From flights to what is drawn: each trail becomes a ribbon of corners that follows its line across the layer, wide
// enough for everything the trail shader paints inside it, and each aircraft a few soft dots. All of it is worked out
// again for every frame, at the size of the display, so a trail is as sharp as the display is and an aircraft never
// leaves its own trail behind. The plain canvas sky (flat.js) draws from the same numbers.
import { clamp, mix, smooth } from './almanac.js'
import { CAMERA, HALF, toCamera } from './camera.js'

const [S, C] = CAMERA
export const TRAIL_FLOATS = 12        // per corner: place (2), side, half width, line width, gap (4), age, strength, seconds of flight to a width (3), light (3)
export const DOT_FLOATS = 9           // per corner: middle (2), corner (2), size, ink (4)

// How a trail is drawn, in hundredths of the shorter side of the display where it says "vmin".
const LINE = 0.3                      // least width of a trail, so that a fresh one is half a vmin wide and is seen from a sofa
const FINE = 0.075                    // the two lines close behind the aircraft, one from each wing
const APART = 0.21                    // how far each of the two is from the middle
const GAP = [1.2, 4.6]                // seconds behind the aircraft over which its trail appears: the air needs that long to freeze
const MERGE = [7, 16]                 // seconds over which the two lines become one
const CLEAR = 1.6                     // the gap is never shorter than this in the picture, however far away the aircraft is

/** The ages at which a trail is given corners: close together behind the aircraft, where it changes fast. `slow` stretches that part. */
function agesOf(most, slow) {
  const ages = []
  for (let a = 0.9 * slow; a < most; a = a * 1.14 + 0.3 * slow) ages.push(a)
  ages.push(most)
  return ages
}

/**
 * @param traffic from traffic.js
 * @param view { W, H: the size of the picture in pixels, turn: [cosine, sine] of the camera's bearing }
 * @param light { lit, shade: the colours of what is far up, sun: the colour the sun adds near itself (already as strong as it shines),
 *   sunDir: where it is in the camera's own directions, seen: how much of a trail shows, 0 to 1, sunlit: 0 to 1,
 *   t: the scene's clock, moving: whether lights blink }
 * @returns corners and runs for the trail shader, corners for the dot shader, and `lines` and `dots` for a plain canvas
 */
export function ribbons(traffic, view, light) {
  const { W, H, turn } = view, focal = H / (2 * HALF), vmin = Math.min(W, H) / 100
  const runs = [], lines = [], corners = []
  /** Where a place on the layer is in the picture, and how many pixels one unit of the layer across `side` covers there. */
  const placed = (p, side) => {
    const [x, z] = toCamera(p, turn), depth = S + z * C
    if (depth < 0.03) return null
    const [dx, dz] = side
    return {
      x: W / 2 + x / depth * focal, y: H / 2 - (C - z * S) / depth * focal,
      per: focal * Math.hypot(dx * depth - x * C * dz, dz) / (depth * depth),
      dir: [x, 1, z].map(v => v / Math.hypot(x, 1, z)),
    }
  }
  const nearSun = dir => Math.exp(-Math.sqrt(Math.max(0, 2 - 2 * (dir[0] * light.sunDir[0] + dir[1] * light.sunDir[1] + dir[2] * light.sunDir[2]))) * 3.4) * 0.3

  for (const trail of traffic.trails) {
    const across = [trail.axis[1], -trail.axis[0]], side = toCamera(across, turn)
    let first = corners.length / TRAIL_FLOATS, line = []
    const close = () => {
      const count = corners.length / TRAIL_FLOATS - first
      if (count >= 4) { runs.push({ first, count, mark: trail.mark }); lines.push(line) }
      else corners.length = first * TRAIL_FLOATS
      first = corners.length / TRAIL_FLOATS; line = []
    }
    // Far away an aircraft crosses few pixels a second, and the gap and the two lines behind it would be too short to
    // see: there they are drawn as if the air took longer over them.
    const head = placed(trail.head, toCamera(trail.axis, turn))
    const slow = head ? clamp(CLEAR * vmin / (GAP[1] * trail.pace * head.per), 1, 12) : 1
    for (const age of agesOf(Math.min(trail.age, trail.life), slow)) {
      const p = [trail.head[0] - trail.axis[0] * trail.pace * age, trail.head[1] - trail.axis[1] * trail.pace * age]
      const at = placed(p, side)
      if (!at) { close(); continue }
      const wide = 0.0011 + 0.00034 * trail.spread * age ** 0.86, young = 1 - smooth(MERGE[0], MERGE[1], age / slow)
      const width = mix(Math.max(wide * at.per, LINE * vmin), Math.max(0.0011 * at.per, FINE * vmin), young)
      const gap = Math.max(0.0032 * at.per, APART * vmin) * young
      // as wide as the line can reach: its own bell, the gap, and once it is old its lobes, which lean to a side
      // and are drawn out on it (shaders.js, TRAIL)
      const half = (2.4 + 0.9 * smooth(9, 46, age) + 1.2 * smooth(50, 240, age)) * width + gap + 1.5
      const strength = 3.2 * (0.0013 / wide) ** 0.56 * smooth(GAP[0], GAP[1], age / slow) * (1 - smooth(trail.life * 0.4, trail.life, age)) * smooth(0.012, 0.15, at.dir[1]) * light.seen
      const glow = nearSun(at.dir), ink = light.lit.map((v, i) => v + light.sun[i] * glow), reach = half / at.per
      // how long the aircraft took to fly one width of the trail here: the knots in a trail are about as long as it is wide
      const flown = width / at.per / trail.pace
      for (const way of [-1, 1]) corners.push(p[0] + across[0] * reach * way, p[1] + across[1] * reach * way, way, half, width, gap, age, strength, flown, ink[0], ink[1], ink[2])
      line.push({ x: at.x, y: at.y, width, gap, age, strength, ink })
    }
    close()
  }

  // The aircraft: a pale speck by day, with a glint of sun on it, and at night only its lights: a steady one, a red
  // one that beats and a white one that flashes twice.
  const dots = []
  for (const craft of traffic.craft) {
    const at = placed(craft.at, [1, 0])
    if (!at || at.x < -0.03 * W || at.x > 1.03 * W || at.y < -0.05 * H) continue
    const far = 1 / at.dir[1], near = clamp(2.1 / far, 0.3, 1.5), seen = smooth(0.93, 0.8, at.y / H)
    if (seen <= 0) continue
    const day = light.sunlit, body = light.dark.map((v, i) => mix(v, light.body[i], day)), strong = (0.55 + 0.45 * day) * seen
    dots.push({ x: at.x, y: at.y, r: Math.max(1.2, 0.2 * vmin * near), ink: [...body.map(v => v * strong), strong] })
    if (day > 0.02) dots.push({ x: at.x, y: at.y, r: 0.75 * vmin * near, ink: [...light.body.map(v => v * 0.22 * day * seen), 0] })
    const night = (1 - day * 0.95) * seen
    if (night > 0.03) {
      const count = light.moving ? (light.t / 1.3 + craft.beat) % 1 : 0.45
      const beat = count > 0.4 && count < 0.62 ? Math.sin((count - 0.4) / 0.22 * Math.PI) : 0, flash = count < 0.09 || (count > 0.16 && count < 0.25) ? 1 : 0
      const lamp = (r, colour, strength) => dots.push({ x: at.x, y: at.y, r: r * vmin * near, ink: [...colour.map(v => v * strength * night), 0] })
      lamp(0.34, [1, 0.96, 0.88], 0.5)
      if (beat > 0) lamp(0.7, [1, 0.2, 0.12], 0.9 * beat)
      if (flash && light.moving) lamp(0.8, [0.95, 0.97, 1], 1)
    }
  }
  const quads = new Float32Array(dots.length * 6 * DOT_FLOATS)
  dots.forEach((dot, n) => [[-1, -1], [1, -1], [-1, 1], [1, -1], [1, 1], [-1, 1]].forEach(([cx, cy], i) => quads.set([dot.x, dot.y, cx, cy, dot.r, ...dot.ink], (n * 6 + i) * DOT_FLOATS)))

  return { corners: new Float32Array(corners), runs, quads, dotCount: dots.length * 6, lines, dots }
}
