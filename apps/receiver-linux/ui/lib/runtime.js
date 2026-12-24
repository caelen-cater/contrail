import { qrSvg } from './qr.js'

const $ = id => document.getElementById(id)
const el = (tag, className, text) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))

const TRANSITION_LIMIT = 1200
const DRIFT_EVERY = 70_000

/**
 * Runs the display. `link` is `{ subscribe(onState), act(action) }`: the real
 * receiver in index.html, a fake one in preview.html.
 */
export function start(link) {
  let state = null
  let mounted = null     // { id, instance }
  let covered = false    // the display is black, ready for video
  let running = null     // the transition in progress
  let settle = Promise.resolve()

  link.subscribe(next => {
    const first = !state
    state = next
    settle = settle.then(() => apply(first)).catch(error => console.error(error))
  })
  setInterval(drift, DRIFT_EVERY)

  async function apply(first) {
    document.documentElement.dataset.layer = state.layer
    document.documentElement.dataset.phase = state.phase
    await mountScreen()
    renderCorner()
    renderNotice()
    renderApproval(state.approval, link, state)

    const wantCovered = state.phase !== 'home'
    if (first && !wantCovered) {
      await arriveNow()
    } else if (wantCovered && !covered) {
      covered = true
      await transition(() => depart())
      link.act({ type: 'covered' })
    } else if (!wantCovered && covered) {
      covered = false
      await transition(() => arrive())
      link.act({ type: 'uncovered' })
    }
    mounted?.instance.update(state)
    renderCurtainLabel()
  }

  async function mountScreen() {
    const id = state.layer === 'full' ? state.screen : null
    if (id === (mounted?.id ?? null)) return
    mounted?.instance.unmount()
    mounted = null
    $('screen').replaceChildren()
    if (!id) return
    const [module] = await Promise.all([import(`../screens/${id}/screen.js`), loadStyle(id)])
    const root = el('section', `screen screen-${id}`)
    $('screen').append(root)
    mounted = { id, instance: module.default.mount(root, state) }
  }

  /** Runs a transition, but never lets a stuck one hold up a cast. */
  async function transition(run) {
    running = run()
    await Promise.race([running, wait(TRANSITION_LIMIT)])
    running = null
  }

  async function depart() {
    if (mounted) await mounted.instance.depart(state.cast)
    else await sweep('in')
    showCurtain()
  }

  async function arrive() {
    renderCurtainLabel(true)
    if (mounted) {
      hideCurtain()
      await mounted.instance.arrive(state)
    } else {
      await sweep('out')
      hideCurtain()
    }
  }

  async function arriveNow() {
    if (mounted) await transition(() => mounted.instance.arrive(state))
  }

  function showCurtain() {
    $('curtain').hidden = false
    $('curtain').className = 'closed'
  }

  function hideCurtain() {
    $('curtain').hidden = true
    $('curtain').className = ''
  }

  /** The transition over someone else's page: a black panel led by a bright edge. */
  async function sweep(direction) {
    const curtain = $('curtain')
    curtain.hidden = false
    curtain.className = direction === 'in' ? 'open' : 'closed'
    await nextFrame()
    const panel = curtain.querySelector('.curtain-panel')
    const done = new Promise(resolve => panel.addEventListener('transitionend', resolve, { once: true }))
    curtain.className = direction === 'in' ? 'closing' : 'opening'
    await done
  }

  function renderCurtainLabel(clear = false) {
    const label = $('curtain').querySelector('.curtain-label')
    const show = !clear && covered && state.phase === 'starting' && state.cast?.by
    label.hidden = !show
    if (show) label.textContent = state.cast.by
  }

  function renderCorner() {
    const corner = $('corner')
    const { overlay, pairing, layer, phase } = state
    const show = layer === 'overlay' && phase === 'home' && overlay.qr && (pairing.qr || pairing.code)
    corner.hidden = !show
    if (!show) return
    corner.className = `${overlay.corner} ${overlay.size}`
    const parts = []
    if (pairing.qr) parts.push(qrSvg(pairing.qr, { quiet: 2 }))
    const words = el('div', 'corner-words')
    words.append(el('div', 'corner-title', 'Share your screen'))
    if (pairing.code) words.append(codeElement(pairing.code, 'corner-code'))
    if (pairing.site) words.append(el('div', 'corner-site', pairing.site))
    parts.push(words)
    corner.replaceChildren(...parts)
  }

  function renderNotice() {
    const box = $('notice')
    box.hidden = !state.notice
    if (!state.notice) return
    box.className = state.notice.tone
    box.textContent = state.notice.text
  }

  let driftStep = 0
  function drift() {
    const steps = [[0, 0], [6, 3], [3, 8], [-5, 5], [-7, -2], [-2, -7], [5, -5]]
    const [x, y] = steps[++driftStep % steps.length]
    for (const node of document.querySelectorAll('[data-drift], #corner')) node.style.translate = `${x}px ${y}px`
  }
}

