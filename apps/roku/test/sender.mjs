// The web sender in a real browser against the whole channel in the simulator, through a real relay: a person
// types the code from the screen, is let in with the remote, plays a link, pauses it and stops it. Not in CI,
// because the web sender has to be built first:
//
//   WEB_DIR=<apps/web/dist> PLAYWRIGHT=<a folder with node_modules/playwright>/ \
//     node --require ./test/buffers.cjs test/sender.mjs <folder for pictures>
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Simulator } from './simulator.mjs'
import { copyOfTheChannel, startFilm, startRelay, wait } from './world.mjs'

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
const steps = []
const picture = async (name) => {
  steps.push(name)
  await channel.shoot(join(out, `${steps.length}-${name}-display.png`))
  await page.screenshot({ path: join(out, `${steps.length}-${name}-browser.png`) })
  console.log(name, '|', await page.getByRole('heading', { level: 1 }).innerText())
}
const button = (name) => page.getByRole('button', { name, exact: true }).first()

try {
  const code = await channel.until(({ prints }) => prints.findLast((line) => line.startsWith('code '))?.slice(5).trim(), 'A code')
  await wait(1500)
  await page.goto(relay.origin)
  await page.locator('input:visible').first().click()
  await page.keyboard.type(code, { delay: 20 })
  await button(/play a link|link/i).waitFor({ timeout: 20_000 })
  await picture('connected')
  await button(/play a link|link/i).click()
  await page.getByLabel('Address').fill(film.url)
  await button('Play it').click()
  await page.getByText(/Say yes on/).waitFor({ timeout: 20_000 })
  await wait(1200)
  await picture('asked')
  await channel.press('OK')
  await button('Pause').waitFor({ timeout: 20_000 })
  await wait(1500)
  await picture('playing')
  await button('Pause').click()
  await button('Play').waitFor({ timeout: 10_000 })
  await picture('paused')
  await button('Play').click()
  await button('Pause').waitFor({ timeout: 10_000 })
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
