// What a page has and JavaScriptCore alone does not: a clock, timers, a turn of the screen, and a document that can make one
// canvas. `native` is what Swift gives: now(), later(ms, number), log(text).

export function install(native, scope = globalThis) {
  const waiting = new Map(), turns = []; let next = 1
  const set = (name, value) => Object.defineProperty(scope, name, { value, writable: true, configurable: true })
  const after = (then, ms = 0, ...rest) => { const n = next++; waiting.set(n, { then: () => then(...rest) }); native.later(Math.max(0, ms || 0), n); return n }
  const every = (then, ms = 0) => { const n = next++, one = { then: () => { if (waiting.has(n)) native.later(ms, n); then() }, stays: true }; waiting.set(n, one); native.later(ms, n); return n }
  const forget = n => { waiting.delete(n) }
  set('performance', { now: () => native.now() })
  set('setTimeout', after); set('setInterval', every); set('clearTimeout', forget); set('clearInterval', forget)
  set('requestAnimationFrame', then => { const n = next++; turns.push({ n, then }); return n })
  set('cancelAnimationFrame', n => { const at = turns.findIndex(one => one.n === n); if (at >= 0) turns.splice(at, 1) })
  set('queueMicrotask', then => { Promise.resolve().then(then) })
  const say = kind => (...words) => native.log(`${kind}${words.map(word => word?.stack ? `${word.message}\n${word.stack}` : typeof word === 'object' ? JSON.stringify(word) : String(word)).join(' ')}`)
  set('console', { log: say(''), info: say(''), warn: say('warning: '), error: say('error: '), debug() {} })
  set('URL', class { constructor(path) { this.href = String(path) } })
  const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  set('atob', text => {
    const value = new Uint8Array(128); for (let i = 0; i < 64; i++) value[LETTERS.charCodeAt(i)] = i
    const parts = []; let held = 0, bits = 0
    for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); if (c === 61) break; held = (held << 6) | value[c]; bits += 6; if (bits >= 8) { bits -= 8; parts.push((held >> bits) & 255) } }
    let out = ''; for (let i = 0; i < parts.length; i += 4096) out += String.fromCharCode(...parts.slice(i, i + 4096))
    return out
  })
  return {
    /** A timer has run out. */
    ring(n) { const one = waiting.get(n); if (!one) return; if (!one.stays) waiting.delete(n); one.then() },
    /** The screen turns. Gives back whether somebody wants the next one too. */
    turn(now) { const all = turns.splice(0); for (const { then } of all) then(now); return turns.length > 0 },
    get wants() { return turns.length > 0 },
  }
}

/** A canvas with nothing around it. `resized` hears of a new size. */
export class Canvas {
  constructor(width = 300, height = 150) { this.wide = width; this.high = height; this.context = null; this.style = {}; this.listeners = new Map(); this.className = '' }
  get width() { return this.wide }
  set width(v) { this.wide = v; this.context?.resized() }
  get height() { return this.high }
  set height(v) { this.high = v; this.context?.resized() }
  getContext(kind) { return kind === 'webgl2' ? this.context : null }
  addEventListener(name, then) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), then]) }
  removeEventListener(name, then) { this.listeners.set(name, (this.listeners.get(name) ?? []).filter(one => one !== then)) }
  tell(name) { for (const then of this.listeners.get(name) ?? []) then({ preventDefault() {} }) }
  remove() {}
}
