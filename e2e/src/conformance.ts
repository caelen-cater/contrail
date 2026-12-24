/**
 * The conformance suite against the two real apps. It asks a person to do things, and this does them.
 *
 *   bun src/conformance.ts            both
 *   bun src/conformance.ts sender     the web sender only, or `receiver`
 */
import { spawn } from 'bun'
import { Person, startBrowser } from './browser.ts'
import { serveMedia } from './media.ts'
import { type Receiver, ROOT, World } from './world.ts'

/** Runs the suite, and passes on every line it says. */
async function suite(words: string[], heard: (line: string) => void): Promise<number> {
  const run = spawn(['bun', 'spec/conformance/src/main.ts', ...words], { cwd: ROOT, stdout: 'pipe', stderr: 'inherit', stdin: 'pipe' })
  let rest = ''
  for await (const chunk of run.stdout.pipeThrough(new TextDecoderStream())) {
    process.stdout.write(chunk)
    const lines = (rest + chunk).split('\n')
    rest = lines.pop()!
    lines.forEach(heard)
  }
  return run.exited
}

async function receiver(world: World): Promise<number> {
  const media = await serveMedia(`${world.folder}/media`)
  const tv: Receiver = await world.receiver('Suite', await world.relay())
  const { pairing } = await tv.status()
  const code = await suite(['receiver', pairing.url!, '--media', `${media.origin}/film.mp4`], line => {
    if (/should ask about|shows a two-digit number/.test(line)) void tv.approve()
  })
  media.close()
  return code
}

async function sender(world: World): Promise<number> {
  const relay = await world.relay()
  const browser = await startBrowser()
  const ana = await Person.arrive(browser)
  await ana.openPattern()
  const { page } = ana
  const film = 'https://example.org/film.mp4'
  /** What the suite asks for, and how that is done on the page. */
  const doing: [RegExp, (...found: string[]) => Promise<unknown>][] = [
    // The display belongs to the suite's relay, and the page comes from another one.
    [/(http\S+\/c\/\S+#k=\S+)/, async link => {
      const { pathname, search, hash } = new URL(link!)
      await page.goto(`${relay.origin}${pathname}${search}${hash}`)
      await ana.playLink(film)
    }],
    [/ask for a number. Type (\d+)/, async number => {
      await ana.see(/type the number/i)
      await page.keyboard.type(number!)
    }],
    [/Press pause/, () => page.getByRole('button', { name: 'Pause', exact: true }).click()],
    [/Seek to/, async () => {
      await page.getByRole('slider', { name: 'Position' }).focus()
      await page.keyboard.press('ArrowRight')
    }],
    [/Press play/, () => page.getByRole('button', { name: 'Play', exact: true }).click()],
    [/Change the volume/, async () => {
      await page.getByRole('slider', { name: /volume/i }).focus()
      await page.keyboard.press('ArrowUp')
    }],
    [/Stop the cast/, () => ana.click(/^Stop/)],
    [/mirror a screen/, () => ana.click('Share this screen')],
  ]
  const code = await suite(['sender', '--port', '0', '--wait', '30'], line => {
    for (const [asked, act] of doing) {
      const found = asked.exec(line)
      if (found) void act(...found.slice(1)).catch(error => console.log(`could not do that: ${error.message}`))
    }
  })
  await browser.close()
  return code
}

let failed = 0
for (const [name, run] of Object.entries({ receiver, sender })) {
  if (process.argv[2] && process.argv[2] !== name) continue
  const world = new World()
  console.log(`\n=== ${name} ===`)
  if ((await run(world)) !== 0) failed++
  await world.close(false)
}
process.exit(failed ? 1 : 0)
