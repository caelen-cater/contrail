import type { App } from '../app.ts'
import { surfaceOf } from '../contrail/capture.ts'
import { sceneOf, type Content, type Scene } from '../state.ts'
import { fadeIn, h, reducedMotion, setText, show } from './dom.ts'

export interface Tv {
  readonly el: HTMLElement
  update(scene: Scene): void
  /** The box for the two digits, while the display shows them. */
  focus(): void
}

/**
 * A picture of the display, for the moments when it helps to see it: while it asks its question, and while this
 * browser's screen, camera or photo is on it. It shows what the real one shows, so that the two can be matched at a
 * glance. The rest of the time there is none.
 */
export function tv(app: App): Tv {
  const name = h('p', { class: 'tv-name' })
  const picture = h('div', { class: 'tv-picture', hidden: true, 'aria-hidden': 'true' })
  const { ask, number, updateAsk } = question(app)
  const screen = h('div', { class: 'tv-screen', onclick: () => {
    if (sceneOf(app.store.value) !== 'number') return
    // A phone opens its keyboard only for a tap, and not for a box that has the focus already.
    number.blur()
    number.focus()
  } }, picture, name, ask)
  const el = h('section', { class: 'tv', 'aria-label': 'On the display', hidden: true }, screen)

  let shown: Content | null = null
  let undo = () => {}

  function update(scene: Scene): void {
    const { device, status, showing, mine, connection } = app.store.value
    const asking = scene === 'approve' || scene === 'number'
    const content = (scene === 'mirror' || scene === 'remote') && showing && seen(showing) ? showing : null

    setText(name, device?.name ?? '')
    updateAsk(scene)
    if (content !== shown) {
      undo()
      undo = content ? fill(picture, content) : () => {}
      shown = content
      show(picture, content !== null)
      if (content) arrive(screen, picture)
    }
    const video = picture.querySelector('video')
    if (video && content && 'capture' in content) mine?.held ? video.pause() : void video.play().catch(() => {})
    el.classList.toggle('is-dim', Boolean(status?.hidden) || connection === 'down' || Boolean(mine?.held))
    el.classList.toggle('has-picture', content !== null)
    show(el, asking || content !== null)
  }

  return { el, update, focus: () => number.focus() }
}

/** Whether there is anything to show of it here. A film plays on the display and nowhere else. */
function seen(content: Content): boolean {
  // A whole screen has this page on it, and a picture of itself in that without end.
  if ('capture' in content) return !['monitor', 'unknown'].includes(surfaceOf(content.capture))
  return content.source === 'file' && content.file.type.startsWith('image/')
}

/** Puts a small version of what is shared on the picture. Returns how to take it down. */
function fill(picture: HTMLElement, content: Content): () => void {
  let release = () => {}
  if ('capture' in content) {
    // Firefox gives a video a stop for the Tab key, though there is nothing to do on this one.
    const video = h('video', { muted: true, playsinline: true, autoplay: true, tabindex: -1 })
    video.muted = true
    video.srcObject = content.capture.stream
    picture.replaceChildren(video)
    release = () => (video.srcObject = null)
  } else if (content.source === 'file') {
    const url = URL.createObjectURL(content.file)
    picture.replaceChildren(h('img', { src: url, alt: '' }))
    release = () => URL.revokeObjectURL(url)
  }
  return () => {
    release()
    picture.replaceChildren()
  }
}

/** How a picture comes to the display: the light crosses the screen once, and the picture is there. */
function arrive(screen: HTMLElement, picture: HTMLElement): void {
  if (reducedMotion()) return
  const light = h('i', { class: 'flight', 'aria-hidden': 'true' })
  screen.append(light)
  const { width, height } = screen.getBoundingClientRect()
  const flying = light.animate(
    [{ transform: `translate(0, ${height}px)` }, { transform: `translate(${width * 0.62}px, ${height * 0.8}px)`, offset: 0.55 }, { transform: `translate(${width + 16}px, 0)` }],
    { duration: 420, easing: 'cubic-bezier(0.7, 0, 0.84, 0)' },
  )
  flying.onfinish = flying.oncancel = () => light.remove()
  picture.animate([{ opacity: 0 }, { opacity: 0, offset: 0.6 }, { opacity: 1 }], { duration: 620, easing: 'ease-out' })
}

/** The question as the display shows it. With a number, the digits are typed right where they are read. */
function question(app: App): { ask: HTMLElement; number: HTMLInputElement; updateAsk(scene: Scene): void } {
  const who = h('span', { class: 'ask-name' })
  const title = h('p', { class: 'ask-title' }, who, ' wants to share here')
  const number = h('input', {
    class: 'ask-number', type: 'text', inputmode: 'numeric', pattern: '[0-9]*', maxlength: 2, autocomplete: 'off',
    enterkeyhint: 'done', 'aria-label': 'Number on the display', 'aria-describedby': 'number-problem',
    oninput: () => {
      number.value = number.value.replace(/\D/g, '')
      drawDigits()
      if (number.value.length === 2) void app.answer(number.value)
    },
  })
  // The digits of the typeface are of many widths, so each is drawn in a place of its own, and the box to type in is where both are.
  const places = [h('i', {}), h('i', {})]
  const digits = h('div', { class: 'ask-digits' }, number, h('span', { class: 'ask-places', 'aria-hidden': 'true' }, ...places))
  const drawDigits = () => places.forEach((place, at) => setText(place, number.value[at] ?? ''))
  const problem = h('p', { id: 'number-problem', class: 'ask-problem', 'aria-live': 'assertive' })
  const trail = h('i', {})
  const light = h('b', {})
  const ask = h('div', { class: 'ask' }, h('p', { class: 'ask-kicker' }, 'Someone new'), title, digits, problem,
    h('div', { class: 'ask-time', 'aria-hidden': 'true' }, trail, light))
  let running: Animation[] = []
  let until = 0
  let last: Scene | null = null

  return {
    ask, number,
    updateAsk(scene) {
      const { approval, me, numberWrong, checkingNumber } = app.store.value
      const visible = scene === 'approve' || scene === 'number'
      show(ask, visible)
      if (!visible) {
        for (const animation of running) animation.cancel()
        running = []
        until = 0
        last = scene
        return
      }
      setText(who, me)
      show(digits, scene === 'number')
      number.readOnly = checkingNumber
      setText(problem, numberWrong ? 'That is not the number. Look again.' : '')
      number.setAttribute('aria-invalid', String(numberWrong))
      if (numberWrong && number.value.length === 2) {
        number.value = ''
        number.focus()
      }
      if (scene !== last) {
        number.value = ''
        fadeIn(ask, 12)
        last = scene
      }
      drawDigits()
      if (approval?.state === 'asking' && approval.until !== until) {
        until = approval.until
        for (const animation of running) animation.cancel()
        const left = Math.max(0, until - performance.now())
        const share = Math.min(1, left / 60_000)
        running = [
          trail.animate([{ transform: `scaleX(${share})` }, { transform: 'scaleX(0)' }], { duration: left, fill: 'forwards' }),
          light.animate([{ transform: `translateX(${(share - 1) * 100}%)` }, { transform: 'translateX(-100%)' }], { duration: left, fill: 'forwards' }),
        ]
      }
    },
  }
}
