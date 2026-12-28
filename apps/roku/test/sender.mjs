// The web sender in a real browser against the whole channel in the simulator, through a real relay: a person
// types the code from the screen, is let in with the remote and plays a link. A second person scans the code that
// comes up over the film, is let in too, and both steer the film and see what the other one does. Not in CI, because
// the web sender has to be built first:
//
//   WEB_DIR=<apps/web/dist> PLAYWRIGHT=<a folder with node_modules/playwright>/ \
//     node --require ./test/buffers.cjs test/sender.mjs <folder for pictures>
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Simulator } from './simulator.mjs'
import { copyOfTheChannel, scan, startFilm, startRelay, wait } from './world.mjs'

const { WEB_DIR, PLAYWRIGHT } = process.env
const out = process.argv[2]
if (!WEB_DIR || !PLAYWRIGHT || !out) throw new Error('WEB_DIR, PLAYWRIGHT and a folder for pictures are needed: see the top of this file')
mkdirSync(out, { recursive: true })
const { chromium } = createRequire(PLAYWRIGHT)('playwright')

const relay = await startRelay({ web: WEB_DIR })
const film = await startFilm()
// The code is on the screen, for eyes. This copy of the channel says it out loud as well.
const copy = copyOfTheChannel()
copy.change('components/MainScene.brs', 'm.face.offer = item\n', 'm.face.offer = item\n            if item.code <> invalid then print "code "; item.code[0]; item.code[1]\n')
const channel = new Simulator()
channel.film.seconds = 600
await channel.start({ folder: copy.folder, registry: { settings: { name: 'Kitchen TV', relay: relay.host } } })
const browser = await chromium.launch({ channel: 'chromium', args: ['--no-proxy-server'] })
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
// A context of its own is another device: it shares no storage with the first.
const other = await (await browser.newContext({ viewport: { width: 420, height: 860 } })).newPage()
const steps = []
const picture = async (name) => {
  steps.push(name)
  await channel.shoot(join(out, `${steps.length}-${name}-display.png`))
  await page.screenshot({ path: join(out, `${steps.length}-${name}-browser.png`) })
  if (other.url() !== 'about:blank') await other.screenshot({ path: join(out, `${steps.length}-${name}-other.png`) })
  console.log(name, '|', await page.getByRole('heading', { level: 1 }).innerText())
}
const button = (name, on = page) => on.getByRole('button', { name, exact: true }).first()
async function askToPlay(on) {
  await button(/play a link|link/i, on).click({ timeout: 20_000 })
  await on.getByLabel('Address').fill(film.url)
  await button('Play it', on).click()
  await on.getByText(/Say yes on/).waitFor({ timeout: 20_000 })
  // The question on the display takes no key in its first moment.
  await wait(1200)
}

try {
  const code = await channel.until(({ prints }) => prints.findLast((line) => line.startsWith('code '))?.slice(5).trim(), 'A code')
  await wait(1500)
  await page.goto(relay.origin)
  await page.locator('input:visible').first().click()
  await page.keyboard.type(code, { delay: 20 })
  await button(/play a link|link/i).waitFor({ timeout: 20_000 })
  await picture('connected')
  await askToPlay(page)
  await picture('asked')
  await channel.press('OK')
  await button('Pause').waitFor({ timeout: 20_000 })
  await wait(1500)
  await picture('playing')

  await channel.press('up')
  const link = await channel.until(() => scan(channel, 'corner'), 'The code over the film')
  await picture('code-over-the-film')
  await other.goto(link)
  await askToPlay(other)
  await picture('someone-else-asked')
  await channel.press('OK')
  // It would rather not take the display away from the first.
  await button('Leave it on', other).click({ timeout: 20_000 })
  await button('Pause', other).waitFor({ timeout: 20_000 })
  await wait(1000)
  await picture('two-people')

  await button('Pause', other).click()
  await button('Play').waitFor({ timeout: 10_000 })
  await channel.until(() => channel.film.state === 'paused', 'The pause')
  await picture('paused-by-the-other')
  const at = channel.film.at
  await button('Forward 10 seconds').click()
  await channel.until(() => channel.film.at > at + 8, 'Ten seconds on')
  await wait(800)
  if (channel.film.state !== 'paused') throw new Error('A film that was paused went on after it was moved')
  await button('Play').click()
  await button('Pause', other).waitFor({ timeout: 10_000 })
  await channel.until(() => channel.film.state === 'playing', 'The film again')
  if (channel.film.at < at + 8) throw new Error('The film started again')

  // Both at once.
  await Promise.all([button('Pause').click(), button('Pause', other).click()])
  await button('Play', other).waitFor({ timeout: 10_000 })
  await button('Play', other).click()
  await button('Pause').waitFor({ timeout: 10_000 })
  if (channel.media.filter((order) => order.startsWith('play')).length !== 1) throw new Error('The film was started more than once')
  await button(/^Stop/).click()
  await wait(4000)
  await picture('stopped')
  if (channel.film.state !== 'none') throw new Error('The player still plays')
  if (channel.problems.length) throw new Error(channel.problems.join('\n'))
  console.log('All of it worked.')
} catch (error) {
  await picture('failed')
  console.error(error)
  process.exitCode = 1
} finally {
  await browser.close()
  await channel.stop()
  relay.stop()
  copy.remove()
  film.stop()
}
process.exit()
