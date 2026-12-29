/** The media connection of a mirror or a file cast (PROTOCOL.md, sections 12 and 13). */
import type { Caps } from './api.ts'
import { core, type Body, type IceServers } from './core.ts'
import type { LinkDriver } from './driver.ts'
import { ContrailError } from './error.ts'
import { noPath } from './network.ts'

const FILE_CHANNEL = 'contrail.file.1'
/** One message on the file channel, header included. */
const MESSAGE = 16_384
const HEADER = 5
const BUFFER = 1024 * 1024
/** How long a broken connection gets to mend itself before a new one is made. */
const MEND = 3000
const CHECK_EVERY = 1000
/** How long the first connection may take. A browser that is not allowed to try says nothing at all. */
const FIRST_LIMIT = 25_000

export type Prefer = 'sharp' | 'smooth'

interface Hooks {
  /** The connection cannot be made, or broke for good. */
  failed(error: ContrailError): void
  /** `relay` keeps this device's own addresses out of it, and tests TURN. */
  readonly policy: RTCIceTransportPolicy
}

/** How often in a row a browser may refuse its own offer. */
const REFUSALS = 3

/**
 * A certificate for a connection. Chromium sometimes makes its offer a moment before the connection has one of its own,
 * and then refuses it: "Fingerprint provided but no identity available".
 */
async function certificate(): Promise<RTCCertificate | null> {
  try {
    const kind: EcKeyGenParams = { name: 'ECDSA', namedCurve: 'P-256' }
    return await RTCPeerConnection.generateCertificate(kind)
  } catch {
    return null
  }
}

/** One cast's worth of peer connections: a new one takes over when the old one breaks. */
abstract class MediaLink {
  protected readonly driver: LinkDriver
  protected readonly sid: string
  readonly #hooks: Hooks
  readonly #stops: (() => void)[] = []
  #peer: RTCPeerConnection | undefined
  #generation = 0
  #answered = false
  #held: Body[] = []
  #ice: IceServers = { servers: [], ttl: 0, at: 0 }
  #certificate: RTCCertificate | null = null
  #offering = false
  #again = false
  #refusals = 0
  #timer: ReturnType<typeof setTimeout> | undefined
  #checks: ReturnType<typeof setInterval> | undefined
  #late: ReturnType<typeof setTimeout> | undefined
  #everUp = false
  #over = false

  constructor(driver: LinkDriver, sid: string, hooks: Hooks) {
    this.driver = driver
    this.sid = sid
    this.#hooks = hooks
    this.#stops.push(driver.on('rtc-ice', ({ body }) => this.#remoteCandidate(body)))
  }

  /** Puts tracks or channels on a fresh connection. */
  protected abstract fill(peer: RTCPeerConnection): Promise<void> | void
  /** Changes the answer before the browser reads it. */
  protected adjust(sdp: string): string {
    return sdp
  }
  protected check(_peer: RTCPeerConnection): void {}

