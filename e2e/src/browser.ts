/** People with a browser. */
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import { until, type Receiver, type Relay } from './world.ts'

const PATTERN = new URL('../pages/pattern.html', import.meta.url).href

/** With `sound`, a tab that is shared has some. The computer itself stays silent either way. `more` are switches of Chromium's. */
export async function startBrowser({ sound = false, more = [] as string[] } = {}): Promise<Browser> {
  // The full browser, because the small headless one can't capture.
  return chromium.launch({
    channel: 'chromium',
    args: [
      '--no-proxy-server', '--auto-select-tab-capture-source-by-title=Contrail test pattern', '--autoplay-policy=no-user-gesture-required',
      ...(sound ? ['--disable-audio-output'] : []),
      ...more,
    ],
    // Playwright's own way to keep it silent takes the sound out of a shared tab as well.
    ignoreDefaultArgs: sound ? ['--mute-audio'] : [],
  })
}

const people = new WeakMap<Browser, Person[]>()

/** What the pages of this browser complained about, for the log of a test that failed. */
export function complaints(browser: Browser): string {
  return (people.get(browser) ?? []).flatMap(({ problems }) => problems.map(problem => `--- a page said\n${problem}\n`)).join('')
}

/** One person: a browser of their own, with its own keys. */
export class Person {
  readonly page: Page
  readonly #context: BrowserContext
  readonly problems: string[] = []

  private constructor(context: BrowserContext, page: Page) {
    this.#context = context
    this.page = page
    page.on('pageerror', error => this.problems.push(error.message))
    page.on('console', message => {
      if (message.type() === 'error') this.problems.push(message.text())
    })
  }

  static async arrive(browser: Browser): Promise<Person> {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, ignoreHTTPSErrors: true })
    // So that a test can break a connection the way a network does.
    await context.addInitScript(() => {
      const connections: RTCPeerConnection[] = []
      const Real = RTCPeerConnection
      const sockets: WebSocket[] = []
      const Socket = WebSocket
      window.WebSocket = class extends Socket { constructor(url: string | URL) { super(url); sockets.push(this) } }
      Object.assign(window, { sockets, connections, RTCPeerConnection: class extends Real { constructor(...given: [RTCConfiguration?]) { super(...given); connections.push(this) } } })
    })
    const person = new Person(context, await context.newPage())
    people.set(browser, [...(people.get(browser) ?? []), person])
    return person
  }

  /** Opens another tab with the test pattern, for sharing. A `busy` one takes many packets for each whole picture. */
  async openPattern({ busy = false } = {}): Promise<Page> {
    const pattern = await this.#context.newPage()
    await pattern.goto(busy ? `${PATTERN}#busy` : PATTERN)
    await this.page.bringToFront()
    return pattern
  }

  /** The same person with a second tab of the web sender. */
  async anotherTab(): Promise<Person> {
    const page = await this.#context.newPage()
    return new Person(this.#context, page)
  }

  /** The heading, which says what is going on. */
  title(): Promise<string> {
    return this.page.getByRole('heading', { level: 1 }).innerText()
  }

  async reads(text: RegExp, timeout?: number): Promise<void> {
    try {
      await until(`"${text.source}"`, async () => text.test(await this.title()), timeout)
    } catch (error) {
      throw new Error(`${(error as Error).message}. The page says: ${await this.title()}`)
    }
  }

  /** Goes to the relay's address and types the code from the display. */
  async typeCode(relay: Relay, receiver: Receiver, how: (code: string) => string = code => code): Promise<void> {
    const code = await until('a code', async () => (await receiver.status()).pairing.code)
    await this.page.goto(relay.origin)
    const field = this.page.locator('input:visible').first()
    await field.click()
    await this.page.keyboard.type(how(code), { delay: 20 })
  }

  /**
   * Opens the link in the QR code. The link says where the display is on the network, and a page that was not
   * loaded over https goes straight there. `via` keeps that, or takes it out so that everything goes through the relay.
   */
  async scan(receiver: Receiver, { via = 'relay', extra = '' }: { via?: 'relay' | 'network'; extra?: string } = {}): Promise<void> {
    const link = await until('a link', async () => (await receiver.status()).pairing.url)
    const url = via === 'network' ? link : link.replace(/&a=[^&#]*/g, '')
    await this.page.goto(url.replace('#', `${extra}#`))
  }

  async click(name: string | RegExp): Promise<void> {
    await this.page.getByRole('button', { name }).first().click()
  }

  /** Makes the page believe that its connection has failed. Returns how many it has made so far. */
  breakConnection(): Promise<number> {
    return this.page.evaluate(() => {
      const { connections } = window as unknown as { connections: RTCPeerConnection[] }
      const last = connections.at(-1)!
      Object.defineProperty(last, 'connectionState', { value: 'failed' })
      last.dispatchEvent(new Event('connectionstatechange'))
      return connections.length
    })
  }

  /** Nothing of what the page says goes out any more, as when somebody pulls the plug of the computer. */
  fallSilent(): Promise<void> {
    return this.page.evaluate(() => {
      for (const socket of (window as unknown as { sockets: WebSocket[] }).sockets) socket.send = () => {}
    })
  }

  /**
   * Leaves the page with sockets that look open and are dead, as after a laptop's sleep, and tells it that the
   * network is back. Returns how many sockets it has made so far.
   */
  sleepAndWake(): Promise<number> {
    return this.page.evaluate(() => {
      const { sockets } = window as unknown as { sockets: WebSocket[] }
      for (const socket of sockets) {
        socket.onmessage = null
        socket.send = () => {}
      }
      dispatchEvent(new Event('online'))
      return sockets.length
    })
  }

  sockets(): Promise<number> {
    return this.page.evaluate(() => (window as unknown as { sockets: WebSocket[] }).sockets.length)
  }

  see(text: string | RegExp): Promise<void> {
    return this.page.getByText(text).first().waitFor({ state: 'visible', timeout: 15_000 })
  }

  /** Chooses "Play a link" and gives an address. */
  async playLink(address: string): Promise<void> {
    await this.click(/play a link|link/i)
    await this.page.getByLabel('Address').fill(address)
    await this.click('Play it')
  }

  async leave(): Promise<void> {
    await this.#context.close()
  }
}
