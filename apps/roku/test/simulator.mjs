// Runs the whole channel in brs-engine's simulator: SceneGraph on one thread and each Task on its own, with real
// sockets. Two things are stand-ins: the simulator itself, which is not a Roku and draws text and pictures
// with other code, and the player, because no video is decoded here. It goes through the states that the
// simulator's own player goes through, for a film as long as the test says.
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { brs, channelFolder, defaults } from './host.mjs'

const require = createRequire(import.meta.url)
const { createCanvas } = createRequire(require.resolve('brs-node'))('canvas')
const { DataType, MediaEvent } = brs

const KEYS = { back: 0, up: 2, down: 3, left: 4, right: 5, OK: 6, options: 10, play: 13 }
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export class Simulator {
  prints = []
  problems = []
  frame = null
  /** What the player was told, and what it does: see play(). */
  media = []
  events = []
  film = { seconds: 0, at: 0, state: 'none' }

  /** registry: { settings: { name }, receiver: {...} }. device: what roDeviceInfo should say. */
  async start({ registry = {}, device = {}, deepLink = {}, folder = channelFolder } = {}) {
    const length = brs.DataBufferIndex + brs.DataBufferSize
    this.shared = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT * length)
    this.array = new Int32Array(this.shared).fill(-1)
    const entries = Object.entries(registry).flatMap(([section, values]) => Object.entries(values).map(([key, value]) => [`dev.${section}.${key}`, value]))
    const payload = await brs.createPayloadFromFiles(
      [],
      {
        ...defaults,
        displayMode: '1080p',
        clockFormat: '24h',
        localIps: ['eth1,127.0.0.1'],
        connectionInfo: { type: 'WiredConnection', name: 'eth1', ip: '127.0.0.1' },
        ...device,
        registry: new Map(entries),
        assets: readFileSync(require.resolve('brs-node/assets/common.zip')).buffer,
        extensions: new Map([[brs.SupportedExtension.SceneGraph, 'brs-sg.node.js']]),
      },
      new Map(Object.entries(deepLink)),
      folder,
    )
    payload.extensions = [brs.SupportedExtension.SceneGraph]
    // Otherwise a second start in the same process finds what the first one kept.
    payload.device.registryBuffer = undefined
    brs.subscribeHost('simulator', (event, data) => this.heard(event, data))
    this.over = brs.executeApp(payload, { sharedBuffer: this.shared }).then((result) => (this.exit = result.exitReason))
    this.player = setInterval(() => this.play(), 100)
    return this
  }

  heard(event, data) {
    if (event === 'frame') this.frame = data
    else if (event === 'registry') this.registry = data.current
    else if (event === 'message' && typeof data === 'string') {
      const [kind] = data.split(',', 1)
      const text = data.slice(kind.length + 1)
      if (kind === 'print') this.prints.push(text.trimEnd())
      else if (kind === 'error' || kind === 'warning') this.problems.push(text)
      else if (kind === 'video') this.order(text)
    } else if (event === 'error' || event === 'stderr') this.problems.push(String(data))
    if (process.env.VERBOSE && event !== 'frame' && event !== 'graphics') console.error(event, typeof data === 'string' ? data.slice(0, 300) : '')
  }

  order(text) {
    this.media.push(text)
    const [what, value] = text.split(',')
    const film = this.film
    if (what === 'play') Object.assign(film, { state: 'starting', at: film.from ?? 0 })
    else if (what === 'pause') this.become('paused', MediaEvent.Paused)
    else if (what === 'resume') this.become('playing', MediaEvent.Resumed)
    else if (what === 'stop') this.become('none', MediaEvent.Partial)
    else if (what === 'seek') this.move(Number(value) / 1000)
  }

  become(state, event) {
    if (this.film.state === 'none') return
    this.film.state = state
    this.events.push(event)
    this.publish()
  }

  /** There is room for one event at a time, and one that is not taken yet must not be written over. */
  publish() {
    if (this.events.length && Atomics.load(this.array, DataType.VDO) < 0) Atomics.store(this.array, DataType.VDO, this.events.shift())
  }

  move(seconds) {
    this.film.at = seconds
    Atomics.store(this.array, DataType.VPS, Math.floor(seconds))
  }

  play() {
    const film = this.film
    this.publish()
    if (film.state === 'starting') {
      Atomics.store(this.array, DataType.VDR, film.seconds)
      this.move(film.at)
      this.become('playing', MediaEvent.StartStream)
    } else if (film.state === 'playing') {
      this.move(film.at + 0.1)
      if (film.seconds && film.at >= film.seconds) this.become('none', MediaEvent.Finished)
    }
  }

  async press(key) {
    // One at a time: a key that is written while the simulator moves up the ones before it can be lost.
    const taken = () => this.until(() => Atomics.load(this.array, DataType.KEY) < 0, 'The end of the last key')
    for (const mod of [0, 100]) {
      await taken()
      Atomics.store(this.array, DataType.RID, 10)
      Atomics.store(this.array, DataType.MOD, mod)
      Atomics.store(this.array, DataType.KEY, KEYS[key] + mod)
      await wait(120)
      await taken()
    }
  }

  /** What someone on the network sends to the running channel: http://<roku>:8060/input?... */
  input(values) {
    const text = JSON.stringify(values)
    for (let i = 0; i <= text.length; i++) Atomics.store(this.array, brs.DataBufferIndex + i, text.charCodeAt(i) || 0)
    Atomics.store(this.array, DataType.BUF, brs.BufferType.INPUT)
  }

  async until(fits, what, ms = 20_000) {
    for (let waited = 0; waited < ms; waited += 50) {
      const found = fits(this)
      if (found) return found
      if (this.exit) break
      await wait(50)
    }
    if (process.env.SHOTS && this.frame) await this.shoot(`${process.env.SHOTS}/failed-${Date.now()}.png`)
    throw new Error(`${what} did not happen. ${this.exit ? `The channel ended: ${this.exit}. ` : ''}Its last words:\n${[...this.prints.slice(-10), ...this.problems.slice(-10)].join('\n')}`)
  }

  /** What is on the screen, as a PNG file. */
  async shoot(path) {
    const canvas = createCanvas(this.frame.width, this.frame.height)
    canvas.getContext('2d').putImageData(this.frame, 0, 0)
    await writeFile(path, canvas.toBuffer('image/png'))
  }

  async stop() {
    clearInterval(this.player)
    await brs.terminateApp()
    await this.over
    brs.unsubscribeHost('simulator')
  }
}
