/**
 * The living sky of an app that is a display: that a finished picture is there at once, that the sky comes out from behind
 * it, that its page can reach nothing but its own files, that it is gone with its memory while a film plays, and that it
 * comes back afterwards.
 *
 *   bun apps/apple/scripts/sky.ts <port of the display> <port of a sender> <films> <name of the pictures> -- <a command that takes a picture and is given its name>
 *
 * With JUDGE=1 it only says what the app decides by itself, and answers 3 when that is pictures, and 4 when no page can
 * draw here: the Macs with Intel's processor that GitHub rents out lose what a page has of their graphics card at once. With BACK=1 the app has just
 * been in the background. With LOOK=1 it only waits for the sky and takes a picture.
 */
import { writeFileSync } from 'node:fs'
import { spawn, spawnSync } from 'bun'
import { onPort, type State, until } from './puppet.ts'

const [port, from, films, set, , ...camera] = process.argv.slice(2)
const display = await onPort(Number(port))
interface Sky { said: string; living: boolean; open: boolean; picture: boolean; light?: number; notes: string[]; answer?: string }
interface Shown extends State { phase?: string; sky: Sky; cast?: { state: string } }
const look = () => display.tell('state') as Promise<Shown>
const sky = async () => (await look()).sky
const ask = async (script: string) => ((await display.tell(`ask ${script}`)) as Shown).sky.answer
const picture = async (name: string) => { await spawn([...camera, `${set}-${name}`], { stdout: 'ignore', stderr: 'ignore', timeout: 20_000, killSignal: 'SIGKILL' }).exited }
/** What the page itself shows, without the words in front of it. */
const snapshot = async (name: string) => {
  const { answer } = ((await display.tell('snapshot').catch(() => ({ sky: {} }))) as Shown).sky
  if (answer && answer.length > 1000) writeFileSync(`build/pictures/${set}-${name}.jpg`, Buffer.from(answer, 'base64'))
  await ask("return ''").catch(() => {})
}
/** The processes of web pages on this Mac, those in its simulators included, and what they hold. */
const pages = () => spawnSync(['sh', '-c', "ps -axo rss=,comm= | grep -E 'WebContent|WebKit.GPU' | awk '{n++; s+=$1} END {printf \"%d processes, %d MB\", n, s/1024}'"]).stdout.toString()
/** Seconds. */
const patience = Number(process.env['PATIENCE'] ?? 300)

let failed = 0
async function step(name: string, work: () => Promise<string | void>): Promise<void> {
  const began = performance.now()
  try {
    const more = await work()
    console.log(`pass  ${name}  ${Math.round(performance.now() - began)} ms${more ? `  ${more}` : ''}`)
  } catch (error) {
    failed++
    console.log(`FAIL  ${name}\n      ${(error as Error).message}\n      ${JSON.stringify(await look().catch(() => null))}`)
    await picture(`failed-${name.replace(/\W+/g, '-')}`)
  }
}

if (process.env['JUDGE']) {
  await until('what the app thinks', async () => (await sky()).said, 120).catch(() => {})
  // It takes some seconds until the graphics card has found its step.
  await Bun.sleep(25_000)
  const { said, living, notes } = await sky()
  console.log(`info  ${set}: by itself ${living ? 'it draws the living sky' : 'it shows pictures'}: ${said}\n      ${notes.join('\n      ')}\n      ${pages()}`)
  await picture('by-itself')
  process.exit(living ? 0 : /halffloat|webgl|software/.test(said + notes) ? 4 : 3)
}
/** Simulators share one card with everything else on their Mac. Where that leaves only the plainest step, the app goes back to its pictures, as it should. */
const comes = async (): Promise<string | void> => {
  let isPlain = false
  await until('the living sky', async () => { const now = await sky(); isPlain = /because .*(plainest|too slow)/.test(now.said); if (/failed|webgl|halffloat|nothing/.test(now.said)) throw new Error(now.said); return now.living || isPlain }, patience)
  if (isPlain) return 'NOT SEEN: the card was too busy, and the finished picture stays'
  await until('the picture to go from in front of it', async () => !(await sky()).picture, 10)
}
if (process.env['LOOK']) {
  await step('it can be seen', async () => { const plain = await comes(); if (plain) return plain; await Bun.sleep(4000); await picture('living'); await snapshot('page') })
  process.exit(failed ? 1 : 0)
}
if (process.env['BACK']) {
  await step('it was closed in the background, and comes again', async () => {
    await until('a picture in place of the sky', async () => { const { picture, open } = await sky(); return picture && !open }, 15)
    const plain = await comes()
    await picture('front-again')
    return plain
  })
  process.exit(failed ? 1 : 0)
}
await step('there is a finished picture at once', async () => {
  await until('a picture', async () => { const { picture, light } = await sky(); return picture && light !== undefined }, 15)
  await picture('still')
})
await step('the living sky comes out from behind it', async () => {
  await comes()
  const { notes, light } = await sky()
  await Bun.sleep(4000)
  await picture('living')
  for (let i = 0; i < 4; i++) { await snapshot(`page-${i}`); await Bun.sleep(1500) }
  await picture('living-later')
  return `it is ${light?.toFixed(2)} light at the foot, ${pages()}\n      ${notes.join('\n      ')}`
})
// An Apple TV has no page, only the script that would be on it.
if (!process.env['NOPAGE']) await step('its page can reach nothing but its own files', async () => {
  const tries = {
    'another site': "return await fetch('https://contrail.sh/').then(() => 'reached', () => 'refused')",
    'the app’s other files': "return await fetch('/../Info.plist').then(a => a.ok ? 'reached' : 'refused', () => 'refused')",
    'a script from elsewhere': "return await import('https://contrail.sh/x.js').then(() => 'reached', () => 'refused')",
    'a picture from elsewhere': "return await new Promise(done => { const i = new Image(); i.onload = () => done('reached'); i.onerror = () => done('refused'); i.src = 'https://contrail.sh/icon.png' })",
  }
  for (const [what, script] of Object.entries(tries)) { const said = await ask(script); if (said !== 'refused') throw new Error(`${what}: ${said}`) }
  await display.tell("ask location.href = 'https://contrail.sh/'; return 'asked'")
  await Bun.sleep(2000)
  const at = await ask('return location.href')
  if (!at?.endsWith('sky/index.html')) throw new Error(`it went to ${at}`)
})
await step('it is gone while a film plays', async () => {
  const sender = await onPort(Number(from)), link = await until('a code', async () => (await look()).link)
  const before = pages()
  void sender.tell(`open ${link}`).catch(() => {})
  await until('the question', async () => (await look()).question, 40)
  await Bun.sleep(1500)
  await picture('question')
  await display.tell('allow')
  await until('the answer', async () => /accepted/.test((await sender.tell('state')).approval ?? ''), 60)
  void sender.tell(`play ${films}/film.mp4`).catch(() => {})
  await until('the film', async () => (await look()).cast?.state === 'playing', 60)
  await until('the sky to be closed', async () => { const { open, picture } = await sky(); return !open && !picture }, 10)
  await Bun.sleep(6000)
  const during = pages()
  await sender.tell('stop')
  sender.close()
  return `with the sky ${before}, with the film ${during}`
})
await step('it comes back after it', async () => {
  await until('a picture', async () => { const { picture, living } = await sky(); return picture && !living }, 20)
  const plain = await comes()
  await Bun.sleep(3000)
  await picture('back')
  return plain
})
display.close()
process.exit(failed ? 1 : 0)
