/**
 * What can be seen in the display's own window, on a Linux desktop that nobody sees (Xvfb). The other tests read
 * what comes out of the decoder, and the way from there to the glass is this program's as well.
 *
 *   cargo build -p contrail-receiver && bun run --cwd apps/web build
 *   bun src/window.ts            everything, or only the tests with some word in their name
 *   SHOTS=<folder> bun src/window.ts     keeps a picture of the display at every step
 */
import { $ } from 'bun'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright'
import { Person, startBrowser } from './browser.ts'
import { alike, type Colour, hex, paint, parts, type Rgb } from './colours.ts'
import type { MediaServer } from './media.ts'
import { Screen } from './screen.ts'
import { expect, GUESTS, run, type Stage, type Tests } from './tests.ts'
import { type Receiver, until } from './world.ts'

const SHOTS = process.env['SHOTS']
/** A photo as a phone stores it that was held upright: lying on its left side, with a word on how to turn it. */
async function phonePhoto({ folder }: MediaServer): Promise<string> {
  const plain = join(folder, 'lying.jpg')
  await $`ffmpeg -loglevel error -y -f lavfi -i color=c=0x${hex('green')}:size=800x900 -f lavfi -i color=c=0x${hex('yellow')}:size=800x900 -filter_complex hstack -frames:v 1 ${plain}`
  const file = Buffer.from(await Bun.file(plain).arrayBuffer())
  // EXIF with one entry: orientation 6, a quarter turn to the right.
  const exif = Buffer.from('ffe10022457869660000' + '49492a0008000000' + '0100' + '120103000100000006000000' + '00000000', 'hex')
  const photo = join(folder, 'phone.jpg')
  await Bun.write(photo, Buffer.concat([file.subarray(0, 2), exif, file.subarray(2)]))
  return photo
}

/** A display in a window that fills a desktop of its own. */
class Tv {
  readonly receiver: Receiver
  readonly screen: Screen
  #shots = 0

  constructor(receiver: Receiver, screen: Screen) {
    this.receiver = receiver
    this.screen = screen
  }

  static async start({ world, relay }: Stage, name: string, settings = GUESTS, home = '', env: Record<string, string> = {}): Promise<Tv> {
    const screen = await Screen.start(world)
    // The board draws nothing that moves, which leaves the processor to the films.
    const receiver = await world.receiver(name, relay, `${settings}[home]\nscreen = "board"\n${home}`, env, screen)
    await until('the window', async () => (await screen.windows('Contrail')).length > 0)
    return new Tv(receiver, screen)
  }

  /** The mean colour of the middle of the display, or of another part of it. */
  async colour(place = '640x360+320+180'): Promise<Rgb> {
    const bytes = new Uint8Array(await $`import -window root -crop ${place} +repage -resize 1x1! -depth 8 rgb:-`.env(this.screen.env).quiet().arrayBuffer())
    return [...bytes.subarray(0, 3)] as Rgb
  }

  /** Waits for a colour in the middle of the display, or in another place, and sees that it stays there. */
  async shows(colour: Colour, seconds = 2, place?: string): Promise<void> {
    let last: Rgb = [0, 0, 0]
    const is = async () => alike((last = await this.colour(place)), colour)
    const what = () => `the display to be ${colour} (${parts(colour)}), and it is ${last}`
    try {
      await until(colour, is, 12_000)
      for (const end = performance.now() + seconds * 1000; performance.now() < end; await Bun.sleep(250)) if (!(await is())) throw new Error('it did not stay')
    } catch (error) {
      const { cast } = await this.receiver.status()
      throw new Error(`${this.receiver.name}: waited for ${what()}. ${(error as Error).message}. The receiver says ${JSON.stringify(cast)}`)
    } finally {
      await this.shot(colour)
    }
  }

  async shot(name: string): Promise<void> {
    if (!SHOTS) return
    mkdirSync(SHOTS, { recursive: true })
    await this.screen.shot(join(SHOTS, `${this.receiver.name}-${++this.#shots}-${name}.png`))
  }
}

async function withBrowser(test: (browser: Browser) => Promise<void>): Promise<void> {
  const browser = await startBrowser()
  try {
    await test(browser)
  } finally {
    await browser.close()
  }
}

async function pick(person: Person, path: string): Promise<void> {
  await person.page.getByRole('button', { name: /file|photo or video/i }).first().waitFor()
  await person.page.locator('input[type=file]').first().setInputFiles(path)
}

/** Shares a tab that is all of one colour. */
async function share(person: Person, colour: Colour): Promise<Page> {
  const tab = await person.openPattern()
  await tab.setContent(`<title>Contrail test pattern</title><body style="background:#${hex(colour)}"><p id=now></p><script>setInterval(() => { now.textContent = Date.now() }, 100)</script>`)
  await person.click('Share this screen')
  return tab
}

