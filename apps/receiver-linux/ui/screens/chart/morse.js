import { el } from './dom.js'

const MORSE = Object.fromEntries(`A.- B-... C-.-. D-.. E. F..-. G--. H.... I.. J.--- K-.- L.-.. M-- N-. O--- P.--. Q--.- R.-. S...
  T- U..- V...- W.-- X-..- Y-.-- Z--.. 0----- 1.---- 2..--- 3...-- 4....- 5..... 6-.... 7--... 8---.. 9----.`
  .split(/\s+/).map(entry => [entry[0], entry.slice(1)]))

/** One letter in Morse, the way a chart prints it beside a station's letters. */
export function morse(letter) {
  const node = el('span', 'morse', ...[...MORSE[letter] ?? ''].map(mark => el('i', mark === '-' ? 'dash' : '')))
  node.setAttribute('aria-hidden', 'true')
  return node
}
