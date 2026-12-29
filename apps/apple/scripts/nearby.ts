/**
 * A code of a display without a site: the app has to find the display on the network, and goes straight there.
 *
 *   bun apps/apple/scripts/nearby.ts <port of the sender> <port of the display> <films>
 */
import { onPort, type State, until } from './puppet.ts'

const [from, to, films] = process.argv.slice(2)
const [sender, display] = [await onPort(Number(from)), await onPort(Number(to))]
interface Known extends State { name?: string; code?: string; nearby?: { name: string; addresses: string[] }[]; cast?: { state: string } }
const look = () => display.tell('state') as Promise<Known>

try {
  const { name } = await look()
  await sender.tell('leave')
  // A Mac looks around once somebody has opened its panel.
  await sender.tell('looking').catch(() => {})
  const found = await until('the display to be found', async () => (await sender.tell('state') as Known).nearby?.find(one => one.name === name && one.addresses.length), 60)
  console.log(`found   ${found.name} at ${found.addresses.length} address${found.addresses.length === 1 ? '' : 'es'}`)
  const code = await until('a code', async () => (await look()).code)
  void sender.tell(`code ${code}`).catch(() => {})
  await until('the question', async () => (await look()).question)
  await display.tell('allow')
  await until('the answer', async () => /accepted/.test((await sender.tell('state')).approval ?? ''))
  await sender.tell(`play ${films}/film.mp4`)
  await until('the film', async () => (await look()).cast?.state === 'playing', 45)
  await sender.tell('stop')
  console.log('pass    a code of a display without a site')
  process.exit(0)
} catch (error) {
  console.log(`FAIL    a display without a site: ${(error as Error).message}\n  the display: ${JSON.stringify(await look().catch(() => null))}\n  the sender: ${JSON.stringify(await sender.tell('looking').catch(() => null))}`)
  process.exit(1)
}
