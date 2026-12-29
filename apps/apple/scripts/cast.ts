/**
 * Casts everything there is from one app to another and looks at both ends.
 *
 *   bun apps/apple/scripts/cast.ts <port of the sender> <the display> <films> -- <a command that takes a picture of the display and is given its name>
 *
 * The display is the port of an app, or the address and the key of a receiver for Linux (`puppet.ts`).
 */
import { spawn } from 'bun'
import { onPort, reach, type State, until } from './puppet.ts'

const [from, to, films, , ...camera] = process.argv.slice(2)
const [sender, display] = [await onPort(Number(from)), await reach(to!)], isLinux = to!.startsWith('http')
interface Shown extends State { phase?: string; video?: boolean; cast?: { state: string; position: number; picture: boolean; by: string } }
const look = () => display.tell('state') as Promise<Shown>
/** The system's own camera has been seen to hang, and a test must not wait for it. */
const picture = async (name: string) => {
  const run = spawn([...camera, name], { stdout: 'ignore', stderr: 'ignore', timeout: 20_000, killSignal: 'SIGKILL' })
  if (await run.exited) console.log(`      no picture of ${name}: ${run.signalCode ?? run.exitCode}`)
}

let failed = 0
/** Some of the steps only, for somebody who wants to look at one thing again. The first lets the sender in. */
const only = process.env['ONLY'] ? new RegExp(process.env['ONLY']) : undefined
/** With `again`, what to do before a second try. A Mac that has a Linux and a simulator inside of it is short of breath at times. */
async function step(name: string, work: () => Promise<unknown>, again?: () => Promise<unknown>): Promise<void> {
  if (only && !only.test(name)) return
  const began = performance.now()
  try {
    await work().catch(async error => {
      if (!again) throw error
      console.log(`      ${name}: ${(error as Error).message}. The sender: ${JSON.stringify(await sender.tell('state').catch(() => null))}. Once more`)
      await again()
      await work()
    })
    console.log(`pass  ${name}  ${Math.round(performance.now() - began)} ms`)
  } catch (error) {
    failed++
    console.log(`FAIL  ${name}\n      ${(error as Error).message}\n      the display: ${JSON.stringify(await look().catch(() => null))}\n      the sender: ${JSON.stringify(await sender.tell('state').catch(() => null))}`)
    await picture(`failed-${name.replace(/\W+/g, '-')}`)
  }
}
/** Seconds. A Mac that has a Linux and a simulator inside of it is slow at times. */
const patience = isLinux ? 120 : 45
const live = (state = 'playing') => until(`the display to be ${state}`, async () => { const { phase, video, cast } = await look(); return phase === 'live' && video && cast?.state === state }, patience)
const moves = async () => {
  // A display on Linux says where it is every few seconds only, and for a moment it may still speak of what was on before.
  const before = (await look()).cast!.position
  await until(`it to move on from ${before}`, async () => ((await look()).cast?.position ?? 0) > before + 1000, isLinux ? patience : 15)
}

