/**
 * One cast between two computers on different networks, over a relay that both can reach.
 *
 *   bun src/apart.ts display https://contrail.sh link.txt     writes the display's link, waits for a cast and measures it
 *   bun src/apart.ts person "$(cat link.txt)" [relay]         opens the link and shares for half a minute.
 *                                                             With `relay`, only through a TURN server
 */
import { writeFileSync } from 'node:fs'
import { Person, startBrowser } from './browser.ts'
import { measure, readFrames } from './frames.ts'
import { until, World } from './world.ts'

const [, , who, first, second] = process.argv
if (!first || (who !== 'display' && who !== 'person')) throw new Error('See the top of this file')
const FIVE_MINUTES = 300_000

async function display(relay: string, file: string): Promise<void> {
  const world = new World()
  try {
    const mine = () => Promise.reject(new Error('this relay was not started here'))
    const receiver = await world.receiver('Elsewhere', { origin: relay, host: relay, start: mine, stop: mine }, '[policy]\napproval = "open"\n')
    writeFileSync(file, (await until('a link', async () => (await receiver.status()).pairing.url)).replace(/&a=[^&#]*/g, ''))
    await receiver.waitFor('the picture', ({ cast }) => cast.state === 'playing', FIVE_MINUTES)
    await Bun.sleep(20_000)
    const seen = measure(readFrames(receiver.frames))
    console.log(`${seen.width}x${seen.height} at ${seen.fps} fps. From drawn to decoded, by the clocks of two computers: ${seen.median} ms, 95 %: ${seen.p95} ms. ${seen.unreadable} of ${seen.frames} pictures were damaged`)
    if (seen.frames < 200 || seen.unreadable > seen.frames * 0.05) throw new Error('that is not a good picture')
  } catch (error) {
    console.log(world.logs(60))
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
  const path = () =>
    ana.page.evaluate(async () => {
      const peer = (window as unknown as { connections: RTCPeerConnection[] }).connections.at(-1)
      const stats = [...((await peer?.getStats())?.values() ?? [])]
      const pair = stats.find(entry => entry.id === stats.find(({ type }) => type === 'transport')?.selectedCandidatePairId)
      const kind = (id: string) => stats.find(entry => entry.id === id)?.candidateType as string
      return pair && { from: kind(pair.localCandidateId), to: kind(pair.remoteCandidateId), milliseconds: Math.round(pair.currentRoundTripTime * 1000) }
    })
  try {
    const found = await until('a path between the two', path, 40_000)
    console.log(`Connected from a ${found.from} address to a ${found.to} address`)
    await Bun.sleep(30_000)
    console.log(`The way there and back takes ${(await path())?.milliseconds} ms`)
  } catch (error) {
    throw new Error(`${(error as Error).message}. The page says: ${await ana.title()}. ${await ana.page.locator('.is-problem:visible').allInnerTexts()}`)
  } finally {
    await browser.close()
  }
}

await (who === 'display' ? display(first, second ?? 'link.txt') : person(first, second))
process.exit(0)
