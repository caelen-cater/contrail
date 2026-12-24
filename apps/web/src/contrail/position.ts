import type { Status } from './api.ts'

/**
 * Where the media is now, in milliseconds. A status says where it was when it
 * was sent, and a reader counts on from there while it plays (PROTOCOL.md, section 10.5).
 */
export function positionAt(status: Status | null, receivedAt: number, now: number): number {
  const media = status?.media
  if (!media) return 0
  const elapsed = status.state === 'playing' && !media.live ? Math.max(0, now - receivedAt) : 0
  return Math.min(media.position + elapsed, media.duration ?? Infinity)
}
