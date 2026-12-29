/** A poor network between a page and a display. It is a program that passes the packets on, so it takes no root. */
import { createSocket, type Socket } from 'node:dgram'
import type { Page } from 'playwright'

export interface Poor {
  /** The part of all packets that is lost, both ways. */
  loss?: number
  /** Kilobits a second from the page to the display. */
  rate?: number
  /** Which packets are lost. The same number loses the same ones. */
  seed?: number
}

/** How many milliseconds of video wait in front of a slow link before it drops them. */
const QUEUE = 600

/**
 * Has the media of every connection that the page makes from now on go this way. Call it before the page is opened.
 * What it gives back ends it, and `cut` lets nothing more through on the ways there are, as when a phone leaves its Wi-Fi.
 */
export async function throughPoorNetwork(page: Page, { loss = 0, rate = 0, seed = 1 }: Poor): Promise<(() => void) & { cut(): void }> {
  const sockets: Socket[] = []
  const alive = new Set<Socket>()
  let isOver = false
  const isLost = () => {
    seed = (seed * 48271) % 0x7fffffff
    return seed / 0x7fffffff < loss
  }
  let free = 0
  const wait = (bytes: number): number | null => {
    if (!rate) return 0
    const now = performance.now()
    const start = Math.max(now, free)
    if (start - now > QUEUE) return null
    free = start + (bytes * 8) / rate
    return free - now
  }
  const open = () => {
    const socket = createSocket('udp4')
    sockets.push(socket)
    // Whoever has gone in the meantime does not matter here.
    return socket.on('error', () => {})
  }
  /** Gives the port that leads to this one of the display. */
  await page.exposeFunction('acrossPoorNetwork', async (address: string, port: number): Promise<number> => {
    const front = open()
    alive.add(front)
    const backs = new Map<string, Socket>()
    front.on('message', (packet, from) => {
      const name = `${from.address}:${from.port}`
      let back = backs.get(name)
      if (!back) {
        backs.set(name, (back = open()))
        back.on('message', answer => isLost() || !alive.has(front) || front.send(answer, from.port, from.address))
      }
      const time = isLost() || !alive.has(front) ? null : wait(packet.length)
      // What is still on its way when the test ends has nowhere to go.
      if (time !== null) setTimeout(() => isOver || back.send(packet, port, address), time)
    })
    await new Promise<void>(done => front.bind(0, done))
    return front.address().port
  })
  await page.addInitScript(() => {
    const across = (window as unknown as { acrossPoorNetwork: (address: string, port: number) => Promise<number> }).acrossPoorNetwork
    const { prototype } = RTCPeerConnection
    const add = prototype.addIceCandidate
    prototype.addIceCandidate = async function (this: RTCPeerConnection, given?: RTCIceCandidateInit | null) {
      const words = given?.candidate?.split(' ') ?? []
      const [, , protocol, , address = '', port, , kind] = words
      if (protocol?.toLowerCase() !== 'udp' || kind !== 'host' || !/^[\d.]+$/.test(address)) return
      words[5] = String(await across(address, Number(port)))
      await (add as (candidate: RTCIceCandidateInit) => Promise<void>).call(this, { ...given, candidate: words.join(' ') })
    }
    // The display must not find a way of its own.
    Object.defineProperty(prototype, 'onicecandidate', {
      set(this: RTCPeerConnection, heard: (event: RTCPeerConnectionIceEvent) => void) {
        this.addEventListener('icecandidate', event => event.candidate || heard(event))
      },
    })
    const local = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(prototype), 'localDescription')!.get!
    Object.defineProperty(prototype, 'localDescription', {
      get(this: RTCPeerConnection) {
        const { type, sdp } = local.call(this) as RTCSessionDescription
        return { type, sdp: sdp.replace(/^a=candidate.*\r\n/gm, '') }
      },
    })
  })
  const end = () => {
    isOver = true
    for (const socket of sockets) socket.close()
  }
  return Object.assign(end, { cut: () => alive.clear() })
}