/** The typed code, in two groups, read out letter by letter. */
export function codeElement(code, className = '') {
  const node = el('div', `code ${className}`.trim())
  node.setAttribute('role', 'text')
  node.setAttribute('aria-label', code.join('').split('').join(' '))
  for (const group of code) node.append(el('span', 'code-group', group))
  return node
}

function loadStyle(id) {
  const href = new URL(`../screens/${id}/screen.css`, import.meta.url).href
  if (document.querySelector(`link[href="${href}"]`)) return
  return new Promise((resolve, reject) => {
    const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href })
    link.onload = resolve
    link.onerror = reject
    document.head.append(link)
  })
}

let promptFor = null
let promptTimer = null

function renderApproval(approval, link, state) {
  const box = $('approval')
  if (!approval) {
    promptFor = null
    clearInterval(promptTimer)
    box.classList.remove('up')
    box.hidden = true
    return
  }
  const key = `${approval.id}:${approval.waiting}:${approval.number ?? ''}`
  if (promptFor === key) return
  promptFor = key

  const card = el('div', 'approval-card')
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-modal', 'true')
  card.append(el('p', 'approval-kicker', approval.waiting ? `Someone new, and ${approval.waiting} more waiting` : 'Someone new'))
  card.append(el('h2', '', `${approval.name} wants to share here`))

  if (approval.method === 'number') {
    card.append(el('div', 'approval-number', approval.number))
    card.append(el('p', 'approval-help', `Type this number on ${approval.name} to let it in.`))
  } else {
    const row = el('div', 'approval-buttons')
    const answer = (allow, remember) => () => link.act({ type: 'approve', id: approval.id, allow, remember })
    const buttons = [
      ['Allow', 'primary', answer(true, true)],
      ['Just this once', '', answer(true, false)],
      ["Don't allow", '', answer(false, false)],
    ]
    for (const [text, className, onclick] of buttons) {
      const button = el('button', className, text)
      button.onclick = onclick
      row.append(button)
    }
    card.append(row)
    if (!state.input) card.append(el('p', 'approval-help', 'Use a remote or a keyboard to answer.'))
  }

  const bar = el('div', 'approval-time')
  bar.append(el('i'))
  card.append(bar)
  const total = Math.max(1, approval.expiresAt - Date.now())
  clearInterval(promptTimer)
  promptTimer = setInterval(() => {
    const left = Math.max(0, approval.expiresAt - Date.now())
    bar.firstChild.style.transform = `scaleX(${left / total})`
  }, 1000)

  box.replaceChildren(card)
  box.hidden = false
  requestAnimationFrame(() => box.classList.add('up'))
  card.querySelector('button')?.focus()
}

document.addEventListener('keydown', event => {
  const buttons = [...document.querySelectorAll('#approval:not([hidden]) button')]
  if (!buttons.length) return
  const at = buttons.indexOf(document.activeElement)
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
  if (step) {
    event.preventDefault()
    buttons[(Math.max(at, 0) + step + buttons.length) % buttons.length].focus()
  } else if (event.key === 'Escape') {
    buttons.at(-1).click()
  } else if (event.key === 'Select' || event.key === 'OK') {
    (buttons[at] ?? buttons[0]).click()
  }
})
