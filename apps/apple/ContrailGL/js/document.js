// As much of a page as the display's scene (apps/receiver-linux/ui/screens/sky/scene) and the page of the apps
// (apps/android/shared/src/main/assets/sky/page.js) touch: boxes that know their size, canvases, and somebody who watches a box.
import { Context } from './context.js'

const later = then => queueMicrotask(then)

class Box {
  constructor(page) { this.page = page; this.style = {}; this.className = ''; this.children = []; this.watchers = []; this.dataset = new Proxy({}, { set: (all, key, value) => { if (all[key] !== String(value)) { all[key] = String(value); for (const one of this.watchers) one() } return true } }) }
  get clientWidth() { return this.page.width }
  get clientHeight() { return this.page.height }
  get firstElementChild() { return this.children[0] ?? null }
  append(...some) { for (const one of some) { one.parent = this; this.children.push(one) } }
  replaceChildren(...some) { this.children = []; this.append(...some) }
  remove() { const at = this.parent?.children.indexOf(this) ?? -1; if (at >= 0) this.parent.children.splice(at, 1) }
  addEventListener(name, then) { (this.listeners ??= new Map()).set(name, [...(this.listeners.get(name) ?? []), then]) }
  removeEventListener(name, then) { this.listeners?.set(name, (this.listeners.get(name) ?? []).filter(one => one !== then)) }
  tell(name, event = {}) { for (const then of this.listeners?.get(name) ?? []) then({ preventDefault() {}, ...event }) }
}

class Canvas extends Box {
  constructor(page) { super(page); this.wide = 300; this.high = 150; this.context = null }
  get width() { return this.wide }
  set width(v) { this.wide = v; this.context?.resized() }
  get height() { return this.high }
  set height(v) { this.high = v; this.context?.resized() }
  getContext(kind) {
    if (kind === '2d') return { drawImage: from => from.context?.keep?.(), clearRect() {}, set globalCompositeOperation(_) {}, set filter(_) {} }
    if (this.context?.gone) this.context = null
    return this.context ??= this.page.open(this)
  }
  /** The one thing that is ever moved this way is the picture before, which goes slowly from what is drawn under it. */
  animate(_, { duration = 0, delay = 0 } = {}) {
    let end; const finished = new Promise((yes, no) => { end = { yes, no } }), timer = setTimeout(() => end.yes(), delay + duration)
    finished.catch(() => {}); this.page.native.fade(delay, duration)
    return { finished, cancel: () => { clearTimeout(timer); this.page.native.fade(0, 0); end.no(new Error('cancelled')) }, finish: () => { clearTimeout(timer); this.page.native.fade(0, 0); end.yes() } }
  }
}

/**
 * @param native what Swift gives beyond js/host.js: fade(delay, ms) (how the picture that was kept goes from what is drawn since), stored(name), store(name, value)
 * @param open makes the context of a canvas
 */
export function makePage(native, open, { width, height, ratio }) {
  const page = { native, width, height, ratio }
  page.open = canvas => new Context(...open(), canvas)
  const root = new Box(page), listeners = new Box(page), scope = globalThis
  const set = (name, value) => Object.defineProperty(scope, name, { value, writable: true, configurable: true })
  set('document', { hidden: false, timeline: null, createElement: kind => kind === 'canvas' ? new Canvas(page) : new Box(page), getElementById: () => root, addEventListener() {}, removeEventListener() {} })
  for (const [name, read] of [['innerWidth', () => page.width], ['innerHeight', () => page.height], ['devicePixelRatio', () => page.ratio]]) Object.defineProperty(scope, name, { get: read, configurable: true })
  // The land is here for the steps up to `good` alone, so nobody begins above that, whatever is remembered.
  const no = text => { try { const it = JSON.parse(text); return it?.rung > 6 ? JSON.stringify({ ...it, rung: 6 }) : text } catch { return text } }
  set('localStorage', { getItem: name => { const text = native.stored(name); return text == null ? null : no(text) }, setItem: (name, value) => native.store(name, String(value)) })
  set('MutationObserver', class { constructor(then) { this.then = then; this.due = false } observe(box) { box.watchers.push(() => { if (!this.due) { this.due = true; later(() => { this.due = false; this.then() }) } }) } })
  set('addEventListener', (name, then) => listeners.addEventListener(name, then)); set('removeEventListener', (name, then) => listeners.removeEventListener(name, then))
  page.tell = (name, event) => listeners.tell(name, event)
  return page
}