await step('somebody new is let in', async () => {
  const link = await until('the display to have a code', async () => (await look()).link)
  let asked: string | undefined
  // Whoever reads that there is no connection tries again, and a computer that is busy needs that at times.
  for (let tries = 1; !asked; tries++) {
    void sender.tell(`open ${link}`).catch(() => {})
    // One that the display knows from before is not asked about.
    asked = await until('the question', async () => {
      if ((await look()).question) return 'yes'
      const { approval, failure } = await sender.tell('state')
      if (/accepted/.test(approval ?? '')) return 'no'
      return failure && `failed: ${failure}`
    }, 40)
    if (!asked.startsWith('failed')) break
    if (tries === 5) throw new Error(asked)
    console.log(`      ${asked}. Once more`)
    asked = undefined
    await Bun.sleep(5000)
  }
  if (asked === 'yes') {
    await Bun.sleep(1200)
    await picture('question')
    await display.tell('allow')
  }
  await until('the answer', async () => /accepted/.test((await sender.tell('state')).approval ?? ''), 90)
})
await step('an MP4 plays', async () => { void sender.tell(`play ${films}/film.mp4`).catch(() => {}); await live(); await moves(); await picture('film') })
await step('it is paused, moved and resumed', async () => {
  await sender.tell('pause'); await live('paused')
  await sender.tell('seek 30000'); await until('the new place', async () => { const { position } = (await look()).cast!; return position > 27_000 && position < 33_000 })
  await sender.tell('resume'); await live(); await moves()
})
await step('its volume changes', async () => {
  for (const level of [35, 80]) {
    await sender.tell(`volume ${level}`)
    await until('the display to follow', async () => (await sender.tell('state')).volume === level)
  }
})
await step('a stream plays', async () => { await sender.tell(`play ${films}/hls/index.m3u8`); await until('its beginning', async () => ((await look()).cast?.position ?? 1e9) < 10_000); await live(); await moves(); await picture('stream') })
await step('a picture is shown', async () => { await sender.tell(`play ${films}/plan.png`); await until('the picture in place of the stream', async () => (await look()).cast?.picture, patience); await live(); await Bun.sleep(500); await picture('picture') })
await step('what is not there is said', async () => { await sender.tell(`play ${films}/missing.mp4`); await until('the notice', async () => (await look()).notice, 45); await Bun.sleep(600); await picture('notice') })
await step('a file of this computer plays', async () => { await sender.tell(`file ${films}/film.mp4`); await live(); await moves(); await picture('file') })
await step('the file goes on when its connection is replaced', async () => {
  await sender.tell('seek 5000'); await live()
  await sender.tell('reconnect'); await Bun.sleep(300)
  await sender.tell('seek 42000'); await until('the new place', async () => { const { cast, notice } = await look(); if (notice) throw new Error(String(notice)); return cast!.position > 41_000 }, 45)
  await live(); await moves()
})
const mirrors = async () => {
  void sender.tell('mirror').catch(() => {})
  await until('the mirror', async () => { const { phase, video, cast } = await look(); return phase === 'live' && video && cast?.state === 'playing' && /mirror/.test(String((await sender.tell('state')).mine)) }, patience)
}
const rests = async () => { await sender.tell('stop').catch(() => {}); await Bun.sleep(3000) }
await step('a mirror shows', async () => { await mirrors(); await Bun.sleep(2500); await picture('mirror') }, isLinux ? rests : undefined)
if (!isLinux) await step('its sound comes too', async () => {
  // Whether it is loud is known where it goes in. A machine without a loudspeaker counts packets and no more.
  const all = await until('the sound', async () => {
    const [out, inn] = [(await sender.tell('count')).counts, (await display.tell('count')).counts] as Record<string, number>[]
    return (out?.['media-source.totalAudioEnergy'] ?? 0) > 0.001 && (inn?.['inbound-rtp.packetsReceived'] ?? 0) > 50 && { ...out, ...inn }
  }, 20)
  console.log(`      ${JSON.stringify(all)}`)
  // The first seconds are those of a connection that is still finding its speed.
  await Bun.sleep(10_000)
  const [here, there] = [(await sender.tell('count')).counts, (await display.tell('count')).counts] as Record<string, number>[]
  const say = (counts: Record<string, number>, which: RegExp) => Object.entries(counts).filter(([name]) => which.test(name)).map(([name, value]) => `${name.replace('video.', '')}: ${Math.round(value * 100) / 100}`).sort().join(', ')
  console.log(`      from the sender's hand to the display's decoder: ${say(there!, /age of the pictures|pictures a second/)}\n      ${say(here!, /^video/)}\n      ${say(there!, /^video/)}`)
})
await step('the mirror goes on when its connection is replaced', async () => { await sender.tell('reconnect'); await Bun.sleep(4000); await live(); if (!/mirror/.test(String((await sender.tell('state')).mine))) throw new Error('the sender has given up') }, isLinux ? async () => { await rests(); await mirrors() } : undefined)
if (!isLinux) await step('the code comes over it', async () => { await display.tell('input'); await Bun.sleep(700); await picture('mirror-code') })
await step('it ends', async () => { await sender.tell('stop'); await until('home', async () => { const { phase, cast } = await look(); return phase === 'home' && !cast }); await Bun.sleep(1500); await picture('home-again') })
console.log(failed ? `${failed} failed` : 'all of it worked')
process.exit(failed ? 1 : 0)
