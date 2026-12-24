// The noise every cloud is made from: one 256 by 256 picture of random numbers, the same on every start, so that a sky
// can be painted twice. Its green is its red moved by (37, 17), which lets the shader read noise in three directions
// with a single look.
export const NOISE = new Uint8Array(256 * 256 * 4)
let seed = 20261224
for (let i = 0; i < NOISE.length; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; NOISE[i] = (seed >>> 24) & 255 }
for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) NOISE[(y * 256 + x) * 4 + 1] = NOISE[(((y + 17) & 255) * 256 + ((x + 37) & 255)) * 4]

// The shapes of the heap clouds, worked out once, so that the shader can read each with a single look where noise
// made on the spot would take five. One picture, 1024 by 512, that is read pixel by pixel and never smoothed by the
// graphics card: a computer without one smooths to eight bits, which would cut every cloud into steps. So each pixel
// carries its neighbours with it, and the shader does the smoothing itself.
//   on the right where heaps stand, 256 by 256: a cell to each heap, pulled out of round by noise at three sizes
//                and gathered into groups by a slower one. A pixel holds the four corners of its square: red,
//                green (one to the right), blue (one down), alpha (both). It repeats without a seam
//   left half    the bumps on a heap: round lobes with creases between them, in all three directions. 64 sheets of
//                64 by 64 lie side by side in eight rows, one above the other in the cloud. A pixel holds the
//                eight corners of its cube, two to a channel at sixteen levels each: the upper four bits are the
//                corner itself, the lower four the one to its right; red, green (one down), blue (one sheet up),
//                alpha (both)
export const SHAPE = [1024, 512]
/** How much of the sky lies under heaps when only cells of at least this strength (0 to 255) grow one. Filled in by shapes(). */
export const LEVELS = new Float32Array(256)
/** The strength (0 to 1) a cell needs so that this share of the sky lies under heaps. */
export const strengthFor = share => { let v = 255; while (v > 0 && LEVELS[v] < share) v--; return v / 255 }

// The loops below are small functions of their own, called a row at a time: a browser only makes a function fast
// once it has been called some hundreds of times, and all of this is run once, while a display starts.
const CELLS = 30, FIELD = 256, SHEET = 64
/** One row of where heaps stand: every place is as strong as it is close to the nearest point of a scatter, one point to a square. */
function domesRow(field, y, px, py, strong, xx, xy, yy) {
  const cell = FIELD / CELLS, v = y / cell, j = Math.floor(v)
  for (let x = 0; x < FIELD; x++) {
    const u = x / cell, i = Math.floor(u)
    let best = 0
    for (let cj = j - 1; cj <= j + 1; cj++) {
      const row = ((cj + CELLS) % CELLS) * CELLS
      for (let ci = i - 1; ci <= i + 1; ci++) {
        const at = row + (ci + CELLS) % CELLS, dx = ci + px[at] - u, dy = cj + py[at] - v
        const dome = strong[at] * (1 - (dx * dx * xx[at] + 2 * dx * dy * xy[at] + dy * dy * yy[at]))
        if (dome > best) best = dome
      }
    }
    field[y * FIELD + x] = best * 1.3
  }
}
/** One row of noise made of slopes, added to the field: `cells` of them across the picture, gx and gy their slopes. */
function slopesRow(field, y, cells, gx, gy) {
  const step = cells / FIELD, v = y * step, j = Math.floor(v), fv = v - j, sv = fv * fv * fv * (fv * (fv * 6 - 15) + 10), r0 = j * cells, r1 = ((j + 1) % cells) * cells
  for (let x = 0; x < FIELD; x++) {
    const u = x * step, i = Math.floor(u), fu = u - i, su = fu * fu * fu * (fu * (fu * 6 - 15) + 10), i1 = (i + 1) % cells
    const a = gx[r0 + i] * fu + gy[r0 + i] * fv, b = gx[r0 + i1] * (fu - 1) + gy[r0 + i1] * fv
    const c = gx[r1 + i] * fu + gy[r1 + i] * (fv - 1), d = gx[r1 + i1] * (fu - 1) + gy[r1 + i1] * (fv - 1)
    field[y * FIELD + x] += a + (b - a) * su + (c - a) * sv + (a - b - c + d) * su * sv
  }
}
/** One point of the scatter the lobes are made from: every place within `reach` of it learns how near it is. */
function nearTo(far, px, py, pz, reach) {
  const furthest = reach * reach
  for (let z = Math.ceil(pz - reach); z < pz + reach; z++) for (let y = Math.ceil(py - reach); y < py + reach; y++) {
    const row = ((z & 63) * SHEET + (y & 63)) * SHEET, rest = (y - py) * (y - py) + (z - pz) * (z - pz)
    if (rest < furthest) for (let x = Math.ceil(px - reach); x < px + reach; x++) {
      const d = (x - px) * (x - px) + rest, at = row + (x & 63)
      if (d < far[at]) far[at] = d
    }
  }
}
/** One sheet of lobes with smaller lobes on them: the same field again at twice and at four times the pace, each begun somewhere else. */
function lobesSheet(nibble, round, z) {
  for (let y = 0, i = z * SHEET * SHEET; y < SHEET; y++) for (let x = 0; x < SHEET; x++, i++) {
    const twice = round[(((2 * z + 23) & 63) * SHEET + ((2 * y + 41) & 63)) * SHEET + ((2 * x + 11) & 63)]
    const fourfold = round[(((4 * z + 7) & 63) * SHEET + ((4 * y + 19) & 63)) * SHEET + ((4 * x + 37) & 63)]
    nibble[i] = Math.round(15 * (0.56 * round[i] + 0.3 * twice + 0.14 * fourfold))
  }
}
/** One sheet of lobes into the picture: every pixel with the eight corners of its cube. */
function packSheet(out, nibble, z) {
  const W = SHAPE[0], up = ((z + 1) & 63) * SHEET
  for (let y = 0; y < SHEET; y++) {
    const down = (y + 1) & 63, r0 = (z * SHEET + y) * SHEET, r1 = (z * SHEET + down) * SHEET, r2 = (up + y) * SHEET, r3 = (up + down) * SHEET
    for (let x = 0, at = (((z >> 3) * SHEET + y) * W + (z & 7) * SHEET) * 4; x < SHEET; x++, at += 4) {
      const right = (x + 1) & 63
      out[at] = nibble[r0 + x] * 16 + nibble[r0 + right]; out[at + 1] = nibble[r1 + x] * 16 + nibble[r1 + right]
      out[at + 2] = nibble[r2 + x] * 16 + nibble[r2 + right]; out[at + 3] = nibble[r3 + x] * 16 + nibble[r3 + right]
    }
  }
}

