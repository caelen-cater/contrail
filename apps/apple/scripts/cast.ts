/**
 * Casts everything there is from one app to another and looks at both ends.
 *
 *   bun apps/apple/scripts/cast.ts <port of the sender> <port of the display> <films> -- <a command that takes a picture of the display and is given its name>
 */
import { spawn } from 'bun'
import { onPort, type State, until } from './puppet.ts'

const [from, to, films, , ...camera] = process.argv.slice(2)
const [sender, display] = [await onPort(Number(from)), await onPort(Number(to))]
interface Shown extends State { phase?: string; video?: boolean; cast?: { state: string; position: number; by: string } }
const look = () => display.tell('state') as Promise<Shown>
/** The system's own camera has been seen to hang, and a test must not wait for it. */
const picture = async (name: string) => {
  const run = spawn([...camera, name], { stdout: 'ignore', stderr: 'ignore', timeout: 20_000, killSignal: 'SIGKILL' })
  if (await run.exited) console.log(`      no picture of ${name}: ${run.signalCode ?? run.exitCode}`)
}

let failed = 0
async function step(name: string, work: () => Promise<unknown>): Promise<void> {
  const began = performance.now()
  try {
    await work()
    console.log(`pass  ${name}  ${Math.round(performance.now() - began)} ms`)
  } catch (error) {
    failed++
    console.log(`FAIL  ${name}\n      ${(error as Error).message}\n      the display: ${JSON.stringify(await look().catch(() => null))}\n      the sender: ${JSON.stringify(await sender.tell('state').catch(() => null))}`)
    await picture(`failed-${name.replace(/\W+/g, '-')}`)
  }
}
const live = (state = 'playing') => until(`the display to be ${state}`, async () => { const { phase, video, cast } = await look(); return phase === 'live' && video && cast?.state === state }, 45)
const moves = async () => {
  const before = (await look()).cast!.position
  await Bun.sleep(2500)
  const after = (await look()).cast!.position
  if (after <= before) throw new Error(`it stands still at ${after}`)
}

await step('somebody new is let in', async () => {
  const link = await until('the display to have a code', async () => (await look()).link)
  void sender.tell(`open ${link}`).catch(() => {})
  await until('the question', async () => (await look()).question)
  await Bun.sleep(1200)
  await picture('question')
  await display.tell('allow')
  await until('the answer', async () => /accepted/.test((await sender.tell('state')).approval ?? ''))
})
await step('an MP4 plays', async () => { void sender.tell(`play ${films}/film.mp4`).catch(() => {}); await live(); await moves(); await picture('film') })
await step('it is paused, moved and resumed', async () => {
  await sender.tell('pause'); await live('paused')
  await sender.tell('seek 30000'); await until('the new place', async () => { const { position } = (await look()).cast!; return position > 27_000 && position < 33_000 })
  await sender.tell('resume'); await live(); await moves()
})
await step('its volume changes', async () => { await sender.tell('volume 35'); await sender.tell('volume 80') })
await step('a stream plays', async () => { await sender.tell(`play ${films}/hls/index.m3u8`); await live(); await moves(); await picture('stream') })
await step('a picture is shown', async () => { await sender.tell(`play ${films}/plan.png`); await live(); await Bun.sleep(500); await picture('picture') })
await step('what is not there is said', async () => { await sender.tell(`play ${films}/missing.mp4`); await until('the notice', async () => (await look()).notice, 45); await Bun.sleep(600); await picture('notice') })
await step('a file of this computer plays', async () => { await sender.tell(`file ${films}/film.mp4`); await live(); await moves(); await picture('file') })
await step('the file goes on when its connection is replaced', async () => {
  await sender.tell('seek 5000'); await live()
  await sender.tell('reconnect'); await Bun.sleep(300)
  await sender.tell('seek 42000'); await until('the new place', async () => { const { cast, notice } = await look(); if (notice) throw new Error(String(notice)); return cast!.position > 41_000 }, 45)
  await live(); await moves()
})
await step('a mirror shows', async () => { void sender.tell('mirror').catch(() => {}); await until('the mirror', async () => { const { phase, video, cast } = await look(); return phase === 'live' && video && cast?.state === 'playing' && /mirror/.test(String((await sender.tell('state')).mine)) }, 45); await Bun.sleep(2500); await picture('mirror') })
await step('its sound comes too', async () => {
  // Whether it is loud is known where it goes in. A machine without a loudspeaker counts packets and no more.
  const all = await until('the sound', async () => {
    const [out, inn] = [(await sender.tell('count')).counts, (await display.tell('count')).counts] as Record<string, number>[]
    return (out?.['media-source.totalAudioEnergy'] ?? 0) > 0.001 && (inn?.['inbound-rtp.packetsReceived'] ?? 0) > 50 && { ...out, ...inn }
  }, 20)
  console.log(`      ${JSON.stringify(all)}`)
})
await step('the mirror goes on when its connection is replaced', async () => { await sender.tell('reconnect'); await Bun.sleep(4000); await live(); if (!/mirror/.test(String((await sender.tell('state')).mine))) throw new Error('the sender has given up') })
await step('the code comes over it', async () => { await display.tell('input'); await Bun.sleep(700); await picture('mirror-code') })
await step('it ends', async () => { await sender.tell('stop'); await until('home', async () => { const { phase, cast } = await look(); return phase === 'home' && !cast }); await Bun.sleep(1500); await picture('home-again') })
console.log(failed ? `${failed} failed` : 'all of it worked')
process.exit(failed ? 1 : 0)
