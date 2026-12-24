/** People with a browser. */
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import { until, type Receiver, type Relay, ROOT } from './world.ts'

const PATTERN = `file://${ROOT}e2e/pages/pattern.html`

export async function startBrowser(): Promise<Browser> {
  // The full browser, because the small headless one can't capture.
  return chromium.launch({
    channel: 'chromium',
    args: ['--auto-select-tab-capture-source-by-title=Contrail test pattern', '--autoplay-policy=no-user-gesture-required'],
  })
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
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } })
    const page = await context.newPage()
    return new Person(context, page)
  }

  /** Opens another tab with the test pattern, for sharing. */
  async openPattern(): Promise<void> {
    const pattern = await this.#context.newPage()
    await pattern.goto(PATTERN)
    await this.page.bringToFront()
  }

  /** Goes to the relay's address and types the code from the display. */
  async typeCode(relay: Relay, receiver: Receiver, how: (code: string) => string = code => code): Promise<void> {
    const code = await until('a code', async () => (await receiver.status()).pairing.code)
    await this.page.goto(relay.origin)
    const field = this.page.locator('input:visible').first()
    await field.click()
    await this.page.keyboard.type(how(code), { delay: 20 })
  }

  async scan(receiver: Receiver): Promise<void> {
    const url = await until('a link', async () => (await receiver.status()).pairing.url)
    await this.page.goto(url)
  }

  async click(name: string | RegExp): Promise<void> {
    await this.page.getByRole('button', { name }).first().click()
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