export function shapes() {
  const [W, H] = SHAPE, F = FIELD, L = SHEET, out = new Uint8Array(W * H * 4)
  let state = 77001
  const roll = () => { state = (Math.imul(state, 1664525) + 1013904223) | 0; return (state >>> 8) / 16777216 }

  // Heaps stand apart: each has a cell of its own with clear air around it, and is strongest in the middle of it.
  const field = new Float32Array(F * F)
  const px = new Float32Array(CELLS * CELLS), py = new Float32Array(CELLS * CELLS), strong = new Float32Array(CELLS * CELLS)
  // no heap is round: each is longer one way than the other, by its own amount and in its own direction
  const xx = new Float32Array(CELLS * CELLS), xy = new Float32Array(CELLS * CELLS), yy = new Float32Array(CELLS * CELLS)
  for (let i = 0; i < px.length; i++) {
    px[i] = 0.15 + 0.7 * roll(); py[i] = 0.15 + 0.7 * roll(); strong[i] = 0.5 + 0.5 * roll()
    const turn = roll() * Math.PI, long = 1 / (0.3 + 0.16 * roll()), wide = long * (1 + 1.4 * roll() * roll()), c = Math.cos(turn), s = Math.sin(turn)
    xx[i] = c * c * long + s * s * wide; yy[i] = s * s * long + c * c * wide; xy[i] = c * s * (long - wide)
  }
  for (let y = 0; y < F; y++) domesRow(field, y, px, py, strong, xx, xy, yy)
  // Over it, noise made of slopes, which shows no grid: so many cells across the picture, each with its own
  // weight. The slowest gathers the heaps into groups, the quicker ones pull their outlines out of round.
  for (const [cells, weight] of [[5, 1.5], [13, 0.8], [37, 1.05], [71, 0.8]]) {
    const gx = new Float32Array(cells * cells), gy = new Float32Array(cells * cells)
    for (let i = 0; i < gx.length; i++) { const turn = roll() * Math.PI * 2; gx[i] = Math.cos(turn) * weight; gy[i] = Math.sin(turn) * weight }
    for (let y = 0; y < F; y++) slopesRow(field, y, cells, gx, gy)
  }
  // It is kept as eight bits between its least and its most; LEVELS says which strength leaves how much of the
  // sky under heaps, so that the scene can ask for a share of sky and not for a number that means nothing.
  let least = Infinity, most = -Infinity
  for (let i = 0; i < field.length; i++) { if (field[i] < least) least = field[i]; if (field[i] > most) most = field[i] }
  const level = new Uint8Array(F * F), counts = new Uint32Array(256)
  for (let i = 0; i < field.length; i++) counts[level[i] = Math.round(255 * (field[i] - least) / (most - least))]++
  for (let y = 0; y < F; y++) for (let x = 0; x < F; x++) {
    const at = (y * W + 512 + x) * 4, right = (x + 1) % F, down = ((y + 1) % F) * F
    out[at] = level[y * F + x]; out[at + 1] = level[y * F + right]; out[at + 2] = level[down + x]; out[at + 3] = level[down + right]
  }
  for (let v = 255, above = 0; v >= 0; v--) { above += counts[v]; LEVELS[v] = above / field.length }

  // Round lobes: a scatter of points, and every place is as high as it is close to the nearest of them. Smaller
  // lobes ride on them, made from the same field (lobesSheet), which costs a look where another scatter would
  // cost as much as the first.
  const far = new Float32Array(L * L * L), reach = L / 5 * 0.74
  far.fill(reach * reach)
  for (let n = 125; n > 0; n--) nearTo(far, roll() * L, roll() * L, roll() * L, reach)
  const round = new Float32Array(L * L * L), nibble = new Uint8Array(L * L * L)
  for (let i = 0; i < round.length; i++) round[i] = 1 - Math.sqrt(far[i]) / reach
  for (let z = 0; z < L; z++) lobesSheet(nibble, round, z)
  for (let z = 0; z < L; z++) packSheet(out, nibble, z)
  return out
}
