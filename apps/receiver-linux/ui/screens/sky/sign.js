import { qrSvg } from '../../lib/qr.js'
import { codeElement } from '../../lib/runtime.js'

const OUT = 160       // what is out of date leaves
const IN = 300        // and what replaces it arrives
const CAPITAL = .69   // the height of a capital in ems, as in screen.css

/** The parts of the sign. `says` is a part in one string, empty when there is nothing to show. */
const PARTS = {
  name: {
    says: ({ name }) => name,
    draw(node, { name }) { node.textContent = name },
  },
  text: {
    says: ({ pairing }) => JSON.stringify(wording(pairing)),
    draw(node, { pairing }) { node.replaceChildren(...textElements(wording(pairing))) },
  },
  code: {
    says: ({ pairing }) => pairing.code?.join(' ') ?? '',
    draw(node, { pairing }) { node.replaceChildren(...(pairing.code ? [letters(pairing.code)] : [])) },
  },
  qr: {
    says: ({ pairing }) => pairing.qr?.rows.join() ?? '',
    draw(node, { pairing }) { node.replaceChildren(...(pairing.qr ? [qrSvg(pairing.qr)] : [])) },
  },
}

/** The name, the words, the code and the QR code. */
export function sign(box) {
  const nodes = Object.fromEntries(Object.keys(PARTS).map(part => [part, box.querySelector(`.sky-${part}`)]))
  const calm = matchMedia('(prefers-reduced-motion: reduce)')
  let state = null
  let shown = {}
  let leaving = null   // the parts on their way out, and their animations

  const outdated = () => Object.keys(PARTS).filter(part => PARTS[part].says(state) !== shown[part])

  function draw(parts) {
    for (const part of parts) {
      PARTS[part].draw(nodes[part], state)
      shown[part] = PARTS[part].says(state)
    }
    box.dataset.has = ['code', 'qr'].filter(part => shown[part]).join(' ')
    fit()
  }

  /**
   * Letters are of all widths, so how large a code can be is measured. One that
   * is too long for its line gets narrower letters first, and smaller ones after.
   */
  function fit() {
    const code = nodes.code.querySelector('.code')
    if (!code?.offsetWidth) return
    const size = () => parseFloat(getComputedStyle(code).fontSize)
    const measure = () => code.style.setProperty('--ems', code.getBoundingClientRect().width / size())
    code.style.fontStretch = '100%'
    measure()
    const largest = nodes.code.offsetHeight / CAPITAL
    code.style.fontStretch = `${Math.max(76, 100 * size() / largest)}%`
    measure()
  }

  function show(next, { lively }) {
    state = next
    if (!lively) return settle()
    if (leaving || !outdated().length) return   // What comes up is read from `state` once the old parts are gone.
    const parts = outdated().filter(part => shown[part] && !passes(part))
    leaving = { parts, animations: parts.map(part => leave(nodes[part])) }
    Promise.all(leaving.animations.map(animation => animation.finished)).then(bring, () => {})
  }

  function bring() {
    const { parts: gone, animations } = leaving
    const fresh = outdated()
    const old = nodes.code.querySelector('.code')
    const light = fresh.includes('code') && passes('code')
    draw(fresh)
    for (const animation of animations) animation.cancel()
    leaving = null
    for (const part of new Set([...gone, ...fresh])) {
      if (part === 'code' && light) passLight(nodes.code, old)
      else enter(nodes[part], { still: calm.matches || part === 'qr', delay: part === 'qr' && light ? IN : 0 })
    }
  }

  /** A new code does not wait for the old one to leave: a light passes over it, and leaves the new one behind. */
  const passes = part => part === 'code' && Boolean(PARTS.code.says(state)) && !calm.matches

  function settle() {
    for (const animation of leaving?.animations ?? []) animation.cancel()
    leaving = null
    draw(outdated())
  }

  /** Fades all the words out and in again, to change their colour unseen. */
  async function recolour(change) {
    const words = nodes.name.parentElement
    const out = words.animate({ opacity: 0 }, { duration: IN / 2, fill: 'forwards' })
    await out.finished
    change()
    out.cancel()
    words.animate({ opacity: [0, 1] }, IN / 2)
  }

  return { show, fit, recolour }
}

function leave(node) {
  return node.animate({ opacity: 0 }, { duration: OUT, easing: 'ease-in', fill: 'forwards' })
}

function enter(node, { still, delay }) {
  node.animate(
    { opacity: [0, 1], transform: [still ? 'none' : 'translateY(2.4vmin)', 'none'] },
    { duration: IN, delay, easing: 'cubic-bezier(.2, .7, .2, 1)', fill: 'backwards' },
  )
}

function wording({ code, qr, site, problem }) {
  if (problem === 'offline') return { lead: 'No connection right now', more: `${site ?? 'The server'} can’t be reached. There will be a code here again as soon as it can.` }
  if (problem === 'locked') {
    return { lead: 'Too many wrong codes', more: qr ? 'Scanning still works, or try typing again in 15 minutes.' : 'Try typing again in 15 minutes.' }
  }
  if (problem === 'connecting' || !(code || qr)) return { lead: 'Getting a code', more: 'It will be here in a moment.' }
  if (qr && !site) return { lead: `Scan this with the Contrail app, on the same network${code ? ', or type the code there' : ''}` }
  if (!site) return { lead: 'Open the Contrail app on the same network and type the code' }
  if (!code) return { lead: 'Scan this to share your screen here' }
  return { lead: qr ? 'Scan this, or go to' : 'Go to', site, then: 'and type the code' }
}

function textElements({ lead, site, then, more }) {
  const first = element('p', 'sky-lead', lead)
  if (site) {
    const where = element('b', '', site)
    where.style.setProperty('--letters', site.length)
    first.append(element('br'), where, ' ', element('span', '', then))
  }
  return more ? [first, element('p', 'sky-more', more)] : [first]
}

function letters(code) {
  const node = codeElement(code)
  let nth = 0
  for (const group of node.children) {
    group.replaceChildren(...[...group.textContent].map(letter => {
      const span = element('span', '', letter)
      span.style.setProperty('--nth', nth++)
      return span
    }))
  }
  node.style.setProperty('--letters', nth)
  return node
}

function passLight(box, old) {
  const node = box.querySelector('.code')
  const light = element('div', 'sky-pass')
  node.classList.add('coming')
  box.append(light)
  if (old) {
    old.className = 'code leaving'
    old.setAttribute('aria-hidden', 'true')
    light.before(old)
  }
  Promise.allSettled(box.getAnimations({ subtree: true }).map(animation => animation.finished)).then(() => {
    old?.remove()
    light.remove()
    node.classList.remove('coming')
  })
}

function element(tag, className = '', text = '') {
  return Object.assign(document.createElement(tag), { className, textContent: text })
}
