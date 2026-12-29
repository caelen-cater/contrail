// The stars of the first screen: each in a place of its own and of its own brightness, the same at every build,
// and none behind the words. They are one element's shadows, so the stylesheet draws them before any script runs.

/** A small generator of numbers that are the same every time (mulberry32). */
function numbers(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Where no star may stand, in hundredths of the window: left, top, right, foot. */
const WORDS = {
  wide: [[0, 0, 34, 11], [58, 0, 100, 11], [4, 24, 96, 70]],
  tall: [[0, 0, 100, 9], [0, 12, 100, 76]],
} as const
const TINTS = ['255 255 255', '255 255 255', '222 232 255', '255 238 216', '206 222 255']

export function stars(tall: boolean): string {
  const next = numbers(tall ? 20261 : 4409)
  const boxes = tall ? WORDS.tall : WORDS.wide
  const made: string[] = []
  const wanted = tall ? 46 : 120
  for (let tries = 0; made.length < wanted && tries < 4000; tries++) {
    const x = next() * 100, y = next() * 80
    // Fewer towards the light at the edge of the world, which outshines them.
    if (next() < (y - 44) / 40) continue
    if (boxes.some(([l, t, r, f]) => x > l - 1.5 && x < r + 1.5 && y > t - 1.5 && y < f + 1.5)) continue
    // Most are faint, a few are bright: brightness falls off steeply, as it does in the sky.
    const bright = Math.pow(next(), 2.6)
    const alpha = 0.2 + 0.78 * bright
    const spread = bright > 0.72 ? 0.55 : bright > 0.3 ? 0.2 : 0
    const glow = bright > 0.72 ? ' .6px' : ' 0'
    made.push(`${x.toFixed(2)}vw ${y.toFixed(2)}vh${glow} ${spread}px rgb(${TINTS[Math.floor(next() * TINTS.length)]} / ${alpha.toFixed(2)})`)
  }
  return `box-shadow: ${made.join(', ')};`
}
