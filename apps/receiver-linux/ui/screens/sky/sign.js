import { qrSvg } from '../../lib/qr.js'
import { codeElement } from '../../lib/runtime.js'

/** The name, the words, the code and the QR code. */
export function sign(box) {
  const $ = selector => box.querySelector(selector)
  let shown = {}

  return {
    show({ name, pairing }, { lively }) {
      const { code, qr } = pairing
      const { lead, more = '' } = wording(pairing)
      $('.sky-name').textContent = name
      $('.sky-lead').replaceChildren(...lead)
      $('.sky-more').textContent = more
      box.dataset.has = [code && 'code', qr && 'qr', more && 'more'].filter(Boolean).join(' ')

      const letters = code?.join(' ')
      if (letters !== shown.letters) showCode($('.sky-code'), code, lively)
      if (qr?.rows.join() !== shown.qr) $('.sky-qr').replaceChildren(...(qr ? [qrSvg(qr)] : []))
      shown = { letters, qr: qr?.rows.join() }
    },
  }
}

function wording({ code, qr, site, problem }) {
  if (problem === 'offline') return { lead: ['No internet right now'], more: 'This screen will show a code again as soon as it is back.' }
  if (problem === 'locked') return { lead: ['Too many wrong codes'], more: 'Scanning still works, or try typing again in 15 minutes.' }
  if (problem === 'connecting' || !(code || qr)) return { lead: ['Getting a code'], more: 'It will be here in a moment.' }
  if (!code) return { lead: ['Scan this to share your screen here'] }
  if (!site) return { lead: ['Type this code to share your screen here'] }
  const where = Object.assign(document.createElement('b'), { textContent: site })
  return { lead: [qr ? 'Scan this, or go to ' : 'Go to ', where, ' and type the code'] }
}

/** Puts up a code. A lively change blows the old one away while the new one drifts in. */
function showCode(box, code, lively) {
  const old = box.lastElementChild
  box.replaceChildren()
  if (!code) return
  const node = codeElement(code)
  const letters = []
  for (const group of node.children) {
    group.replaceChildren(...[...group.textContent].map(letter => {
      const span = Object.assign(document.createElement('span'), { textContent: letter })
      span.style.setProperty('--nth', letters.push(span) - 1)
      return span
    }))
  }
  box.style.setProperty('--letters', letters.length)
  box.append(node)
  if (!lively || !old) return
  old.className = 'code leaving'
  old.setAttribute('aria-hidden', 'true')
  old.addEventListener('animationend', event => event.target === old.querySelector('.code-group:last-child span:last-child') && old.remove())
  node.classList.add('coming')
  box.append(old)
}
