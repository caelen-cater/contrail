/** Reads what the receiver decoded, and the time code that pages/pattern.html drew into it. */
import { existsSync, readFileSync } from 'node:fs'

const WIDTH = 640
const HEIGHT = 360

export interface Frame {
  /** When the picture came out of the decoder, in microseconds since 1970. */
  at: number
  /** Its size before the receiver scaled it down for this file. */
  width: number
  height: number
  pixels: Uint8Array
}

/** Everything written so far. The last frame may still be on its way and is then left out. */
export function readFrames(path: string): Frame[] {
  if (!existsSync(path)) return []
  const file = readFileSync(path)
  const frames: Frame[] = []
  for (let at = 0; at < file.length; ) {
    const end = file.indexOf(10, at)
    if (end < 0) break
    const head = JSON.parse(file.toString('utf8', at, end)) as { at: number; width: number; height: number; bytes: number }
    if (end + 1 + head.bytes > file.length) break
    frames.push({ ...head, pixels: file.subarray(end + 1, end + 1 + head.bytes) })
    at = end + 1 + head.bytes
  }
  return frames
}

/** How long the picture took from being drawn to being decoded, in ms. `null` when the code cannot be read. */
export function latency({ at, pixels }: Frame): number | null {
  const bit = (block: number) => {
    const x = Math.round(((80 + (block % 16) * 70 + 35) / 1280) * WIDTH)
    const y = Math.round(((80 + Math.floor(block / 16) * 90 + 45) / 720) * HEIGHT)
    return (pixels[y * WIDTH + x] ?? 0) > 128 ? 1 : 0
  }
  let time = 0
  let check = 0
  for (let block = 0; block < 24; block++) {
    time += bit(block) * 2 ** block
    check ^= bit(block) << (block % 8)
  }
  for (let block = 24; block < 32; block++) if (((check >> (block - 24)) & 1) !== bit(block)) return null
  const now = Math.floor(at / 1000) % 0x1000000
  return (now - time + 0x1000000) % 0x1000000
}

export interface Measured {
  frames: number
  unreadable: number
  fps: number
  width: number
  height: number
  median: number
  p95: number
}

/** Leaves out the first part, in which the connection is still finding its speed. */
export function measure(frames: Frame[]): Measured {
  const steady = frames.slice(Math.floor(frames.length / 4))
  const times = steady.map(latency)
  const good = times.filter(time => time !== null).sort((a, b) => a - b)
  const span = (steady.at(-1)?.at ?? 0) - (steady[0]?.at ?? 0)
  return {
    frames: frames.length,
    unreadable: times.length - good.length,
    fps: span > 0 ? Math.round(((steady.length - 1) / span) * 1e7) / 10 : 0,
    width: steady.at(-1)?.width ?? 0,
    height: steady.at(-1)?.height ?? 0,
    median: good[Math.floor(good.length / 2)] ?? Infinity,
    p95: good[Math.floor(good.length * 0.95)] ?? Infinity,
  }
}
