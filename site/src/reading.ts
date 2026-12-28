// What the pages for reading have besides their words: a button that copies a sample, and on /status the question
// to the service. Both are niceties. The pages say everything without them.
import { ask, words } from './status.ts'

for (const figure of document.querySelectorAll<HTMLElement>('figure.code')) {
  const code = figure.querySelector('code')
  if (!code || !navigator.clipboard) continue
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = 'Copy'
  let back: ReturnType<typeof setTimeout> | undefined
  button.addEventListener('click', () => {
    void navigator.clipboard.writeText(code.textContent ?? '').then(
      () => { button.textContent = 'Copied' },
      () => { button.textContent = 'Not copied' },
    ).then(() => {
      button.classList.add('done')
      clearTimeout(back)
      back = setTimeout(() => { button.textContent = 'Copy'; button.classList.remove('done') }, 1800)
    })
  })
  figure.append(button)
}

const asked = document.querySelector<HTMLElement>('.asked')
if (asked) {
  const light = asked.querySelector<HTMLElement>('.light')!
  const said = asked.querySelector<HTMLElement>('.said')!
  const more = asked.querySelector<HTMLElement>('.more')!
  const facts = asked.querySelector<HTMLElement>('.facts')!
  const again = asked.querySelector<HTMLButtonElement>('.again')!
  const look = async (): Promise<void> => {
    again.disabled = true
    light.dataset.state = 'asking'
    said.textContent = 'Asking the service.'
    more.textContent = ''
    facts.hidden = true
    const told = words(await ask(fetch.bind(globalThis), () => performance.now(), navigator.onLine))
    light.dataset.state = told.good ? 'today' : 'bad'
    said.textContent = told.said
    more.textContent = told.more
    facts.replaceChildren(...told.facts.flatMap(([name, value]) => {
      const term = document.createElement('dt'), fact = document.createElement('dd')
      term.textContent = name
      fact.textContent = value
      return [term, fact]
    }))
    facts.hidden = told.facts.length === 0
    again.disabled = false
  }
  asked.hidden = false
  again.addEventListener('click', () => { void look() })
  void look()
}
