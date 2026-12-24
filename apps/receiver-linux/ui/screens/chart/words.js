import { codeElement } from '../../lib/runtime.js'
import { el, shrinkToFit } from './dom.js'
import { morse } from './morse.js'

const LONG_NAME = 32    // characters that fit on one line at full size

/** What the label says in place of a code: a headline, and what to do about it. */
function trouble({ problem, qr, site }) {
  return {
    offline: ['No connection right now', `${site ?? 'The server'} can’t be reached. There will be a code here again as soon as it can.`],
    connecting: ['Nearly ready', 'A code will be here in a moment.'],
    locked: ['Too many wrong codes', qr ? 'Scanning still works, or try typing again in 15 minutes.' : 'Try typing again in 15 minutes.'],
  }[problem] ?? ['No code right now', 'This screen will show one again as soon as it can.']
}

/**
 * The label: whose screen this is, and its code or what is in the way of one, over a rule. The owner can hide the
 * name: the rest then starts where the name would, and a label that had nothing but the name says what the screen is for.
 */
export function labelWords({ name, pairing, show }) {
  const { problem, qr, code } = pairing
  const named = show?.name !== false
  const rule = el('hr')
  if (qr && !code && !problem) return [headline(named ? name : 'Share your screen'), rule]
  const title = named ? [el('h2', name.length > LONG_NAME ? 'long' : '', name)] : []
  if (code && !problem) return [...title, ident(code), rule]
  const [what, help] = trouble(pairing)
  return [...title, headline(what), el('p', '', help), rule]
}

const headline = text => el('h1', '', text)

function ident(code) {
  const letters = code.join('').length
  const node = codeElement(code, letters > 7 ? 'long' : '')
  node.style.setProperty('--letters', letters)
  for (const group of node.querySelectorAll('.code-group')) {
    group.replaceChildren(...[...group.textContent].map(letter => el('span', 'letter', letter, morse(letter))))
  }
  return node
}

/** The legend: what to do. Empty when there is nothing to do. `named` is false when the owner hid the display's name. */
export function legendWords({ problem, qr, code, site }, named = true) {
  const typed = code && !problem
  const app = el('b', '', 'Contrail app')
  if (qr && !site) return ['Scan this with the ', app, ', on the same network']
  if (qr && typed) return ['Scan this, or go to ', address(site), ' and type the code']
  // The label says "Share your screen" in place of the name, and once is enough.
  if (qr && !named && !code && !problem) return ['Scan this to start']
  if (qr) return ['Scan this to share your screen']
  if (typed && site) return ['Go to ', address(site), ' and type the code']
  if (typed) return ['Open the ', app, ' and type the code']
  return []
}

/**
 * The place to go, on a line of its own. A bare host name is set as a name. With a scheme, a port or numbers it is
 * an address, which somebody copies letter by letter: that one is in parts, the scheme first.
 */
function address(site) {
  if (!/[:/]|\d\.\d/.test(site)) return el('b', 'site', ...site.split(/(?<=\.)/).flatMap(part => [part, el('wbr')]))
  return el('b', 'site address', ...site.split(/(?<=:\/\/)/).map(part => el('span', '', part)))
}

/** How small the place to go may get, as a share of what the stylesheet gives it, before it takes a second line. */
const SMALLEST = 0.56
/** And how small an address may get on lines of its own, before it breaks wherever it has to. */
const SMALLEST_PART = 0.4

/**
 * Sets the place to go as large as its line allows. One that would get too small breaks instead: a host name after a
 * dot, an address between its parts, and that is then as large as its longest part allows.
 */
export function fitAddress(site) {
  const room = site.clientWidth
  site.style.whiteSpace = 'nowrap'
  if (shrinkToFit(site, room, SMALLEST)) return
  const parts = [...site.querySelectorAll('span')]
  if (parts.length) {
    site.style.fontSize = ''
    const widest = Math.max(...parts.map(part => part.offsetWidth))
    const size = parseFloat(getComputedStyle(site).fontSize)
    site.style.fontSize = `${size * Math.max(SMALLEST_PART, Math.min(1, (room - 1) / widest))}px`
  }
  site.style.whiteSpace = ''
}
