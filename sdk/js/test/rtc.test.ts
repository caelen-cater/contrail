import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Caps } from '../src/api.ts'
import type { LinkDriver } from '../src/driver.ts'
import { ContrailError } from '../src/error.ts'
import { MirrorLink } from '../src/rtc.ts'

/** As much of a connection as the link looks at. The test says how it is doing. */
class Peer {
  static readonly all: Peer[] = []
  static generateCertificate = async () => 'made before'
  /** What the browser says about its own offers, one after the other. */
  static refuses: (Error | undefined)[] = []
  /** What the connection can carry, in bit/s, as the browser estimates it. */
  static carries: number | undefined
  /** The most that each sender may send, in the order they were added. */
  readonly limits: { maxBitrate?: number }[] = []
  readonly settings: RTCConfiguration
  connectionState = 'new'
  localDescription = { sdp: 'v=0' }
  onconnectionstatechange = () => {}
  constructor(settings: RTCConfiguration) {
    this.settings = settings
    Peer.all.push(this)
  }
  addTransceiver() {
    const at = this.limits.push({}) - 1
    const setParameters = async ({ encodings }: { encodings: { maxBitrate?: number }[] }) => { this.limits[at] = encodings[0]! }
    return { sender: { getParameters: () => ({ encodings: [{ ...this.limits[at] }] }), setParameters, replaceTrack: async () => {} } }
  }
  async createOffer() {
    return { type: 'offer', sdp: 'v=0' }
  }
  async setLocalDescription() {
    const refused = Peer.refuses.shift()
    if (refused) throw refused
  }
  async setRemoteDescription() {}
  async getStats() {
    const pair = { id: 'pair', type: 'candidate-pair', availableOutgoingBitrate: Peer.carries }
    return new Map(Object.entries({ transport: { id: 'transport', type: 'transport', selectedCandidatePairId: 'pair' }, pair }))
  }
  close() {}
  is(state: string) {
    this.connectionState = state
    this.onconnectionstatechange()
  }
}

/** Starts to send a picture. `answers` is what the display does with each offer. */
async function start(...answers: (() => Promise<unknown>)[]) {
  const failed: ContrailError[] = []
  const driver = { on: () => () => {}, tell() {}, iceServers: async () => ({ servers: [], ttl: 0, at: 0 }), request: () => answers.shift()!() } as unknown as LinkDriver
  const stream = { getVideoTracks: () => [{ getSettings: () => ({ width: 1280, height: 720 }) }], getAudioTracks: () => [{}] } as unknown as MediaStream
  const link = new MirrorLink(driver, 'sid', { failed: error => failed.push(error), policy: 'all' }, stream, { modes: ['mirror'], video: [], audio: ['opus'] } as unknown as Caps, 'sharp')
  await link.start(driver.iceServers())
  return { link, failed }
}

const yes = async () => ({ body: { sdp: 'v=0' } })
const silence = async () => { throw new ContrailError('timeout', { message: 'request: no-answer' }) }

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('RTCPeerConnection', Peer)
  Peer.all.length = 0
  Peer.carries = undefined
  Peer.refuses = []
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('says that the connection broke when the display goes away in the middle', async () => {
  const { failed } = await start(yes, silence)
  Peer.all[0]!.is('connected')
  Peer.all[0]!.is('disconnected')
  await vi.advanceTimersByTimeAsync(4000)
  expect(Peer.all).toHaveLength(2)
  expect(failed.map(({ reason, details }) => [reason, (details.cause as ContrailError).reason])).toEqual([['connection_lost', 'timeout']])
})

it('says that the display did not answer when there has never been a picture', async () => {
  const { failed } = await start(silence)
  expect(failed.map(({ reason }) => reason)).toEqual(['timeout'])
})

it('mends a connection that comes back, without a word', async () => {
  const { failed, link } = await start(yes, yes)
  Peer.all[0]!.is('connected')
  Peer.all[0]!.is('disconnected')
  await vi.advanceTimersByTimeAsync(4000)
  Peer.all[1]!.is('connected')
  await vi.advanceTimersByTimeAsync(60_000)
  expect([failed, Peer.all.length]).toEqual([[], 2])
  link.stop()
})

const refused = () => new DOMException("Failed to execute 'setLocalDescription' on 'RTCPeerConnection'", 'OperationError')

it('tries another connection when the browser refuses its own offer, and gives up when it goes on doing that', async () => {
  Peer.refuses = [refused(), undefined, refused(), refused()]
  const { link, failed } = await start(yes, yes)
  await vi.advanceTimersByTimeAsync(0)
  expect([Peer.all.length, failed]).toEqual([2, []])
  Peer.all[1]!.is('connected')
  Peer.all[1]!.is('failed')
  await vi.advanceTimersByTimeAsync(0)
  expect([Peer.all.length, failed]).toEqual([5, []])
  link.stop()

  Peer.refuses = [refused(), refused(), refused()]
  const other = await start()
  await vi.advanceTimersByTimeAsync(0)
  expect([Peer.all.length, other.failed.length]).toEqual([8, 1])
})

it('gives each connection its certificate, and does without where the browser makes none', async () => {
  const { link } = await start(yes)
  vi.spyOn(Peer, 'generateCertificate').mockRejectedValue(new DOMException('no', 'NotSupportedError'))
  const { link: other, failed } = await start(yes)
  expect([Peer.all.map(({ settings }) => settings.certificates), failed]).toEqual([[['made before'], undefined], []])
  link.stop()
  other.stop()
})

it('leaves a slow connection to the picture, and gives the sound its share back', async () => {
  await start(yes)
  const [peer] = Peer.all
  peer!.is('connected')
  const sound = async (carries: number | undefined) => {
    Peer.carries = carries
    await vi.advanceTimersByTimeAsync(1000)
    return peer!.limits[1]!.maxBitrate
  }
  expect(await sound(6_000_000)).toBeUndefined()
  expect(await sound(600_000)).toBe(64_000)
  // A browser that says nothing for a moment, and a connection that is only a little better.
  expect(await sound(undefined)).toBe(64_000)
  expect(await sound(1_500_000)).toBe(64_000)
  expect(await sound(2_500_000)).toBe(192_000)
  expect(await sound(1_500_000)).toBe(192_000)
})
