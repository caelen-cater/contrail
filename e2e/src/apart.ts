/**
 * One cast between two computers on different networks, over a relay that both can reach.
 *
 *   bun src/apart.ts display https://contrail.sh link.txt     writes the display's link, waits for a cast and measures it
 *   bun src/apart.ts person "$(cat link.txt)" [relay]         opens the link and shares for half a minute.
 *                                                             With `relay`, only through a TURN server
 *
 * Some networks, such as many of GitHub's, give a device another port for every address it talks to. Such a one
 * cannot meet most others without a TURN server. So when there is no way without one, this says what kind of network
 * it is on, and ends with 77, which is neither a success nor a failure.
 */
import { createSocket } from 'node:dgram'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { Person, startBrowser } from './browser.ts'
import { measure, readFrames } from './frames.ts'
import { NotRun, until, World } from './world.ts'

const [, , who, first, second] = process.argv
if (!first || (who !== 'display' && who !== 'person')) throw new Error('See the top of this file')
const FIVE_MINUTES = 300_000

/** The address and port that a STUN server sees for one socket of ours. */
function addressSeenBy(host: string, port: number, socket: ReturnType<typeof createSocket>): Promise<string> {
  return new Promise((resolve, reject) => {
    const id = randomBytes(12)
    const timer = setTimeout(() => reject(new Error(`${host} does not answer`)), 5000)
    socket.on('message', answer => {
      if (!answer.subarray(8, 20).equals(id)) return
      for (let at = 20; at + 4 <= answer.length; at += 4 + ((answer.readUInt16BE(at + 2) + 3) & ~3)) {
        // XOR-MAPPED-ADDRESS of RFC 8489.
        if (answer.readUInt16BE(at) !== 0x0020) continue
        clearTimeout(timer)
        const address = [0x21, 0x12, 0xa4, 0x42].map((mask, i) => answer[at + 8 + i]! ^ mask)
        resolve(`${address.join('.')}:${answer.readUInt16BE(at + 6) ^ 0x2112}`)
      }
    })
    socket.send(Buffer.concat([Buffer.from([0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42]), id]), port, host)
  })
}

/** Why there may be no way to this computer. */
async function kindOfNetwork(): Promise<string> {
  const socket = createSocket('udp4')
  try {
    const seen = [await addressSeenBy('stun.cloudflare.com', 3478, socket), await addressSeenBy('stun.l.google.com', 19302, socket)]
    const same = seen[0] === seen[1]
    return `two STUN servers see this computer as ${seen.join(' and as ')}, so it is ${same ? 'easy' : 'hard'} to reach`
  } catch (error) {
    return (error as Error).message
  } finally {
    socket.close()
  }
}

async function display(relay: string, file: string): Promise<void> {
  const world = new World()
  try {
    const mine = () => Promise.reject(new Error('this relay was not started here'))
    const receiver = await world.receiver('Elsewhere', { origin: relay, host: relay, start: mine, stop: mine }, '[policy]\napproval = "open"\n')
    writeFileSync(file, (await until('a link', async () => (await receiver.status()).pairing.url)).replace(/&a=[^&#]*/g, ''))
    const { cast } = await receiver.waitFor('the picture', ({ cast }) => cast.state === 'playing' || cast.state === 'error', FIVE_MINUTES)
    if (cast.state === 'error' && cast.error?.code === 'rtc_failed') throw new NotRun(`there is no way between the two without a TURN server: ${await kindOfNetwork()}`)
    if (cast.state === 'error') throw new Error(`the cast failed: ${cast.error?.message}`)
    await Bun.sleep(20_000)
    const seen = measure(readFrames(receiver.frames))
    console.log(`${seen.width}x${seen.height} at ${seen.fps} fps. From drawn to decoded, by the clocks of two computers: ${seen.median} ms, 95 %: ${seen.p95} ms. ${seen.unreadable} of ${seen.frames} pictures were damaged`)
    if (seen.frames < 200 || seen.unreadable > seen.frames * 0.05) throw new Error('that is not a good picture')
  } catch (error) {
    if (process.env['GST_DEBUG']) console.log(world.logs(3000))
    else if (!(error instanceof NotRun)) console.log(world.logs(60))
    throw error
  } finally {
    await world.close(false)
  }
}

async function person(link: string, only?: string): Promise<void> {
  const browser = await startBrowser()
  const ana = await Person.arrive(browser)
  await ana.openPattern()
  await ana.page.goto(only === 'relay' ? link.replace('#', '&ice=relay#') : link)
  await ana.click('Share this screen')
  // What each side offered, for a cast that finds no path. The addresses are those of two test computers.
  let offered: string[] = []
  const path = async () => {
    const seen = await ana.page.evaluate(async () => {
      const peer = (window as unknown as { connections: RTCPeerConnection[] }).connections.at(-1)
      const stats = [...((await peer?.getStats())?.values() ?? [])]
      const pair = stats.find(entry => entry.id === stats.find(({ type }) => type === 'transport')?.selectedCandidatePairId)
      const kind = (id: string) => stats.find(entry => entry.id === id)?.candidateType as string
      return {
        pair: pair && { from: kind(pair.localCandidateId), to: kind(pair.remoteCandidateId), milliseconds: Math.round(pair.currentRoundTripTime * 1000) },
        offered: stats
          .filter(({ type }) => type === 'local-candidate' || type === 'remote-candidate')
          .map(({ type, candidateType, protocol, address, port }) => `${type}: ${candidateType} ${protocol} ${address ?? 'hidden'} ${port}`),
      }
    })
    if (seen.offered.length > 0) offered = seen.offered
    return seen.pair
  }
  try {
    const found = await until('a path between the two', path, 40_000)
    await Bun.sleep(5000)
    console.log(`Connected from a ${found.from} address to a ${found.to} address. The way there and back takes ${(await path())?.milliseconds} ms`)
    await Bun.sleep(25_000)
  } catch (error) {
    console.log(offered.join('\n') || 'Nobody offered an address')
    if (only !== 'relay' && /apart/.test(await ana.title())) throw new NotRun(`there is no way between the two without a TURN server: ${await kindOfNetwork()}`)
    throw new Error(`${(error as Error).message}. The page says: ${await ana.title()}. ${await ana.page.locator('.is-problem:visible').allInnerTexts()}`)
  } finally {
    await browser.close()
  }
}

try {
  await (who === 'display' ? display(first, second ?? 'link.txt') : person(first, second))
} catch (error) {
  if (!(error instanceof NotRun)) throw error
  console.log(`${process.env['GITHUB_ACTIONS'] ? '::warning::' : ''}Not run: ${error.message}`)
  process.exit(77)
}
process.exit(0)
