import type { Settings } from '../bridge.ts'
import { combination } from '../keys.ts'
import type { Store } from '../state.ts'
import { codeText, h, icon, setText, show } from './common.ts'
import { written } from './code-field.ts'
import type { Panel } from './panels.ts'

// ---------------------------------------------------------------- this computer as a display

export function receivePanel(store: Store): Panel {
  const on = h('button', { type: 'button', class: 'big', onclick: () => store.bridge.receive(true) }, h('span', {}, 'Open the home screen'), icon('display'))
  const off = h('button', { type: 'button', class: 'big stop', onclick: () => store.bridge.receive(false) }, h('span', {}, 'Stop being a display'), icon('stop'))
  const code = codeText({ class: 'code own-code', role: 'text' })
  const site = h('p', { class: 'own-site' })
  const card = h('div', { class: 'own' }, site, code.el)
  const more = h('button', { type: 'button', class: 'second', onclick: () => store.bridge.openDisplaySettings() }, 'Settings of this display')
  return {
    el: h('div', { class: 'panel' }, card, on, off, more),
    update() {
      const { receiving } = store.value
      const running = receiving.state === 'on'
      const chars = receiving.code
      show(on, receiving.state === 'off' && !receiving.missing)
      show(off, receiving.state !== 'off')
      show(more, running)
      show(card, running && chars !== null)
      if (chars) {
        code.set(written(chars))
        code.el.setAttribute('aria-label', `Code ${[...chars].join(' ')}`)
        setText(site, `Go to ${receiving.site ?? store.value.view.site} and enter`)
        code.fit()
      }
    },
  }
}

// ---------------------------------------------------------------- settings

type Field = keyof Settings

export function settingsPanel(store: Store): Panel {
  const { bridge } = store
  const problems = new Map<Field, HTMLElement>()
  let settings: Settings | null = null

  async function change(next: Partial<Settings>): Promise<void> {
    const answer = await bridge.changeSettings(next)
    settings = answer.settings
    for (const [field, problem] of problems) {
      setText(problem, answer.wrong[field] ?? '')
      show(problem, field in answer.wrong)
    }
    // What was wrong stays in its box, to be mended.
    fill(new Set(Object.keys(answer.wrong)))
  }

  const problemOf = (field: Field) => {
    const problem = h('p', { class: 'problem', hidden: true, id: `${field}-problem`, 'aria-live': 'polite' })
    problems.set(field, problem)
    return problem
  }
  const text = (field: 'name' | 'relay', label: string, about: string, more: Record<string, string | number>) => {
    const input = h('input', {
      id: field, class: 'line-input', type: 'text', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', 'aria-describedby': `${field}-about ${field}-problem`, ...more,
      onchange: () => void change({ [field]: input.value.trim() }),
      onkeydown: (event: KeyboardEvent) => event.key === 'Enter' && input.blur(),
    })
    return { input, el: h('div', { class: 'field' }, h('label', { for: field, class: 'field-label' }, label), input, problemOf(field), h('p', { id: `${field}-about`, class: 'why' }, about)) }
  }
  const toggle = (field: 'sound' | 'autostart', label: string, about: string | HTMLElement) => {
    const input = h('input', { id: field, type: 'checkbox', class: 'switch', role: 'switch', onchange: () => void change({ [field]: input.checked }) })
    return { input, el: h('div', { class: 'field is-switch' }, h('label', { for: field }, h('span', { class: 'field-label' }, label), h('span', { class: 'why' }, about)), input, problemOf(field)) }
  }

  const name = text('name', 'Displays call this computer', 'They show it when they ask whether to let you in.', { maxlength: 64 })
  const relay = text('relay', 'Site next to the codes', 'Your displays say it next to their code. Change it if you run a site of your own.', { placeholder: 'contrail.sh', maxlength: 255, inputmode: 'url' })
  const sound = toggle('sound', 'Send the sound too', 'What this computer plays goes with its screen.')
  const waits = h('span', {}, 'It waits in the corner with the other small icons.')
  const autostart = toggle('autostart', 'Open when I sign in', waits)
  const hotkey = h('input', {
    id: 'hotkey', class: 'line-input keys', type: 'text', readonly: true, placeholder: 'None', 'aria-describedby': 'hotkey-about hotkey-problem',
    onkeydown: (event: KeyboardEvent) => {
      if (event.key === 'Tab') return
      event.preventDefault()
      if (event.key === 'Backspace' || event.key === 'Delete') return void change({ hotkey: '' })
      const keys = combination(event)
      if (keys) void change({ hotkey: keys })
    },
  })
  const aboutKeys = h('p', { id: 'hotkey-about', class: 'why' }, 'They work in every program. Click the box and press them. Backspace takes them away.')
  const keys = h('div', { class: 'field' }, h('label', { for: 'hotkey', class: 'field-label' }, 'Keys that stop sharing'), hotkey, problemOf('hotkey'), aboutKeys)

  const known = h('ul', { class: 'known forgettable' })
  const knownPart = h('div', { class: 'field' }, h('h2', {}, 'Displays that know this computer'), known)
  let drawn = ''

  function fill(except: ReadonlySet<string> = new Set()): void {
    if (!settings) return
    if (!except.has('name')) name.input.value = settings.name
    if (!except.has('relay')) relay.input.value = settings.relay
    hotkey.value = settings.hotkey.replaceAll('+', ' + ')
    sound.input.checked = settings.sound
    autostart.input.checked = settings.autostart
  }

  void bridge.settings().then(now => {
    settings = now
    fill()
  })
  void bridge.surroundings().then(({ tray, keysFromDesktop }) => {
    if (!tray) setText(waits, 'Its window opens, because this desktop has no place for small icons.')
    if (keysFromDesktop) setText(aboutKeys, 'Your desktop gives them out. It may ask you when you first share something, and the last word is in its own keyboard settings.')
  })

  return {
    el: h('div', { class: 'panel settings' }, name.el, relay.el, sound.el, autostart.el, keys, knownPart, h('p', { class: 'why version' }, `Contrail ${bridge.version}`)),
    update() {
      const displays = store.value.view.displays.filter(display => display.known)
      show(knownPart, displays.length > 0)
      const key = JSON.stringify(displays.map(({ id, name }) => [id, name]))
      if (key === drawn) return
      drawn = key
      known.replaceChildren(...displays.map(display => {
        const title = display.name ?? 'A display without a name'
        return h('li', {}, h('span', {}, title), h('button', {
          type: 'button', class: 'text-button', 'aria-label': `Forget ${title}`, onclick: () => bridge.ask({ do: 'forget', id: display.id }),
        }, 'Forget'))
      }))
    },
  }
}