  async start(ice: Promise<IceServers>): Promise<void> {
    [this.#ice, this.#certificate] = await Promise.all([ice, certificate()])
    await this.#offer()
    if (this.#over) return
    this.#checks = setInterval(() => this.#watch(), CHECK_EVERY)
    this.#late = setTimeout(() => this.#everUp || void this.#giveUp(), FIRST_LIMIT)
  }

  stop(): void {
    this.#over = true
    clearTimeout(this.#timer)
    clearTimeout(this.#late)
    clearInterval(this.#checks)
    for (const stop of this.#stops) stop()
    this.#peer?.close()
  }

  async #offer(): Promise<void> {
    if (this.#over) return
    // The last offer has to be answered first. Then this one goes out.
    if (this.#offering) {
      this.#again = true
      return
    }
    this.#offering = true
    this.#again = false
    this.#peer?.close()
    const generation = ++this.#generation
    this.#answered = false
    this.#held = []
    const peer = new RTCPeerConnection({
      bundlePolicy: 'max-bundle',
      iceServers: this.#ice.servers,
      iceTransportPolicy: this.#hooks.policy,
      ...(this.#certificate && { certificates: [this.#certificate] }),
    })
    this.#peer = peer
    try {
      await this.fill(peer)
      peer.onicecandidate = ({ candidate }) => {
        if (peer !== this.#peer) return
        this.driver.tell('rtc.ice', {
          sid: this.sid,
          gen: generation,
          candidate: candidate?.candidate ?? '',
          ...(candidate?.sdpMid != null && { mid: candidate.sdpMid }),
          ...(candidate?.sdpMLineIndex != null && { mline: candidate.sdpMLineIndex }),
        })
      }
      peer.onconnectionstatechange = () => peer === this.#peer && this.#changed(peer.connectionState)
      if (!(await this.#describe(peer))) return
      const answer = await this.driver.request('rtc.offer', { sid: this.sid, gen: generation, sdp: peer.localDescription!.sdp })
      if (peer !== this.#peer || this.#over) return
      await peer.setRemoteDescription({ type: 'answer', sdp: this.adjust(String(answer.body['sdp'])) })
      this.#answered = true
      for (const candidate of this.#held.splice(0)) this.#add(candidate)
    } catch (thrown) {
      if (peer === this.#peer && !this.#over) this.#fail(ContrailError.from(thrown))
    } finally {
      this.#offering = false
      if (this.#again) void this.#offer()
    }
  }

  /**
   * Has the browser make its offer and take it. False when another connection has to try: Chromium loses the certificate
   * now and then when a connection follows on another one. It does so less often when it is asked for the offer first.
   */
  async #describe(peer: RTCPeerConnection): Promise<boolean> {
    try {
      await peer.setLocalDescription(await peer.createOffer())
      this.#refusals = 0
      return true
    } catch (thrown) {
      if (peer !== this.#peer || this.#over || ++this.#refusals >= REFUSALS) throw thrown
      return !(this.#again = true)
    }
  }

  #remoteCandidate(body: Body): void {
    if (body['sid'] !== this.sid || body['gen'] !== this.#generation) return
    if (this.#answered) this.#add(body)
    else this.#held.push(body)
  }

  #add({ candidate, mid, mline }: Body): void {
    if (!candidate) return
    const init = { candidate: String(candidate), sdpMid: (mid as string | undefined) ?? null, sdpMLineIndex: (mline as number | undefined) ?? 0 }
    // One candidate that makes no sense to this browser is no reason to give up.
    this.#peer?.addIceCandidate(init).catch(() => {})
  }

  #changed(state: RTCPeerConnectionState): void {
    clearTimeout(this.#timer)
    if (state === 'connected') this.#everUp = true
    else if (state === 'disconnected') this.#timer = setTimeout(() => void this.renew(), MEND)
    else if (state === 'failed') {
      if (this.#everUp) void this.renew()
      else void this.#giveUp()
    }
  }

  async #giveUp(): Promise<void> {
    const error = await noPath(this.#peer)
    if (!this.#everUp) this.#fail(error)
  }

  /** Another connection for the same cast, with fresh credentials. */
  protected async renew(): Promise<void> {
    if (this.#over) return
    this.#ice = await this.driver.iceServers()
    await this.#offer()
  }

  #watch(): void {
    const peer = this.#peer
    if (!peer || peer.connectionState !== 'connected') return
    this.check(peer)
    const age = (performance.now() - this.#ice.at) / 1000
    if (this.#ice.ttl > 0 && age > this.#ice.ttl * 0.75) {
      this.#ice.at = performance.now() // Asked once, whatever the answer.
      void usesTurn(peer).then(relayed => (relayed ? this.renew() : undefined))
    }
  }

  #fail(error: ContrailError): void {
    if (this.#over) return
    this.stop()
    // A display that has gone without a word does not answer the offer of a new connection either.
    const broke = this.#everUp && (error.reason === 'no_path' || error.reason === 'timeout')
    this.#hooks.failed(broke ? new ContrailError('connection_lost', { message: error.message, cause: error }) : error)
  }
}

async function usesTurn(peer: RTCPeerConnection): Promise<boolean> {
  const stats = [...(await peer.getStats()).values()]
  const pair = stats.find(entry => entry.type === 'transport')?.selectedCandidatePairId
  const local = stats.find(entry => entry.id === pair)?.localCandidateId
  return stats.find(entry => entry.id === local)?.candidateType === 'relay'
}

// ------------------------------------------------------------------ mirrors

const CODECS: Readonly<Record<string, string>> = { h264: 'video/H264', h265: 'video/H265', vp8: 'video/VP8', vp9: 'video/VP9', av1: 'video/AV1' }
/** What a connection starts at. Browsers begin at 300 kbit/s, which makes the first seconds a blur. */
const START_KBPS = 6000
const TOP_KBPS = 20_000
const SOUND_KBPS = 192
/** On a slow connection. The browser sets aside for the sound all that it may take, and the picture gets the rest. */
const PLAIN_SOUND_KBPS = 64
/** What a connection has to carry, in kbit/s: with less than the first the sound is plain, with more than the second it is not. */
const SLOW_KBPS = [1000, 2000] as const
/** Seconds for which pictures may go into an encoder without anything coming out. */
const MUTE_LIMIT = 3
/** Codecs that this browser offers and then makes nothing of. Firefox does that with H.264 on some Linux desktops. */
const broken = new Set<string>()

export class MirrorLink extends MediaLink {
  readonly #stream: MediaStream
  readonly #caps: Caps
  readonly #prefer: Prefer
  #sender: RTCRtpSender | undefined
  #sound: RTCRtpSender | undefined
  #isPlain = false
  #size = ''
  #held = false
  /** For how long nothing has come out of the encoder, in checks. `null` once something has. */
  #mute: number | null = 0

  constructor(driver: LinkDriver, sid: string, hooks: Hooks, stream: MediaStream, caps: Caps, prefer: Prefer) {
    super(driver, sid, hooks)
    this.#stream = stream
    this.#caps = caps
    this.#prefer = prefer
  }

  protected async fill(peer: RTCPeerConnection): Promise<void> {
    const video = this.#stream.getVideoTracks()[0]
    if (!video) throw new ContrailError('screen_failed', { message: 'the stream has no picture' })
    if ('contentHint' in video) video.contentHint = this.#prefer === 'sharp' ? 'detail' : 'motion'
    const transceiver = peer.addTransceiver(this.#held ? 'video' : video, { direction: 'sendonly', streams: [this.#stream] })
    this.#sender = transceiver.sender
    this.#size = ''
    this.#mute = 0
    const codecs = await codecOrder(this.#caps.video ?? [])
    if (codecs.length) transceiver.setCodecPreferences?.(codecs)
    const audio = this.#stream.getAudioTracks()[0]
    this.#sound = audio && this.#caps.audio?.includes('opus') ? peer.addTransceiver(audio, { direction: 'sendonly', streams: [this.#stream] }).sender : undefined
    this.#isPlain = false
    await this.#fit()
  }

  /** The display keeps the last picture while the track is off the connection. */
  async hold(held: boolean): Promise<void> {
    this.#held = held
    await this.#sender?.replaceTrack(held ? null : (this.#stream.getVideoTracks()[0] ?? null))
    for (const track of this.#stream.getAudioTracks()) track.enabled = !held
  }

  protected override check(peer: RTCPeerConnection): void {
    // People resize the window they share, or pick another one.
    void this.#fit()
    if (this.#sound) void this.#divide(peer, this.#sound)
    if (this.#mute !== null && !this.#held) void this.#prove(peer)
  }

  /** Leaves most of a slow connection to the picture. */
  async #divide(peer: RTCPeerConnection, sound: RTCRtpSender): Promise<void> {
    const stats = [...(await peer.getStats()).values()]
    const pair = stats.find(({ type }) => type === 'transport')?.selectedCandidatePairId
    // Firefox does not say.
    const carries: number | undefined = stats.find(({ id }) => id === pair)?.availableOutgoingBitrate
    const [slow, fine] = SLOW_KBPS
    const isPlain = carries ? carries < (this.#isPlain ? fine : slow) * 1000 : this.#isPlain
    const parameters = sound.getParameters()
    const encoding = parameters.encodings?.[0]
    if (isPlain === this.#isPlain || !encoding || sound !== this.#sound) return
    this.#isPlain = isPlain
    encoding.maxBitrate = (isPlain ? PLAIN_SOUND_KBPS : SOUND_KBPS) * 1000
    await sound.setParameters(parameters).catch(() => {})
  }

  /** Makes sure that pictures are made, and tries the next codec when they are not. */
  async #prove(peer: RTCPeerConnection): Promise<void> {
    const stats = [...(await peer.getStats()).values()]
    const sent = stats.find(({ type, kind }) => type === 'outbound-rtp' && kind === 'video')
    if (sent?.framesEncoded > 0) this.#mute = null
    // A window in which nothing moves gives no pictures to encode.
    const given = stats.find(({ type, kind }) => type === 'media-source' && kind === 'video')?.frames
    if (this.#mute === null || !given || ++this.#mute < MUTE_LIMIT) return
    const codec = stats.find(({ id }) => id === sent?.codecId)?.mimeType?.toLowerCase()
    const name = Object.keys(CODECS).find(name => CODECS[name]!.toLowerCase() === codec)
    this.#mute = null
    if (!name || !this.#caps.video?.some(({ codec }) => codec !== name && !broken.has(codec))) return
    broken.add(name)
    await this.renew()
  }

  /** Keeps the picture within what the display can take. */
  async #fit(): Promise<void> {
    const { width = 0, height = 0 } = this.#stream.getVideoTracks()[0]?.getSettings() ?? {}
    const sender = this.#sender
    if (!sender || `${width}x${height}` === this.#size) return
    this.#size = `${width}x${height}`
    const limit = this.#caps.video?.find(({ codec }) => codec === 'h264') ?? { width: 1920, height: 1080, fps: 30 }
    const scale = Math.max(1, width / limit.width, height / limit.height)
    const parameters = sender.getParameters()
    const encoding = parameters.encodings?.[0]
    if (!encoding) return
    const pixels = (width * height) / scale ** 2 || 1920 * 1080
    encoding.scaleResolutionDownBy = scale
    encoding.maxFramerate = limit.fps
    encoding.maxBitrate = Math.round(Math.min(TOP_KBPS, Math.max(2500, pixels * 0.006)) * 1000)
    parameters.degradationPreference = this.#prefer === 'sharp' ? 'maintain-resolution' : 'maintain-framerate'
    await sender.setParameters(parameters).catch(() => {})
  }

  protected override adjust(sdp: string): string {
    return raiseBitrates(sdp)
  }
}

/** Codecs in the order to offer them: those that this machine encodes in hardware and
 * the display takes, then H.264, which every display takes, then the rest. */
async function codecOrder(taken: readonly { codec: string; width: number; height: number; fps: number }[]): Promise<RTCRtpCodec[]> {
  const all = globalThis.RTCRtpSender?.getCapabilities?.('video')?.codecs ?? []
  const of = (name: string) =>
    all.filter(({ mimeType, sdpFmtpLine = '' }) =>
      !broken.has(name) && mimeType.toLowerCase() === CODECS[name]?.toLowerCase() &&
      (name !== 'h264' || (/packetization-mode=1/.test(sdpFmtpLine) && /profile-level-id=42e0/i.test(sdpFmtpLine))))
  const ratings = await Promise.all(taken.filter(({ codec }) => of(codec).length).map(async cap => ({ codec: cap.codec, ...(await rate(cap)) })))
  const fast = ratings.filter(({ hardware, smooth }) => hardware && smooth).map(({ codec }) => codec)
  const rest = ratings.filter(({ smooth }) => smooth).map(({ codec }) => codec)
  const names = [...new Set([...fast, 'h264', ...rest])]
  const helpers = all.filter(({ mimeType }) => /\/(rtx|red|ulpfec|flexfec-03)$/i.test(mimeType))
  const chosen = names.flatMap(of)
  return chosen.length ? [...chosen, ...helpers] : []
}

async function rate({ codec, width, height, fps }: { codec: string; width: number; height: number; fps: number }) {
  try {
    const { smooth, powerEfficient } = await navigator.mediaCapabilities.encodingInfo({
      type: 'webrtc',
      video: { contentType: CODECS[codec]!, width: Math.min(width, 1920), height: Math.min(height, 1080), framerate: Math.min(fps, 30), bitrate: START_KBPS * 1000 },
    })
    return { smooth, hardware: powerEfficient }
  } catch {
    return { smooth: codec === 'vp8', hardware: false }
  }
}

/** Chrome reads its first bitrate from here, and Opus its quality. Others ignore what they do not know. */
export function raiseBitrates(sdp: string): string {
  const lines = sdp.split('\r\n')
  const payloads = (pattern: RegExp) => new Set(lines.flatMap(line => pattern.exec(line)?.[1] ?? []))
  const video = payloads(/^a=rtpmap:(\d+) (?:H264|H265|VP8|VP9|AV1)\//i)
  const opus = payloads(/^a=rtpmap:(\d+) opus\//i)
  const extra = (payload: string) =>
    video.has(payload) ? `x-google-start-bitrate=${START_KBPS};x-google-max-bitrate=${TOP_KBPS}` : opus.has(payload) ? `stereo=1;maxaveragebitrate=${SOUND_KBPS * 1000}` : ''
  const done = new Set<string>()
  const out = lines.map(line => {
    const payload = /^a=fmtp:(\d+) /.exec(line)?.[1]
    if (!payload || !extra(payload)) return line
    done.add(payload)
    return `${line};${extra(payload)}`
  })
  return out
    .flatMap(line => {
      const payload = /^a=rtpmap:(\d+) /.exec(line)?.[1]
      return payload && extra(payload) && !done.has(payload) ? [line, `a=fmtp:${payload} ${extra(payload)}`] : [line]
    })
    .join('\r\n')
}

// ------------------------------------------------------------------ files

export class FileLink extends MediaLink {
  readonly #files = new Map<number, Blob>()
  readonly #cancelled = new Set<number>()
  readonly #gone: () => void

  constructor(driver: LinkDriver, sid: string, hooks: Hooks, gone: () => void) {
    super(driver, sid, hooks)
    this.#gone = gone
  }

  /** The display may read this file from now on. */
  offer(id: number, file: Blob): void {
    this.#files.set(id, file)
  }

  protected fill(peer: RTCPeerConnection): void {
    const channel = peer.createDataChannel(FILE_CHANNEL, { ordered: true })
    channel.binaryType = 'arraybuffer'
    channel.bufferedAmountLowThreshold = BUFFER / 2
    channel.onmessage = ({ data }) => void this.#asked(channel, new Uint8Array(data as ArrayBuffer))
  }

  async #asked(channel: RTCDataChannel, bytes: Uint8Array): Promise<void> {
    const { op, id, file: name, off, len } = core.decode(bytes) as { op?: string; id: number; file?: number; off?: number; len?: number }
    if (op === 'cancel') this.#cancelled.add(id)
    if (op !== 'read' || off === undefined || len === undefined) return
    const file = this.#files.get(name ?? -1)
    if (!file) return this.#send(channel, id, 2, new TextEncoder().encode('no such file'))
    try {
      for (let at = off; at < Math.min(off + len, file.size); at += MESSAGE - HEADER) {
        if (this.#cancelled.delete(id) || channel.readyState !== 'open') return
        if (channel.bufferedAmount > BUFFER - MESSAGE) await drained(channel)
        const end = Math.min(at + MESSAGE - HEADER, off + len, file.size)
        this.#send(channel, id, 0, new Uint8Array(await file.slice(at, end).arrayBuffer()))
      }
      this.#send(channel, id, 1)
    } catch {
      this.#send(channel, id, 2, new TextEncoder().encode('the file cannot be read any more'))
      this.#gone()
    }
  }

  #send(channel: RTCDataChannel, id: number, kind: 0 | 1 | 2, data: Uint8Array = new Uint8Array()): void {
    if (channel.readyState !== 'open') return
    const message = new Uint8Array(HEADER + data.length)
    new DataView(message.buffer).setUint32(0, id)
    message[4] = kind
    message.set(data, HEADER)
    channel.send(message)
  }
}

function drained(channel: RTCDataChannel): Promise<void> {
  return new Promise(resolve => {
    const done = () => {
      channel.removeEventListener('bufferedamountlow', done)
      channel.removeEventListener('close', done)
      resolve()
    }
    channel.addEventListener('bufferedamountlow', done)
    channel.addEventListener('close', done)
  })
}
