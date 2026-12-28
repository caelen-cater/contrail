/**
 * The conformance suite against the browser extension in Chromium. It asks a person to do things, and this does them.
 *
 *   node apps/extension/scripts/build.mjs && bun e2e/src/extension-conformance.ts
 */
import type { Page } from 'playwright'
import { choose, click, User } from './extension-user.ts'
import { Screen } from './screen.ts'
import { suite } from './suite.ts'
import { ROOT, World } from './world.ts'

const FILM = 'https://example.org/film.mp4'

const world = new World()
const screen = await Screen.start(world)
// The display belongs to the relay of the suite. This one is only there to be named in the settings.
const user = await User.arrive(world, screen, await world.relay())
const page = await user.open(`file://${ROOT}e2e/pages/pattern.html`)
let popup: Page

const doing: [RegExp, (...found: string[]) => Promise<unknown>][] = [
  [/(http\S+\/c\/\S+#k=\S+)/, async link => {
    await user.point(FILM)
    popup = await user.press(page)
    await popup.getByLabel('Code on the display').fill(link!)
  }],
  [/ask for a number. Type (\d+)/, async number => {
    await popup.getByLabel('Number on the display').waitFor()
    await popup.keyboard.type(number!)
  }],
  [/Press pause/, () => click(popup, 'Pause')],
  [/Seek to/, async () => {
    await popup.getByRole('slider', { name: 'Position' }).focus()
    await popup.keyboard.press('ArrowRight')
  }],
  [/Press play/, () => click(popup, 'Play')],
  [/Change the volume/, async () => {
    await popup.getByRole('slider', { name: 'Volume' }).focus()
    await popup.keyboard.press('ArrowUp')
  }],
  [/Stop the cast/, () => click(popup, 'Stop')],
  [/mirror a screen/, async () => {
    await choose(popup, 'This tab')
    await popup.locator('.displays button').first().click()
  }],
]

const code = await suite(['sender', '--port', '0', '--wait', '30'], line => {
  for (const [asked, act] of doing) {
    const found = asked.exec(line)
    if (found) void act(...found.slice(1)).catch(error => console.log(`could not do that: ${error.message}`))
  }
})
await user.leave()
await world.close(false)
process.exit(code)
