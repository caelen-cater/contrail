import { latency, readFrames } from './frames.ts'
import { until } from './world.ts'

/** Waits for a second in which the display shows pages/pattern.html and nothing over it. Browsers say for a while how to leave the full screen. */
export async function untilPattern(frames: string): Promise<void> {
  await until('the pattern on the display', async () => {
    const before = readFrames(frames).length
    await Bun.sleep(1000)
    const fresh = readFrames(frames).slice(before)
    return fresh.length > 0 && fresh.every(frame => latency(frame) !== null)
  }, 30_000)
}
