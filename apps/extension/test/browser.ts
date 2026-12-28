/** As much of a browser as the parts without a page need. */
import type { ContrailStorage } from '@contrail/sdk'
import type { Host } from '../src/stage.ts'

Object.assign(globalThis, { chrome: { storage: { local: { get: async () => ({}), set: async () => {} }, session: {}, onChanged: { addListener() {} } }, runtime: {} } })

class Track extends EventTarget {
  readyState = 'live'
  readonly kind: string
  constructor(kind: string) {
    super()
    this.kind = kind
  }
  getSettings = () => ({ width: 1280, height: 720 })
  stop = () => { this.readyState = 'ended' }
}

/** A live picture without sound, which would need an `AudioContext`. */
export class Stream {
  readonly tracks = [new Track('video')]
  getTracks = () => this.tracks
  getVideoTracks = () => this.tracks
  getAudioTracks = () => []
  get isOver() { return this.tracks[0]!.readyState === 'ended' }
}

export function storage(kept: Record<string, string> = {}): ContrailStorage & { kept: Record<string, string> } {
  return { kept, get: async key => kept[key], set: async (key, value) => void (kept[key] = value) }
}

export interface Around {
  readonly host: Host
  readonly streams: Stream[]
  readonly marks: (string | null)[]
  readonly players: (number | null)[]
}

export function around(kept: ContrailStorage = storage(), change: Partial<Host> = {}): Around {
  const [streams, marks, players]: [Stream[], (string | null)[], (number | null)[]] = [[], [], []]
  const host: Host = {
    storage: kept, visits: storage(), needsClick: false,
    tab: async () => {
      const stream = new Stream()
      streams.push(stream)
      return stream as unknown as MediaStream
    },
    mark: name => marks.push(name),
    place: async () => 83_000,
    player: (_, position) => players.push(position),
    ...change,
  }
  return { host, streams, marks, players }
}
