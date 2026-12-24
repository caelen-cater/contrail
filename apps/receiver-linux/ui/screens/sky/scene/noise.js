// The noise every cloud is made from: one 256 by 256 picture of random numbers, the same on every start, so that a sky
// can be painted twice. Its green is its red moved by (37, 17), which lets the shader read noise in three directions
// with a single look.
export const NOISE = new Uint8Array(256 * 256 * 4)
let seed = 20261224
for (let i = 0; i < NOISE.length; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; NOISE[i] = (seed >>> 24) & 255 }
for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) NOISE[(y * 256 + x) * 4 + 1] = NOISE[(((y + 17) & 255) * 256 + ((x + 37) & 255)) * 4]

// The shapes of the clouds, worked out once, so that the shader can read several sizes of noise with a single look.
// One picture, 1024 by 512, that is read pixel by pixel and never smoothed by the graphics card: a computer without
// one smooths to eight bits, which would cut every cloud into steps. So each pixel carries its neighbours with it
// (red itself, green the one to its right, blue the one below, alpha both), and the shader does the smoothing.
// It holds fields of 256 by 256, side by side, each of which repeats without a seam (FIELDS says where each begins;
// the shader has the same places written into it):
//   heaps    where the low heap clouds stand, and how strongly: the stronger, the wider and the taller. Slow noise
//            gathers them into groups with clear air between. Nothing in it is finer than 20 pixels: the shader
//            follows a line of sight through it in long steps, and anything finer would come out as stripes
//   edges    what frays the edge of any cloud and gives a heap its lobes: round bumps with creases between them,
//            at five sizes
//   flock    the middle deck: round cloudlets of many sizes, each a dome over its own middle, standing in clumps
//            with lanes of clear air between. The higher the dome, the wider the cloudlet
export const SHAPE = [1024, 512]
export const FIELDS = { heaps: [0, 0], edges: [256, 0], flock: [512, 0] }
/** How much of the sky lies under heaps when they grow only where their field is at least this strong (0 to 255). Filled in by shapes(). */
export const LEVELS = new Float32Array(256)
/** The strength (0 to 1) the field of the heaps needs so that this share of the sky lies under them. */
export const strengthFor = share => { let v = 255; while (v > 0 && LEVELS[v] < share) v--; return v / 255 }

// The loops below are small functions of their own, called a row at a time: a browser only makes a function fast
// once it has been called some hundreds of times, and all of this is run once, while a display starts.
const F = 256
/** One row of noise made of slopes, which shows no grid: `cells` of them across the field, gx and gy their slopes. */
function slopesRow(into, y, cells, gx, gy) {
  const step = cells / F, v = y * step, j = Math.floor(v), fv = v - j, sv = fv * fv * fv * (fv * (fv * 6 - 15) + 10), r0 = j * cells, r1 = ((j + 1) % cells) * cells
  for (let x = 0; x < F; x++) {
    const u = x * step, i = Math.floor(u), fu = u - i, su = fu * fu * fu * (fu * (fu * 6 - 15) + 10), i1 = (i + 1) % cells
    const a = gx[r0 + i] * fu + gy[r0 + i] * fv, b = gx[r0 + i1] * (fu - 1) + gy[r0 + i1] * fv
    const c = gx[r1 + i] * fu + gy[r1 + i] * (fv - 1), d = gx[r1 + i1] * (fu - 1) + gy[r1 + i1] * (fv - 1)
    into[y * F + x] = a + (b - a) * su + (c - a) * sv + (a - b - c + d) * su * sv
  }
}
/** Adds one size of noise to a field. `fold` of it is folded over into round bumps with creases between them. */
function addRow(field, wave, y, weight, fold) {
  for (let i = y * F, end = i + F; i < end; i++) { const v = wave[i] * 2.4; field[i] += weight * (v + fold * (Math.abs(v) * 1.7 - 0.5 - v)) }
}
/**
 * One row of the flock. A cloudlet is a dome, widest where it is highest, a little longer one way than the other
 * and turned as it likes. Where two meet, the higher one counts, which leaves a crease between them.
 * @param cells the cloudlets, [across, down, height, the two rows of what turns and stretches it] for each square of a grid `grid` wide
 */
