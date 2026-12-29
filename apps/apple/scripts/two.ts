/**
 * Two apps at one display: what the one does there, the other sees and can change.
 *
 *   bun apps/apple/scripts/two.ts <port of the one> <port of the other> <the display> <films>
 */
import { onPort, reach, type State, until } from './puppet.ts'

const [first, second, there, films] = process.argv.slice(2)
const [one, other, display] = [await onPort(Number(first)), await onPort(Number(second)), await reach(there!)]
interface Seen extends State { position?: number; volume?: number; owner?: string; mine?: string }
const looks = async (app: typeof one) => await app.tell('state') as Seen

try {
  for (const app of [one, other]) {
    await app.tell('leave')
    const link = await until('a code', async () => (await display.tell('state')).link)
    void app.tell(`open ${link}`).catch(() => {})
    // One that the display knows from before is not asked about.
    await until('the answer', async () => {
      if ((await display.tell('state')).question) await display.tell('allow').catch(() => {})
      return /accepted/.test((await looks(app)).approval ?? '')
    })
    await until('the question to go', async () => !(await display.tell('state')).question)
  }
  await one.tell(`play ${films}/film.mp4`)
  await until('the other to see the film', async () => { const { status, owner, mine } = await looks(other); return status === 'playing' && owner && !mine }, 45)
  await other.tell('pause')
  await until('the one to see the pause', async () => (await looks(one)).status === 'paused')
  await other.tell('seek 30000')
  await until('the one to see the new place', async () => { const { position = 0 } = await looks(one); return position > 27_000 && position < 33_000 })
  await other.tell('volume 45')
  await until('the one to see the volume', async () => (await looks(one)).volume === 45)
  await one.tell('resume')
  await until('the other to see it go on', async () => (await looks(other)).status === 'playing')
  await other.tell('stop')
  await until('the one to see the end', async () => { const { mine, owner } = await looks(one); return !mine && !owner })
  for (const app of [one, other]) await app.tell('leave')
  console.log('pass    two at one display see the same')
  process.exit(0)
} catch (error) {
  const say = async (app: typeof one) => JSON.stringify(await app.tell('state').catch(() => null))
  console.log(`FAIL    two at one display: ${(error as Error).message}\n  the one: ${await say(one)}\n  the other: ${await say(other)}\n  the display: ${await say(display)}`)
  process.exit(1)
}
