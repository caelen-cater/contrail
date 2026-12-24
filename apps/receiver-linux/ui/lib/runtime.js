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
 *
 * What people see is one of three things: the home screen, black, or the cast.
 * Every way between two of them goes through black, because that is where the
 * video can be put in place or taken away without anyone noticing.
 */
export function start(link) {
  let state = null
  let mounted = null    // { id, instance }
  let shown = null      // 'home', 'black' or 'cast'
  let moving = false

  link.subscribe(next => {
    state = next
    document.documentElement.dataset.layer = state.layer
    document.documentElement.dataset.phase = state.phase
    document.documentElement.dataset.video = state.video ?? 'below'
    renderCorner()
    renderNotice()
    renderApproval(state.approval, link, state)
    move().catch(error => console.error(error))
  })
  setInterval(drift, DRIFT_EVERY)

  const target = () => ({ home: 'home', starting: 'black', live: 'cast', ending: 'black' })[state.phase] ?? 'home'

  /** Goes one step at a time towards what the latest state asks for. */
  async function move() {
    if (moving) return
    moving = true
    try {
      if ((await mountScreen()) && shown === 'home') await limit(mounted.instance.arrive(state))
      for (;;) {
        const goal = target()
        if (shown === goal) break
        document.documentElement.dataset.shown = 'moving'
        if (shown === null && goal === 'home') await limit(mounted?.instance.arrive(state))
        else if (shown === null) showCurtain()
        else if (shown === 'home') await depart()
        else if (shown === 'cast') await cover()
        else if (goal === 'home') await arrive()
        else await uncover()
        shown = shown === 'black' || (shown === null && goal === 'home') ? goal : 'black'
        document.documentElement.dataset.shown = shown
        link.act({ type: 'shown', what: shown })
        await mountScreen()
      }
    } finally {
      moving = false
    }
    mounted?.instance.update(state)
    renderCurtainLabel()
    renderImage(link)
  }

  /** Resolves to true when there is a new screen, which still has to arrive. */
  async function mountScreen() {
    const id = state.layer === 'full' ? state.screen : null
    if (id === (mounted?.id ?? null)) return false
    mounted?.instance.unmount()
    mounted = null
    $('screen').replaceChildren()
    if (!id) return false
    const [module] = await Promise.all([import(`../screens/${id}/screen.js`), loadStyle(id)])
    const root = el('section', `screen screen-${id}`)
    $('screen').append(root)
    mounted = { id, instance: module.default.mount(root, state) }
    return true
  }

  /** A stuck transition must never hold up a cast. */
  const limit = running => Promise.race([running, wait(TRANSITION_LIMIT)])

  async function depart() {
    if (mounted) await limit(mounted.instance.depart(state.cast))
    else await limit(sweep('in'))
    showCurtain()
  }

  async function arrive() {
    renderCurtainLabel(true)
    if (mounted) {
      hideCurtain()
      await limit(mounted.instance.arrive(state))
    } else {
      await limit(sweep('out'))
      hideCurtain()
    }
  }

  /** The video is in place under the black. When it is above the page there is nothing to do. */
  async function uncover() {
    renderCurtainLabel(true)
    if (state.video !== 'above') await limit(fade('clear'))
  }

  async function cover() {
    if (state.video !== 'above') await limit(fade('closed'))
    renderImage(link, true)
  }

  function showCurtain() {
    $('curtain').hidden = false
    $('curtain').className = 'closed'
  }

  function hideCurtain() {
    $('curtain').hidden = true
    $('curtain').className = ''
  }

  function change(className, property) {
    const panel = $('curtain').querySelector('.curtain-panel')
    return new Promise(resolve => {
      const done = event => {
        if (event.target !== panel || event.propertyName !== property) return
        panel.removeEventListener('transitionend', done)
        resolve()
      }
      panel.addEventListener('transitionend', done)
      $('curtain').className = className
    })
  }

  const fade = to => change(to === 'clear' ? 'closed clear' : 'closed', 'opacity')

  /** The transition over someone else's page: a black panel led by a bright edge. */
  async function sweep(direction) {
    $('curtain').hidden = false
    $('curtain').className = direction === 'in' ? 'open' : 'closed'
    await nextFrame()
    await change(direction === 'in' ? 'closing' : 'opening', 'transform')
  }

  function renderCurtainLabel(clear = false) {
    const label = $('curtain').querySelector('.curtain-label')
    const show = !clear && shown === 'black' && state.phase === 'starting' && state.cast?.by
    label.hidden = !show
    if (show) label.textContent = state.cast.by
  }

  /** Still pictures are shown by the page itself. */
  function renderImage(link, remove = false) {
    const url = remove ? null : state.cast?.image
    let image = document.getElementById('image')
    if (!url) return image?.remove()
    if (image?.dataset.url === url) return
    image?.remove()
    image = el('img')
    image.id = 'image'
    image.alt = ''
    image.dataset.url = url
    image.onload = () => link.act({ type: 'image', url, ok: true })
    image.onerror = () => link.act({ type: 'image', url, ok: false })
    image.src = url
    document.body.prepend(image)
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