function flockRow(field, y, grid, cells) {
  const wide = F / grid, v = y / wide, j = Math.floor(v)
  for (let x = 0, i = y * F; x < F; x++, i++) {
    const u = x / wide, k = Math.floor(u)
    let top = 0
    for (let cj = j - 1; cj <= j + 1; cj++) for (let ci = k - 1; ci <= k + 1; ci++) {
      const at = ((((cj % grid) + grid) % grid) * grid + ((ci % grid) + grid) % grid) * 7
      const dx = ci + cells[at] - u, dy = cj + cells[at + 1] - v, a = cells[at + 3] * dx + cells[at + 4] * dy, b = cells[at + 5] * dx + cells[at + 6] * dy
      const dome = cells[at + 2] * (1 - a * a - b * b)
      if (dome > top) top = dome
    }
    field[i] += top
  }
}
/** A field into the picture at its place, as eight bits between its least and its most: every pixel with the four corners of its square. */
function packRow(out, level, y, [ox, oy]) {
  const down = ((y + 1) % F) * F
  for (let x = 0, at = ((oy + y) * SHAPE[0] + ox) * 4; x < F; x++, at += 4) {
    const right = (x + 1) % F
    out[at] = level[y * F + x]; out[at + 1] = level[y * F + right]; out[at + 2] = level[down + x]; out[at + 3] = level[down + right]
  }
}

export function shapes() {
  const out = new Uint8Array(SHAPE[0] * SHAPE[1] * 4), wave = new Float32Array(F * F), level = new Uint8Array(F * F)
  let state = 77001
  const roll = () => { state = (Math.imul(state, 1664525) + 1013904223) | 0; return (state >>> 8) / 16777216 }
  /** A field of noise at several sizes: [cells across, weight, how much of it is folded]. */
  const noise = sizes => {
    const field = new Float32Array(F * F)
    for (const [cells, weight, fold] of sizes) {
      const gx = new Float32Array(cells * cells), gy = new Float32Array(cells * cells)
      for (let i = 0; i < gx.length; i++) { const turn = roll() * Math.PI * 2; gx[i] = Math.cos(turn); gy[i] = Math.sin(turn) }
      for (let y = 0; y < F; y++) { slopesRow(wave, y, cells, gx, gy); addRow(field, wave, y, weight, fold) }
    }
    return field
  }
  /** Keeps a field as eight bits between its least and its most, and says how many of its pixels have each. */
  const keep = (field, name) => {
    let least = Infinity, most = -Infinity
    for (let i = 0; i < field.length; i++) { if (field[i] < least) least = field[i]; if (field[i] > most) most = field[i] }
    const counts = new Uint32Array(256)
    for (let i = 0; i < field.length; i++) counts[level[i] = Math.round(255 * (field[i] - least) / (most - least))]++
    for (let y = 0; y < F; y++) packRow(out, level, y, FIELDS[name])
    return counts
  }

  const counts = keep(noise(HEAPS), 'heaps')
  for (let v = 255, above = 0; v >= 0; v--) { above += counts[v]; LEVELS[v] = above / (F * F) }
  keep(noise(EDGES), 'edges')
  const flock = noise(LUMPY), clumps = noise(CLUMPS), cells = new Float32Array(FLOCK * FLOCK * 7)
  for (let i = 0; i < FLOCK * FLOCK; i++) {
    const x = 0.5 + (roll() - 0.5) * 0.8, y = 0.5 + (roll() - 0.5) * 0.8
    const here = clumps[(Math.floor((Math.floor(i / FLOCK) + y) * F / FLOCK) % F) * F + Math.floor(((i % FLOCK) + x) * F / FLOCK) % F]
    const high = clamp01(0.8 + here * 1.6) * (0.5 + 0.5 * roll()), wide = 0.34 + 0.36 * high, long = 1 + 0.6 * roll(), turn = roll() * Math.PI
    cells.set([x, y, high, Math.cos(turn) / (wide * long), Math.sin(turn) / (wide * long), -Math.sin(turn) / wide, Math.cos(turn) / wide], i * 7)
  }
  for (let y = 0; y < F; y++) flockRow(flock, y, FLOCK, cells)
  keep(flock, 'flock')
  return out
}
const HEAPS = [[3, 0.5, 0], [7, 1, 0], [13, 0.62, 0.3]]
// the flock: so many cloudlets across the field, what gathers them into clumps, and the lumps on a cloudlet
const FLOCK = 22, CLUMPS = [[3, 0.5, 0], [7, 0.5, 0]], LUMPY = [[19, 0.08, 0.6], [41, 0.055, 0.6]]
const clamp01 = v => Math.min(1, Math.max(0, v))
const EDGES = [[4, 1, 0.6], [8, 0.6, 0.7], [16, 0.36, 0.7], [32, 0.2, 0.7], [64, 0.1, 0.7]]
