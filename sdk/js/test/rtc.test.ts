import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Caps } from '../src/api.ts'
import type { LinkDriver } from '../src/driver.ts'
import { ContrailError } from '../src/error.ts'
import { MirrorLink } from '../src/rtc.ts'

/** As much of a connection as the link looks at. The test says how it is doing. */
class Peer {
  static readonly all: Peer[] = []
  static generateCertificate = async () => 'made before'
  readonly settings: RTCConfiguration
  connectionState = 'new'
  localDescription = { sdp: 'v=0' }
  onconnectionstatechange = () => {}
  constructor(settings: RTCConfiguration) {
    this.settings = settings
    Peer.all.push(this)
  }
  addTransceiver() {
    return { sender: { getParameters: () => ({ encodings: [{}] }), setParameters: async () => {}, replaceTrack: async () => {} } }
  }
  async setLocalDescription() {}
  async setRemoteDescription() {}
  async getStats() { return new Map() }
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
  const stream = { getVideoTracks: () => [{ getSettings: () => ({ width: 1280, height: 720 }) }], getAudioTracks: () => [] } as unknown as MediaStream
  const link = new MirrorLink(driver, 'sid', { failed: error => failed.push(error), policy: 'all' }, stream, { modes: ['mirror'], video: [] } as unknown as Caps, 'sharp')
  await link.start(driver.iceServers())
  return { link, failed }
}

const yes = async () => ({ body: { sdp: 'v=0' } })
const silence = async () => { throw new ContrailError('timeout', { message: 'request: no-answer' }) }

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('RTCPeerConnection', Peer)
  Peer.all.length = 0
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

it('gives each connection its certificate, and does without where the browser makes none', async () => {
  const { link } = await start(yes)
  vi.spyOn(Peer, 'generateCertificate').mockRejectedValue(new DOMException('no', 'NotSupportedError'))
  const { link: other, failed } = await start(yes)
  expect([Peer.all.map(({ settings }) => settings.certificates), failed]).toEqual([[['made before'], undefined], []])
  link.stop()
  other.stop()
})
