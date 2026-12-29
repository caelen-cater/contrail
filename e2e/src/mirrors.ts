/** Mirrors over poor networks. */
import type { Browser } from 'playwright'
import { Person } from './browser.ts'
import { readFrames } from './frames.ts'
import { type Poor, throughPoorNetwork } from './poor.ts'
import { type Relay, until, type World } from './world.ts'

/** Ten seconds of a mirror over a poor network, from when the first picture is there. */
export async function throughPoor({ world, relay, browser }: { world: World; relay: Relay; browser: Browser }, network: Poor) {
  const receiver = await world.receiver('Cabin', relay, '[policy]\napproval = "open"\n')
  const sam = await Person.arrive(browser)
  const end = await throughPoorNetwork(sam.page, network)
  try {
    await sam.openPattern({ busy: true })
    await sam.scan(receiver)
    await sam.click('Share this screen')
    await until('the first picture', () => readFrames(receiver.frames).length > 0)
    await Bun.sleep(10_000)
    const [given, whole] = await sam.page.evaluate(async () => {
      const { connections } = window as unknown as { connections: RTCPeerConnection[] }
      const stats = [...(await connections.at(-1)!.getStats()).values()]
      const sent = stats.find(({ type, kind }) => type === 'outbound-rtp' && kind === 'video')
      return [sent.framesSent, sent.keyFramesEncoded] as [number, number]
    })
    const shown = readFrames(receiver.frames)
    // Until now, so that one that has stopped is seen as well.
    const times = [...shown.map(({ at }) => at / 1000), Date.now()]
    const pauses = times.slice(1).map((at, before) => at - times[before]!)
    return { given, whole, frames: shown.length, longest: Math.round(Math.max(...pauses)) }
  } finally {
    end()
  }
}
