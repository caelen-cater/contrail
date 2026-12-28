/** As much of a browser as the parts without a page need. */
import type { ContrailStorage } from '@contrail/sdk'
import type { News, Order } from '../src/shown.ts'
import type { Host } from '../src/stage.ts'

Object.assign(globalThis, { chrome: { storage: { local: { get: async () => ({}), set: async () => {} }, session: {}, onChanged: { addListener() {} } }, runtime: { onConnect: { addListener: (listener: (port: Port) => void) => { arrive = listener } } } } })

let arrive = (_: Port) => {}

/** The end of a line to a popup. Like the browser's, it complains when something is said after the popup has gone. */
export class Port {
  readonly name: string
  readonly heard: News[] = []
  readonly onDisconnect = { addListener: (listener: () => void) => void this.#goodbyes.push(listener) }
  readonly onMessage = { addListener: (listener: (order: Order) => void) => void this.#ears.push(listener) }
  readonly #goodbyes: (() => void)[] = []
  readonly #ears: ((order: Order) => void)[] = []
  #isOver = false
  constructor(name: string) {
    this.name = name
    arrive(this)
  }
  postMessage = (news: News) => {
    if (this.#isOver) throw new Error('Attempting to use a disconnected port object')
    this.heard.push(news)
  }
  tell = (order: Order) => this.#ears.forEach(hear => hear(order))
  close() {
    this.#isOver = true
    this.#goodbyes.forEach(leave => leave())
  }
}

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