const tests: Tests = {
  async 'link after link, and a photo after a film'(stage) {
    await paint(stage.media)
    const tv = await Tv.start(stage, 'Den')
    await withBrowser(async browser => {
      const sam = await Person.arrive(browser)
      await sam.scan(tv.receiver)
      for (const [colour, kind] of [['red', 'mp4'], ['green', 'png'], ['blue', 'mp4'], ['yellow', 'mp4'], ['violet', 'png'], ['green', 'png']] as const) {
        await sam.playLink(`${stage.media.origin}/${colour}.${kind}`)
        await tv.shows(colour)
      }
      await sam.click(/^Stop/)
      await tv.receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
      await sam.playLink(`${stage.media.origin}/red.mp4`)
      await tv.shows('red')
    })
  },

  async 'a film is there to see as soon as it plays'(stage) {
    const film = join(stage.media.folder, 'large.mp4')
    await $`ffmpeg -loglevel error -y -f lavfi -i color=c=0x${hex('violet')}:size=1920x1080:rate=30 -vf noise=alls=12:allf=t -t 30 -c:v libx264 -preset ultrafast -pix_fmt yuv420p -movflags +faststart ${film}`
    const tv = await Tv.start(stage, 'Cinema')
    const waits: number[] = []
    await withBrowser(async browser => {
      const sam = await Person.arrive(browser)
      await sam.scan(tv.receiver)
      for (let time = 0; time < 4; time++) {
        await sam.playLink(`${stage.media.origin}/large.mp4`)
        await tv.receiver.waitFor('the film', ({ cast }) => cast.state === 'playing')
        const from = performance.now()
        await tv.shows('violet', 1)
        waits.push(Math.round(performance.now() - from) - 1000)
        await sam.click(/^Stop/)
        await tv.receiver.waitFor('the home screen', ({ showing }) => showing === 'home')
        await Bun.sleep(1000)
      }
    })
    // It took up to nine seconds from the third time on when the processor did the work of a graphics card.
    expect(Math.max(...waits) < 4000, `the display says that it plays, and shows it ${waits.join(', ')} ms later`)
    return `seen ${waits.join(', ')} ms after it was said to play`
  },

  async 'a link after a file, and a file after a link'(stage) {
    await paint(stage.media)
    // The way that a picture takes with a graphics card, which none of the computers for tests has.
    const tv = await Tv.start(stage, 'Studio', GUESTS, '', { CONTRAIL_ALWAYS_GL: '1' })
    await withBrowser(async browser => {
      const { origin, folder } = stage.media
      const ana = await Person.arrive(browser)
      await ana.scan(tv.receiver)
      await pick(ana, `${folder}/green.png`)
      await tv.shows('green')
      await ana.playLink(`${origin}/red.mp4`)
      await tv.shows('red')
      await pick(ana, `${folder}/blue.mp4`)
      await tv.shows('blue')
      await pick(ana, `${folder}/yellow.png`)
      await tv.shows('yellow')
      await ana.playLink(`${origin}/violet.png`)
      await tv.shows('violet')
    })
  },

  async 'a link takes the place of a screen, and a screen that of a link'(stage) {
    await paint(stage.media)
    const tv = await Tv.start(stage, 'Hall')
    await withBrowser(async browser => {
      const [sam, ana] = [await Person.arrive(browser), await Person.arrive(browser)]
      await sam.scan(tv.receiver)
      await share(sam, 'violet')
      await tv.shows('violet')
      await ana.scan(tv.receiver)
      await ana.playLink(`${stage.media.origin}/red.mp4`)
      await ana.click('Replace it')
      await tv.shows('red')
      // The page says by now whose it is, so to share is a yes to replacing it.
      await sam.reads(/is showing something on Hall/)
      await share(sam, 'green')
      await tv.shows('green')
    })
  },

  async 'a photo from a phone that was held upright is upright'(stage) {
    const photo = await phonePhoto(stage.media)
    const tv = await Tv.start(stage, 'Kitchen')
    await withBrowser(async browser => {
      const ana = await Person.arrive(browser)
      await ana.scan(tv.receiver)
      for (const mode of ['url', 'file']) {
        if (mode === 'url') await ana.playLink(`${stage.media.origin}/phone.jpg`)
        else await pick(ana, photo)
        await tv.receiver.waitFor('the photo', ({ cast }) => cast.session?.mode === mode && cast.state === 'playing')
        await tv.shows('green', 1, '200x200+540+100')
        await tv.shows('yellow', 1, '200x200+540+420')
        await tv.shows('black', 0, '200x500+50+110')
      }
    })
  },

  async 'what is let in with the remote is not covered by the code'(stage) {
    await paint(stage.media)
    const tv = await Tv.start(stage, 'Lounge', '')
    await withBrowser(async browser => {
      const sam = await Person.arrive(browser)
      await sam.scan(tv.receiver)
      // It has buttons on the display once somebody has pressed a key there.
      await tv.screen.keys('Left')
      await sam.playLink(`${stage.media.origin}/red.mp4`)
      await tv.receiver.waitFor('the question', ({ approval }) => approval?.method === 'screen')
      await Bun.sleep(1500)
      await tv.shot('question')
      await tv.screen.keys('Return')
      await tv.shows('red', 0)
      await tv.shows('red', 3, '320x320+930+380')
      await tv.screen.keys('Left')
      await until('the code', async () => !alike(await tv.colour('320x320+930+380'), 'red'))
      await tv.shot('code')
    })
  },

  async 'an own page that does not load leaves the display its own screen'(stage) {
    // A dashboard on another computer, which starts later than the display.
    const serve = (port: number) => Bun.serve({ port, hostname: '127.0.0.1', fetch: () => new Response(`<body style="background:#${hex('violet')}">`, { headers: { 'content-type': 'text/html' } }) })
    const first = serve(0)
    const port = first.port!
    await first.stop(true)
    const tv = await Tv.start(stage, 'Reception', GUESTS, `url = "http://127.0.0.1:${port}/"\n`)
    await tv.receiver.waitFor('it to say so', ({ home }) => home.problem === 'not_loaded')
    // The board is black, with the code in large letters.
    await tv.shows('black', 2, '600x30+40+680')
    const board = await tv.colour('1100x300+60+100')
    expect(board.every(part => part > 20 && part < 200), `there is no home screen of its own, only ${board}`)
    await tv.shot('not-loaded')
    const dashboard = serve(port)
    try {
      await until('the page', async () => (await tv.receiver.status()).home.problem === null, 20_000)
      await tv.shows('violet', 1)
      await tv.shot('loaded')
    } finally {
      await dashboard.stop(true)
    }
  },

  async 'the window closes in the middle of a cast, and says goodbye'(stage) {
    await paint(stage.media)
    // What F4 does here is up to the window manager, and it is what the cross in a title bar does.
    for (const [name, keys] of [['Porch', 'ctrl+q'], ['Attic', 'alt+F4']] as const) {
      const tv = await Tv.start(stage, name)
      await withBrowser(async browser => {
        const ana = await Person.arrive(browser)
        await ana.scan(tv.receiver)
        if (name === 'Porch') await ana.playLink(`${stage.media.origin}/red.mp4`)
        else await pick(ana, `${stage.media.folder}/red.mp4`)
        await tv.shows('red', 0)
        await tv.screen.keys(keys)
        const code = await stage.world.ended(name)
        expect(code === 0, `${keys} ended the display with ${code}`)
        // Without a goodbye the page takes 12 seconds to notice.
        await until('the page to say so', async () => /dropped|switched off|not online/i.test(await ana.page.locator('main').innerText()), 4000)
      })
    }
  },

  async 'a screen stays on when its connection is made again'(stage) {
    const tv = await Tv.start(stage, 'Terrace')
    await withBrowser(async browser => {
      const sam = await Person.arrive(browser)
      await sam.scan(tv.receiver)
      const tab = await share(sam, 'violet')
      await tv.shows('violet')
      await sam.breakConnection()
      await tab.evaluate(colour => { document.body.style.background = colour }, `#${hex('blue')}`)
      await tv.shows('blue')
    })
  },

  async 'a photo and a paused film are left alone for a minute'(stage) {
    await paint(stage.media)
    const [wall, bedroom] = [await Tv.start(stage, 'Wall'), await Tv.start(stage, 'Bedroom')]
    await withBrowser(async browser => {
      const [sam, ana] = [await Person.arrive(browser), await Person.arrive(browser)]
      await sam.scan(wall.receiver)
      await pick(sam, `${stage.media.folder}/yellow.png`)
      await ana.scan(bedroom.receiver)
      await pick(ana, `${stage.media.folder}/blue.mp4`)
      await bedroom.shows('blue')
      await ana.click(/^Pause$/)
      await bedroom.receiver.waitFor('the pause', ({ cast }) => cast.state === 'paused')
      await Promise.all([wall.shows('yellow', 60), bedroom.shows('blue', 60)])
      await ana.click(/^Play$/)
      const { cast } = await bedroom.receiver.waitFor('the film to go on', ({ cast }) => cast.state === 'playing')
      await bedroom.receiver.waitFor('it to move', status => status.cast.media!.position > cast.media!.position + 500)
      await bedroom.shows('blue')
      expect((await wall.receiver.status()).cast.state === 'playing', 'the photo has gone')
    })
  },
}

await run(tests)
