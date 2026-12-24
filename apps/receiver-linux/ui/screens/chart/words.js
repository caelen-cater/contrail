import { codeElement } from '../../lib/runtime.js'
import { el } from './dom.js'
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

/** The label: whose screen this is, and its code or what is in the way of one, over a rule. */
export function labelWords({ name, pairing }) {
  const { problem, qr, code } = pairing
  const rule = el('hr')
  if (qr && !code && !problem) return [headline(name), rule]
  const title = el('h2', name.length > LONG_NAME ? 'long' : '', name)
  if (code && !problem) return [title, ident(code), rule]
  const [what, help] = trouble(pairing)
  return [title, headline(what), el('p', '', help), rule]
}

const headline = text => el('h1', '', text)

function ident(code) {
  const letters = code.join('').length
  const node = codeElement(code, letters > 7 ? 'long' : '')
  node.style.setProperty('--letters', letters)
  for (const group of node.children) {
    group.replaceChildren(...[...group.textContent].map(letter => el('span', 'letter', letter, morse(letter))))
  }
  return node
}

/** The legend: what to do. Empty when there is nothing to do. */
export function legendWords({ problem, qr, code, site }) {
  const typed = code && !problem
  const app = el('b', '', 'Contrail app')
  if (qr && !site) return ['Scan this with the ', app, ', on the same network']
  if (qr && typed) return ['Scan this, or go to ', address(site), ' and type the code']
  if (qr) return ['Scan this to share your screen']
  if (typed && site) return ['Go to ', address(site), ' and type the code']
  if (typed) return ['Open the ', app, ' and type the code']
  return []
}

/** The place to go, on a line of its own. One that is too long for it breaks after a dot. */
function address(site) {
  const node = el('b', 'site', ...site.split(/(?<=\.)/).flatMap(part => [part, el('wbr')]))
  node.style.setProperty('--letters', site.length)
  return node
}
