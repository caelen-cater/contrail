/**
 * Casts from the web sender in Chromium to an app that is a display: a tab, a film, a stream, a picture and a file.
 *
 *   bun apps/apple/scripts/web.ts <the display> <films> <folder of the films> -- <a command that takes a picture of the display and is given its name>
 *
 * The site of the display has to serve the page (apps/web/dist).
 */
import { spawn } from 'bun'
import { join } from 'node:path'
import { Person, startBrowser } from '../../../e2e/src/browser.ts'
import { reach, type State, until } from './puppet.ts'

const [port, films, folder, , ...camera] = process.argv.slice(2)
const display = await reach(port!)
interface Shown extends State { phase?: string; video?: boolean; volume?: number; cast?: { state: string; position: number; picture: boolean; by: string } }
const look = () => display.tell('state') as Promise<Shown>
const picture = async (name: string) => { await spawn([...camera, name], { stdout: 'ignore', stderr: 'ignore', timeout: 20_000, killSignal: 'SIGKILL' }).exited }
const live = (what: string) => until(what, async () => { const { phase, video, cast } = await look(); return phase === 'live' && video && cast?.state === 'playing' }, 60)
const home = () => until('home', async () => { const { phase, cast } = await look(); return phase === 'home' && !cast }, 30)

// Chromium says its address as a name that only its own network can look up, and the Linux inside of this Mac is on another.
const browser = await startBrowser({ more: port!.startsWith('http') ? ['--disable-features=WebRtcHideLocalIpsWithMdns'] : [] })
let failed = 0
async function step(name: string, work: (person: Person) => Promise<unknown>): Promise<void> {
  const began = performance.now(), person = await Person.arrive(browser)
  try {
    await person.openPattern()
    await person.page.goto((await until('a link', async () => (await look()).link)).replace(/&a=[^&#]*/g, ''))
    void until('the question', async () => (await look()).question, 60).then(() => Bun.sleep(900)).then(() => display.tell('allow')).catch(() => {})
    await work(person)
    console.log(`pass  ${name}  ${Math.round(performance.now() - began)} ms`)
  } catch (error) {
    failed++
    console.log(`FAIL  ${name}\n      ${(error as Error).message.split('\n')[0]}\n      the display: ${JSON.stringify(await look().catch(() => null))}\n      the page: ${await person.title().catch(() => '?')} ${person.problems.slice(-4).join(' | ')}`)
    await picture(`web-failed-${name.replace(/\W+/g, '-')}`)
  }
  await display.tell('end').catch(() => {})
  await person.leave()
  await home().catch(() => {})
}

await step('a tab of the browser, live', async person => {
  await person.click('Share this screen')
  await live('the tab')
  await Bun.sleep(3000)
  await picture('web-tab')
  // The button goes as soon as it is pressed, and on a slow computer Playwright then waits for it in vain.
  await person.click(/Stop sharing/).catch(() => {})
  await home()
})
await step('a film, moved, paused and made louder, then a stream and a picture', async person => {
  await person.playLink(`${films}/film.mp4`)
  await live('the film')
  await person.click(/^Pause$/)
  await until('the pause', async () => (await look()).cast?.state === 'paused')
  const slider = (name: RegExp) => person.page.getByRole('slider', { name }).first()
  const before = (await look()).cast!.position
  await slider(/position/i).focus()
  for (let press = 0; press < 3; press++) await person.page.keyboard.press('ArrowRight')
  await until('the new place', async () => (await look()).cast!.position > before + 25_000)
  await person.click(/^Play$/)
  await live('the film again')
  const loud = (await look()).volume!
  await slider(/volume/i).focus()
  for (let press = 0; press < 3; press++) await person.page.keyboard.press('ArrowDown')
  await until('the lower volume', async () => (await look()).volume! < loud)
  await person.playLink(`${films}/hls/index.m3u8`)
  await until('the stream', async () => { const { cast } = await look(); return cast?.state === 'playing' && cast.position < 15_000 }, 60)
  await picture('web-stream')
  await person.playLink(`${films}/plan.png`)
  // The stream before it plays too, and whoever ends that has not ended the picture.
  await until('the picture in place of the stream', async () => (await look()).cast?.picture, 60)
  await live('the picture')
  await picture('web-picture')
})
await step('a file, over the media connection', async person => {
  await person.page.getByRole('button', { name: /file/i }).first().waitFor()
  await person.page.locator('input[type=file]').first().setInputFiles(join(folder!, 'film.mp4'))
  await live('the file')
  await picture('web-file')
  // As when the Wi-Fi goes away for a moment. What is read next comes over another connection.
  await person.breakConnection()
  await person.page.getByRole('slider', { name: /position/i }).first().focus()
  for (let press = 0; press < 4; press++) await person.page.keyboard.press('ArrowRight')
  await until('the file to go on', async () => { const { cast, notice } = await look(); if (notice) throw new Error(String(notice)); return cast?.state === 'playing' && cast.position > 40_000 }, 60)
})
await browser.close()
console.log(failed ? `${failed} failed` : 'all of it worked')
process.exit(failed ? 1 : 0)
