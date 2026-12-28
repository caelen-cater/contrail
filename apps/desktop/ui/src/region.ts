import './region.css'
import { between, placeFor, SMALLEST, toPixels, type Area, type Point } from './area.ts'
import { h } from './parts/common.ts'

type Send = (area: Area | null, cancelled?: boolean) => void

async function source(): Promise<{ address: string; send: Send }> {
  if ('__TAURI_INTERNALS__' in window) {
    const { invoke } = await import('@tauri-apps/api/core')
    return {
      address: `data:image/png;base64,${await invoke<string>('picture')}`,
      send: (area, cancelled) => void invoke('ask', { ask: cancelled ? { do: 'cancel' } : { do: 'region', area } }),
    }
  }
  return { address: new URLSearchParams(location.search).get('picture') ?? '', send: (...said) => console.info('region', ...said) }
}

const { address, send } = await source()
const still = h('img', { class: 'still', src: address, alt: 'Your screen' })
const shade = h('div', { class: 'shade' })
const part = h('div', { class: 'part', hidden: true })
const say = h('div', { class: 'say' }, h('h1', {}, 'Draw a rectangle'), h('p', {}, 'Only what is inside it goes to the display. Esc cancels.'))
const share = h('button', { type: 'button', class: 'big', onclick: () => area && send(toPixels(area, shown(), { width: still.naturalWidth, height: still.naturalHeight })) }, 'Share this part')
const cancel = h('button', { type: 'button', class: 'second', onclick: () => send(null, true) }, 'Cancel')
const confirm = h('div', { class: 'confirm', hidden: true }, cancel, share)
document.body.replaceChildren(still, shade, part, say, confirm)

let from: Point | null = null
let area: Area | null = null
const shown = () => ({ width: innerWidth, height: innerHeight })

function draw(): void {
  document.body.classList.toggle('is-drawing', from !== null || area !== null)
  part.hidden = area === null
  shade.hidden = area !== null
  if (!area) return
  Object.assign(part.style, { left: `${area.x}px`, top: `${area.y}px`, width: `${area.width}px`, height: `${area.height}px` })
}

addEventListener('pointerdown', event => {
  if (event.button !== 0 || confirm.contains(event.target as Node)) return
  from = { x: event.clientX, y: event.clientY }
  area = null
  confirm.hidden = true
  part.classList.remove('is-drawn')
  document.body.setPointerCapture(event.pointerId)
  draw()
})
const reach = (event: PointerEvent): void => {
  if (!from) return
  area = between(from, { x: event.clientX, y: event.clientY })
  draw()
}
addEventListener('pointermove', reach)
addEventListener('pointerup', event => {
  if (!from) return
  // A quick hand lets go somewhere else than where it was last seen.
  reach(event)
  from = null
  if (area && (area.width < SMALLEST || area.height < SMALLEST)) area = null
  draw()
  if (!area) return
  part.classList.add('is-drawn')
  confirm.hidden = false
  const place = placeFor(area, { width: confirm.offsetWidth, height: confirm.offsetHeight }, shown())
  Object.assign(confirm.style, { left: `${place.x}px`, top: `${place.y}px` })
  share.focus()
})
addEventListener('keydown', event => {
  if (event.key === 'Escape') send(null, true)
})
draw()
