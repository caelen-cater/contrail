// The face of the sky screen: the display's name at the top left, the time and the weather low on the left, and the
// way in (QR code, address and code) on a small card low on the right. The words on the left stand straight on the sky.
// The layout is in face.css, in vmin. Only what depends on the words themselves is measured here.
import { qrTrails } from '../../../lib/qr.js'
import { codeElement } from '../../../lib/runtime.js'
import { weatherKind } from './weather.js'

/** What an owner can choose to see, and what they get who never chose. */
const USUAL = { name: true, clock: true, date: false, weather: 'simple', card: 'tall' }
/** The sun's height, in degrees, under which the time and the card wear light ink: the middle of civil twilight. */
const DUSK = -2.5
/** How wide and how narrow the family may set the code, in per cent. */
const CODE_WIDE = 112, CODE_NARROW = 75
/** The mark of the product (design/icons/contrail-mark.svg), cut to its edges */
const MARK = '<svg viewBox="31 31 138 138" fill="currentColor" aria-hidden="true"><g transform="rotate(-45 100 100)"><rect x="72" y="47" width="80" height="26" rx="13"/><rect x="28" y="87" width="144" height="26" rx="13"/><rect x="72" y="127" width="80" height="26" rx="13"/></g></svg>'
/** The paper of the card by moonlight and by day */
const DIM = [198, 207, 221], WHITE = [255, 255, 255]
/** Milliseconds the sky behind the name has to ask for the other ink before it gets it. */
const HOLD = 55_000
/** As the board and the chart have it: with a scheme, a port or numbers it is an address, without them a name. */
const isAddress = site => /[:/]|\d\.\d/.test(site)

const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t)
const clamp = (v, low, high) => Math.min(high, Math.max(low, v))
const smooth = (low, high, v) => { const t = clamp((v - low) / (high - low), 0, 1); return t * t * (3 - 2 * t) }
/** Rounded to steps: a sky that changes a little every 20 seconds must not repaint the face each time. */
const step = (v, size) => Math.round(v / size) * size
const luma = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
/** A colour as the scene writes one: 'rgb(140 192 242)'. */
function colourFrom(text) {
  const parts = /^rgba?\(/.test(text) && text.match(/[\d.]+/g)
  return parts?.length >= 3 ? parts.slice(0, 3).map(Number) : null
}

const h = (tag, className, ...children) => { const node = document.createElement(tag); if (className) node.className = className; node.append(...children); return node }
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const wait = ms => new Promise(done => setTimeout(done, ms))
/**
 * How people here write a date. The words on the page are English, and a weekday in another language beside them would
 * be a stranger: a display that is not set to a kind of English gets the day before the month, as most of the world has it.
 */
const dates = () => /^en\b/i.test(navigator.language) ? navigator.language : 'en-GB'

function loadStyle() {
  const href = new URL('./face.css', import.meta.url).href
  if ([...document.styleSheets].some(sheet => sheet.href === href)) return Promise.resolve()
  return new Promise(done => {
    const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href })
    link.onload = link.onerror = done
    document.head.append(link)
  })
}

/**
 * What the card says. `qr` is the code to scan and `code` the groups of the code to type, if there are any. `words`
 * are phrases, each kept on one line for as long as it fits there; in them `site` is an address to copy, `read` one
 * that is only read, and `strong` a word that matters.
 */
function reading(pairing) {
  const { site, problem } = pairing
  const qr = pairing.qr?.size > 0 && Array.isArray(pairing.qr.rows) ? pairing.qr : null
  const groups = (Array.isArray(pairing.code) ? pairing.code : typeof pairing.code === 'string' ? pairing.code.split('-') : []).filter(group => typeof group === 'string' && group)
  const code = groups.length ? groups : null, soon = [['The code will be here in a moment.']], app = { strong: 'Contrail app' }
  if (problem === 'offline') return { sign: 'off', title: 'No connection', words: [[site ? { read: site } : 'The server', ' can’t'], ['be reached.']] }
  if (problem === 'connecting') return { sign: 'wait', title: 'Connecting', words: soon }
  // How long typing stays off is the core's business, and the state does not say.
  if (problem === 'locked') return { qr, title: 'Too many tries', words: [[qr ? 'Scan instead, or type again later.' : 'Type again later.']] }
  if (code && site) return { qr, code, words: [['Go to ', { site }], ['and enter']] }
  // Without the internet there is nowhere to type a code but in the app, which would rather scan.
  if (qr && !site) return { qr, words: [['Scan with the ', app], ['on this network']] }
  if (code) return { code, words: [['Open the ', app], ['on this network'], ['and enter']] }
  if (qr) return { qr, words: [['Scan to share'], ['your screen here']] }
  return { sign: 'wait', title: 'Getting ready', words: soon }
}

export default function face(host, first, { frost } = {}) {
  const label = h('span'), name = h('div', 'sky-face-name sky-face-line sky-face-on', label)
  const date = h('div', 'sky-face-date sky-face-line'), clock = h('div', 'sky-face-clock sky-face-line'), weather = h('div', 'sky-face-weather sky-face-line')
  const row = h('div', 'sky-face-row', clock, weather), more = h('div', 'sky-face-more sky-face-line')
  const now = h('div', 'sky-face-now sky-face-on', date, row, more)
  const art = h('div', 'sky-face-qr'), how = h('div', 'sky-face-how')
  const card = h('div', 'sky-face-card', h('div', 'sky-face-stub', art), how)
  const still = h('div', 'sky-face-still', name, now, card)
  const root = h('div', 'sky-face-root', still)
  still.dataset.drift = ''
  clock.setAttribute('role', 'text')
  // Not from the stylesheet: until that is there, nothing else would hide a face without its layout.
  root.style.visibility = 'hidden'
  host.replaceChildren(root)

  const blocks = [name, now, card]
  let state = first ?? {}
  let show = USUAL
  let says = {}          // what the card says
  let seen = null        // the last look() from the scene
  let dark = null        // light ink on smoked glass, or not. Null until the sky has been seen
  let storm = false      // a day so dark that it wears the night's ink
  let dims = null        // since when it has asked for the other one
  let deep = null        // the sky behind the name is dark enough for light ink. Null until it has been seen
  let turns = null       // since when it has asked for the other ink
  let heading = null     // the ink a change under way ends in
  let frosted = false    // whether the scene draws frost behind the glass
  let live = false       // the stylesheet and the fonts are there, and the face has been fitted
  let slow = false       // the display takes frames too slowly for the face to be moved about on it
  let running = false
  let timer = null
  let shown = {}         // what each part last drew, so that an update that changes nothing costs nothing
  let moving = []
  let turn = 0           // goes up with every enter, leave and change of ink: one overtaken by the next leaves the animations alone
  let followUntil = 0
  let following = false
  let gone = false

  const ready = loadStyle()
    .then(() => Promise.race([document.fonts?.load?.('640 40px "Mona Sans"', '0123456789 Kk') ?? null, wait(1200)]))
    .catch(() => {})
    .then(() => { if (gone) return; live = true; fit(); root.style.visibility = '' })
  // The fixed-width cut is fetched when an address first needs it: what was fitted in its stand-in is then wrong.
  const refit = () => fit()
  document.fonts?.addEventListener?.('loadingdone', refit)

  const set = (node, property, value) => { if (node.style.getPropertyValue(property) !== value) node.style.setProperty(property, value) }

  function moment() {
    const at = new Date()
    if (Number.isFinite(state.hour)) { const minutes = Math.round((((state.hour % 24) + 24) % 24) * 60) % 1440; at.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0) }
    return at
  }

  /** Twelve hours or 24: what the owner chose, or else what the computer is set to. The page itself is English everywhere. */
  function twelveHours() {
    if (typeof state.clock?.hour12 === 'boolean') return state.clock.hour12
    try { return Boolean(new Intl.DateTimeFormat(navigator.language, { hour: 'numeric' }).resolvedOptions().hour12) } catch { return false }
  }

  /** Whether the layout has to be looked at again: another day, or a clock of another shape. */
  function drawTime() {
    const at = moment(), twelve = twelveHours(), was = `${shown.shape}|${shown.day}`
    // h23, written out: midnight is 00 and never 24, whatever the language.
    const hours = twelve ? String(at.getHours() % 12 || 12) : String(at.getHours()).padStart(2, '0'), minutes = String(at.getMinutes()).padStart(2, '0')
    const half = twelve ? (at.getHours() < 12 ? 'am' : 'pm') : ''
    const cells = [...[...hours].map(digit => ['digit', digit]), ['colon', ':'], ...[...minutes].map(digit => ['digit', digit]), ...(half ? [['half', half]] : [])]
    const key = cells.map(cell => cell[1]).join(''), shape = cells.map(cell => cell[0]).join()
    if (key !== shown.time) {
      const fresh = shape !== shown.shape
      shown.shape = shape
      if (fresh) clock.replaceChildren(h('span', 'sky-face-digits', ...cells.filter(([kind]) => kind !== 'half').map(([kind]) => h('span', `sky-face-${kind}`))), ...(half ? [h('span', 'sky-face-half')] : []))
      const figures = clock.firstElementChild, drawn = [...figures.children, ...(half ? [clock.lastElementChild] : [])]
      cells.forEach(([kind, value], i) => {
        if (drawn[i].textContent === value) return
        drawn[i].textContent = value
        if (kind === 'digit') drawn[i].toggleAttribute('data-one', value === '1')
      })
      // A one is narrower than the other figures. What stands after the time must not hop when a minute ends in one.
      figures.style.minWidth = `${([...hours].reduce((sum, digit) => sum + (digit === '1' ? 0.37 : 0.58), 0.22 + 2 * 0.58)).toFixed(2)}em`
      clock.setAttribute('aria-label', `${hours}:${minutes}${half ? ` ${half}` : ''}`)
      shown.time = key
    }
    shown.day = `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`
    return was !== `${shown.shape}|${shown.day}`
  }

  /**
   * On the minute, by the display's own clock, and looked at again within ten seconds: a display that gets its time
   * from the network after it starts jumps by hours, and a timer aimed with the old time would sleep through it.
   */
  function tick() {
    clearTimeout(timer)
    if (drawTime()) fit()
    if (running && !Number.isFinite(state.hour)) timer = setTimeout(tick, Math.min(10_000, 60_000 - (Date.now() % 60_000) + 30))
  }

  const degrees = value => `${String(Math.round(value) || 0).replace('-', '\u2212')}°`

  /** Nothing without a temperature or a sky to name: the display never guesses. */
  function drawWeather() {
    const report = show.weather !== 'off' && state.weather && typeof state.weather === 'object' ? state.weather : {}
    const sunUp = !(seen?.sunHeight <= 0)
    const kind = Number.isFinite(report.code) ? weatherKind(report, sunUp) : null
    const temp = Number.isFinite(report.temp) ? degrees(report.temp) : ''
    const any = Boolean(kind || temp), detailed = any && show.weather === 'detailed'
    const range = [['\u2191', report.high], ['\u2193', report.low]].filter(([, value]) => Number.isFinite(value)).map(([arrow, value]) => arrow + degrees(value)).join(' ')
    const lines = detailed ? [kind?.words, range, typeof state.place?.name === 'string' ? state.place.name.trim() : ''] : []
    const key = JSON.stringify([kind?.svg.replace(/gap-\d+/g, ''), temp, lines])
    if (key === shown.weather) return false
    shown.weather = key
    weather.hidden = !any
    weather.innerHTML = kind?.svg ?? ''
    if (temp) weather.append(h('span', '', temp))
    if (kind) weather.setAttribute('aria-label', [kind.words, temp].filter(Boolean).join(', '))
    more.replaceChildren(...lines.map((words, i) => words && h('span', ['', 'sky-face-range', 'sky-face-place'][i], words)).filter(Boolean))
    more.hidden = !more.childElementCount
    return true
  }

  /** The words of the card: phrases of text, addresses and words that matter. */
  function phrase(parts) {
    return h('span', '', ...parts.map(part => {
      if (typeof part === 'string') return part
      if (part.strong) return h('b', '', part.strong)
      const site = part.site ?? part.read
      // An address breaks after its scheme and nowhere else, for as long as that is enough.
      const node = h('b', '', ...(isAddress(site) ? site.split(/(?<=:\/\/)/).map(piece => h('span', '', piece)) : [site]))
      node.toggleAttribute('data-address', isAddress(site))
      node.toggleAttribute('data-read', Boolean(part.read))
      return node
    }))
  }

  function drawCard() {
    says = reading(state.pairing && typeof state.pairing === 'object' ? state.pairing : {})
    const key = JSON.stringify({ ...says, qr: says.qr ? [says.qr.size, says.qr.rows.join('')] : null })
    if (key === shown.card) return false
    shown.card = key
    card.dataset.plate = says.qr ? 'yes' : 'no'
    if (!says.qr) { art.replaceChildren(); shown.art = '' }
    const top = h('div')
    if (says.sign) { const sign = h('div', 'sky-face-sign'); sign.innerHTML = MARK; sign.dataset[says.sign] = ''; top.append(sign) }
    if (says.title) top.append(h('div', 'sky-face-title', says.title))
    top.append(h('div', 'sky-face-words', ...says.words.flatMap((parts, i) => i ? [' ', phrase(parts)] : [phrase(parts)])))
    how.replaceChildren(top, ...(says.code ? [codeElement(says.code, 'sky-face-code')] : []))
    // WebKit does not say when the fixed-width cut has come in, but it keeps this promise.
    if (how.querySelector('[data-address]')) document.fonts?.load?.('560 20px "Mona Sans Mono"', 'https://0').then(refit, () => {})
    return true
  }

  /**
   * Light ink or dark for the time and the card. It turns at a fixed height of the sun, which passes any height twice
   * a day, where a brightness can hover around a threshold all evening.
   */
  function inkFor() {
    const height = seen?.sunHeight
    // A scene that does not say how high the sun is still gives its tone.
    const night = Number.isFinite(height) ? height < DUSK + (dark == null ? 0 : dark ? 0.3 : -0.3) : seen?.tone !== 'day'
    // A day can be dark as well: under a storm, or above the clouds, where a gap shows the sea. The time then wears the
    // ink that needs less help, and changes it only when that has lasted: a cloud that drifts by must not flip it.
    if (night) { storm = false; dims = null }
    else {
      // Under a dark sky light words look right even where the sun breaks through behind them
      const gain = helpFor(false).by - helpFor(true).by + clamp(1.5 * (0.56 - (seen?.light ?? 1)), 0, 0.3), wants = gain > (storm ? -0.12 : 0.12)
      if (wants === storm) dims = null
      else if (dark == null || calmed() || Number.isFinite(state.freeze) || performance.now() - (dims ??= performance.now()) > (Math.abs(gain) > 0.3 ? HOLD / 5 : HOLD)) { storm = wants; dims = null }
    }
    return night || storm
  }

  /** The darkest, the brightest and the middle of the sky behind some words, as the scene gives them or as a guess. */
  function behind(place) {
    const told = seen?.corners?.[place], level = clamp(seen?.light ?? 0, 0, 1)
    if (!Number.isFinite(told?.min) || !Number.isFinite(told?.max)) return { min: level * 0.65, max: Math.min(1, level * 1.15 + 0.02), mean: level * 0.9 }
    const min = clamp(told.min, 0, 1), max = clamp(told.max, 0, 1)
    return { min, max, mean: Number.isFinite(told.mean) ? clamp(told.mean, 0, 1) : (min + max) / 2 }
  }

  /**
   * What the sky behind the time needs for an ink to stand on it: the shade that is laid there, and by how much. Where it
   * is uneven it is calmed by as much as it is uneven, and where it is neither dark nor bright it is helped by as much as
   * the ink needs. The scene reads a tiny copy that has smoothed the worst away, so its ends are taken a quarter further out.
   */
  function helpFor(light) {
    const foot = behind('left'), uneven = foot.max - foot.min, ground = colourFrom(seen?.ground) ?? Array(3).fill(255 * clamp(seen?.light ?? 0, 0, 1))
    // Light ink stands at 6 to 1 on anything under 0.37, and the shade is weaker towards its edges, where the date stands. It is a
    // deeper tone of the sky it lies on: near black, it looks like soot on a sunset.
    if (light) return { shade: mix(ground, [4, 10, 22], 0.7), by: clamp(Math.max((uneven - 0.1) * 1.2, 1 - 0.37 / Math.max(foot.max + uneven / 4, 0.01)), 0, 0.6) }
    // Dark ink wants the sky over 0.56. The mist is of the sky's own colour, which does not turn milky.
    const shade = mix(ground, WHITE, 0.72), worst = Math.max(0, foot.min - uneven / 4)
    return { shade, by: clamp(Math.max((uneven - 0.1) * 1.2, (0.56 - worst) / Math.max(luma(shade) - worst, 0.01)), 0, 0.7) }
  }

  /** The colours that follow the sky. Those that follow only the ink are in the stylesheet, under data-ink. */
  function tint() {
    if (dark == null) dark = inkFor()
    const ground = colourFrom(seen?.ground) ?? Array(3).fill(255 * clamp(seen?.light ?? 0, 0, 1)), top = behind('name')
    now.dataset.ink = card.dataset.ink = dark ? 'light' : 'dark'
    const { shade, by } = helpFor(dark)
    set(now, '--shade', shade.map(v => step(v, 6)).join(' '))
    set(now, '--shade-by', step(by, 0.04).toFixed(2))
    // The top of a sky is deeper than its foot, and a cloud drifts in now and then: the name goes by its own corner.
    // Its ink turns once that corner has asked for the other for a minute, or a mid-grey sky would have it to and fro.
    // In a sky of a middle tone, streaks of thin cloud on blue, light letters on a deeper shade are the ones that are read.
    const wants = top.mean < 0.6 + (deep == null ? 0 : deep ? 0.02 : -0.02), clear = Math.abs(top.mean - 0.6) > 0.12
    if (wants === deep) turns = null
    else if (deep == null || clear || Number.isFinite(state.freeze) || performance.now() - (turns ??= performance.now()) > HOLD) { deep = wants; turns = null }
    name.dataset.ink = deep ? 'light' : 'dark'
    const over = colourFrom(seen?.top) ?? ground, cloudy = top.max - top.min
    set(name, '--shade', mix(over, deep ? [4, 10, 22] : WHITE, 0.45).map(v => step(v, 6)).join(' '))
    set(name, '--shade-by', step(clamp(deep ? 1 - 0.44 / Math.max(top.max, 0.01) : (0.56 - top.min) * 1.6, 0, deep ? 0.7 : 0.55), 0.05).toFixed(2))
    set(name, '--halo-by', step(clamp((deep ? 0.36 : 0.5) + cloudy * 0.5, 0, 0.8), 0.05).toFixed(2))
    // Paper by day, and the same paper by moonlight: never the brightest thing in a dark room.
    set(card, '--paper', mix(DIM, WHITE, smooth(0.2, 0.7, seen?.light ?? 1)).map(v => step(v, 3)).join(' '))
    set(card, '--glass', frosted ? '.78' : '.9')
    frostSoon()
  }

  function look(next) {
    seen = next ?? null
    if (drawWeather()) fit()
    const wanted = inkFor()
    if (heading === wanted) return
    if (dark == null || wanted === dark || !running || calmed()) {
      // back to the ink it still wears, while it was on its way to the other
      if (heading != null) { turn++; heading = null; settle() }
      dark = wanted
      return tint()
    }
    // The face changes ink twice a day. It goes out and comes back, so that nobody sees it flip.
    const mine = ++turn, turned = [now, card]
    heading = wanted
    settle()
    follow(500)
    Promise.all(turned.map(node => play(node, [{ opacity: 1 }, { opacity: 0 }], { duration: 420, easing: 'ease-in' }))).then(async () => {
      if (mine !== turn) return
      dark = wanted; heading = null
      tint()
      // A slow display takes most of a second to draw the new ink: the face comes back after that, not during it.
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
      if (mine !== turn) return
      follow(900)
      return Promise.all(turned.map(node => play(node, [{ opacity: 0 }, { opacity: 1 }], { duration: 700, easing: 'ease-out' })))
    }).then(() => { if (mine === turn) { settle(); frostSoon() } })
  }

  /** The width that is left for words in a box, inside its padding. */
  function roomIn(node) {
    const style = getComputedStyle(node)
    return node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) + 0.05
  }

  /** An address is never broken inside a part while the type can still be read, and a long name breaks where it has to. */
  function fitWords() {
    const room = roomIn(how), sentence = how.querySelector('.sky-face-words')
    // "Go to contrail.sh" on one line: where a module has lost part of a pixel the card is a little narrower than its
    // words, and they give way before the sentence takes a line more.
    how.style.removeProperty('--words')
    if (says.code && !how.querySelector('[data-address]')) {
      const broken = () => sentence.firstElementChild.offsetHeight > 1.7 * parseFloat(getComputedStyle(sentence).fontSize)
      if (broken() && !['.96', '.92', '.88', '.84'].some(size => { how.style.setProperty('--words', size); return !broken() })) how.style.removeProperty('--words')
    }
    for (const node of how.querySelectorAll('.sky-face-words b')) {
      node.removeAttribute('data-long')
      if (!node.hasAttribute('data-address')) { node.toggleAttribute('data-long', node.getBoundingClientRect().width > room); continue }
      const parts = [...node.children]
      for (const part of parts) part.style.display = ''
      const fits = [0.9, 0.86, 0.82, 0.79].some(size => { node.style.fontSize = `${size}em`; return parts.every(part => part.getBoundingClientRect().width <= room) })
      if (fits) continue
      node.toggleAttribute('data-long', true)
      for (const part of parts) part.style.display = 'inline'
    }
  }

  /**
   * The code fills its measure in as wide a cut as fits, found by halving: letters do not grow in a straight line. In
   * the narrowest cut the letters may stand a little closer, and a code that is still too long goes group over group.
   */
  function fitCode() {
    const code = how.querySelector('.sky-face-code')
    if (!code) return
    const room = roomIn(how), wide = node => node.getBoundingClientRect().width
    const cut = width => code.style.setProperty('--code-width', `${width}%`), fits = width => { cut(width); return wide(code) <= room }
    code.style.top = ''
    code.style.removeProperty('--code-space')
    Object.assign(code.style, { flexWrap: 'nowrap', width: 'max-content' })
    let rows = 1
    if (!fits(CODE_WIDE)) {
      if (fits(CODE_NARROW)) {
        let low = CODE_NARROW, high = CODE_WIDE
        for (let i = 0; i < 7; i++) { const middle = (low + high) / 2; if (fits(middle)) low = middle; else high = middle }
        cut(low)
      } else {
        code.style.setProperty('--code-space', '.012em')
        if (!fits(CODE_NARROW)) {
          rows = 2
          code.style.removeProperty('--code-space')
          for (const width of [112, 108, 104, 100, 96, 92, 88, 84, 80, CODE_NARROW]) {
            cut(width)
            const last = wide(code.lastElementChild)
            if (Math.max(last, wide(code) - last) <= room) break
          }
        }
      }
    }
    code.dataset.rows = rows
    code.style.flexWrap = code.style.width = ''
  }

  /**
   * The size of the QR code. A module is 1/180 of the display's shorter side, six pixels at 1080 and four at 720, and
   * the nearest whole pixels elsewhere: a camera reads edges, and an edge between two pixels is a grey one. A longer
   * link has more modules, and they get smaller before the card would take over the corner.
   */
  function fitPlate(vmin, dot) {
    const modules = (says.qr?.size ?? 37) + 8
    const count = Math.max(2, Math.min(Math.round(vmin / 1.8 / dot), Math.floor(32 * vmin / modules / dot)))
    set(root, '--m', `${count * dot}px`)
    set(root, '--n', String(modules))
    if (!says.qr) return
    // From six pixels a module the trails are on whole pixels too, with a gap of one between rows. Under six that gap
    // is a fifth of a module and more, which costs range: those keep soft edges.
    const gap = Math.round(count * 0.1), crisp = count >= 6, drawn = `${shown.card}|${crisp ? count : 0}`
    if (drawn === shown.art) return
    shown.art = drawn
    art.replaceChildren(qrTrails(says.qr, { quiet: 0, label: 'QR code to share to this display', ...(crisp ? { bar: (count - gap) / count, top: Math.floor(gap / 2) / count, crisp } : {}) }))
  }

  /** Where the baseline of a line of type is, from the top of the display. */
  function baseline(node) {
    const probe = h('span')
    probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline'
    node.append(probe)
    const y = probe.getBoundingClientRect().top
    probe.remove()
    return y
  }

  function fitDate() {
    const at = moment()
    for (const [weekday, month] of [['long', 'long'], ['long', 'short'], ['short', 'short']]) {
      let words
      try { words = new Intl.DateTimeFormat(dates(), { weekday, day: 'numeric', month }).format(at) } catch { words = at.toDateString() }
      if (date.textContent !== words) date.textContent = words
      if (date.scrollWidth <= date.clientWidth + 1) break
    }
  }

  function fit() {
    const width = host.clientWidth, height = host.clientHeight
    if (!width || !height || !live) return
    const vmin = Math.min(width, height) / 100, dot = 1 / (devicePixelRatio || 1), edge = Math.round(7 * vmin / dot) * dot
    set(root, '--f-edge', `${edge}px`)
    label.textContent = typeof state.name === 'string' ? state.name : ''
    name.hidden = !show.name || !label.textContent
    clock.hidden = !show.clock
    date.hidden = !show.date
    row.hidden = clock.hidden && weather.hidden
    now.hidden = date.hidden && row.hidden && more.hidden
    fitPlate(vmin, dot)
    how.style.height = card.style.height = ''
    now.style.maxWidth = ''
    if (!date.hidden) fitDate()
    // A display too narrow for the time beside a wide card gets the tall one.
    card.dataset.shape = show.card
    if (show.card === 'wide' && says.qr && card.offsetWidth + (now.hidden ? 0 : now.offsetWidth + 5 * vmin) > width - 2 * edge) card.dataset.shape = 'tall'
    now.style.maxWidth = `${Math.floor(width - 2 * edge - card.offsetWidth - 4 * vmin)}px`
    if (!date.hidden) fitDate()
    fitWords()
    fitCode()
    // The card is as tall as its words make it, which is seldom a whole number of pixels. Rounded up, the QR code
    // above the words stands on whole pixels, with exactly four modules of paper on every side.
    const wide = card.dataset.shape === 'wide' && Boolean(says.qr), grown = wide ? card : how
    grown.style.height = `${Math.ceil(grown.getBoundingClientRect().height / dot - 0.01) * dot}px`
    // A font's own rounding leaves a baseline a fraction of a pixel off. The code of the tall card stands four modules
    // above its foot, and the lowest line on the left stands on the foot of the card. Each is measured against the
    // block it is in: both may be on their way in, and not where they will stand.
    const code = how.querySelector('.sky-face-code')
    if (code && !wide) code.style.top = `${(card.getBoundingClientRect().bottom - parseFloat(getComputedStyle(root).getPropertyValue('--m')) * 4 - baseline(code.lastElementChild)).toFixed(2)}px`
    now.style.bottom = ''
    if (!now.hidden) {
      const lowest = !more.hidden ? more.lastElementChild : row.hidden ? date : clock.hidden ? weather.querySelector('span') ?? weather : clock.firstElementChild.firstElementChild
      now.style.bottom = `${(edge + baseline(lowest) - now.getBoundingClientRect().bottom).toFixed(2)}px`
    }
    shown.radius = parseFloat(getComputedStyle(card).borderTopLeftRadius) || 0
    frostSoon()
  }

  /** Tells the scene where the glass is, so that it frosts the sky behind it. Only when something has changed. */
  function frostNow() {
    if (gone || !live) return
    const frame = host.getBoundingClientRect(), at = card.getBoundingClientRect(), list = []
    const opacity = !dark ? 0 : moving.length ? Number(getComputedStyle(card).opacity) : 1
    list.push({ x: Math.round(at.left - frame.left), y: Math.round(at.top - frame.top), width: Math.round(at.width), height: Math.round(at.height), radius: Math.round(shown.radius ?? 0), opacity: Math.round(opacity * 50) / 50 })
    // No glass, but the scene keeps the low sun out from behind the time. In large steps: a digit that is a little
    // wider than the last is no reason to draw anything again.
    if (!now.hidden) {
      const box = now.getBoundingClientRect(), grid = Math.min(frame.width, frame.height) / 12, wide = Math.ceil((box.right - frame.left) / grid) * grid
      list.push({ x: 0, y: Math.round(frame.height - 2 * grid), width: Math.round(wide), height: Math.round(2 * grid), radius: 0, opacity: 0 })
    }
    const key = JSON.stringify(list)
    if (key === shown.frost) return
    shown.frost = key
    let done = false
    try { done = frost?.(list) === true } catch { done = false }
    if (done !== frosted) { frosted = done; if (seen) tint() }
  }
  /** Follows the glass for this long, a frame at a time: while it comes in, goes out or drifts. */
  function follow(ms) {
    const began = performance.now()
    followUntil = Math.max(followUntil, began + ms)
    if (following) return
    following = true
    let frames = 0
    const frame = at => {
      frostNow()
      frames++
      if (at < followUntil && !gone) return requestAnimationFrame(frame)
      following = false
      // Under twenty frames a second a slide is a few jumps: such a display gets the face in its place at once.
      if (frames > 1) slow = (performance.now() - began) / frames > 50
    }
    requestAnimationFrame(frame)
  }
  const frostSoon = () => follow(0)
  // The page moves what is marked data-drift by a few pixels every minute or so, over four seconds.
  still.addEventListener('transitionrun', event => { if (event.target === still && running) follow(calmed() ? 0 : 4400) })
  still.addEventListener('transitionend', event => { if (event.target === still) frostSoon() })

  function update(next) {
    state = next && typeof next === 'object' ? next : {}
    show = { ...USUAL, ...(state.show && typeof state.show === 'object' ? state.show : {}) }
    const layout = JSON.stringify([show, state.name, host.clientWidth, host.clientHeight])
    const changed = [drawWeather(), drawCard(), layout !== shown.layout].includes(true)
    shown.layout = layout
    tick()
    if (changed) fit()
  }

  function settle() {
    for (const animation of moving) animation.cancel()
    moving = []
  }
  function play(node, frames, options) {
    const animation = node.animate(frames, { fill: 'both', ...options })
    moving.push(animation)
    return animation.finished.catch(() => {})
  }

  /** The face keeps still for a viewer who asked for that, on a small computer and on a slow display. */
  const calmed = () => reduced() || !root.animate || state.lite || /calm|still/.test(state.motion) || (seen?.motion ?? 'full') !== 'full' || slow

  async function enter() {
    const mine = ++turn, late = !live
    heading = null
    await ready
    if (mine !== turn) return
    running = true
    tick()
    settle()
    fit()
    // screen.js lifts its black at the same time: for a face that keeps still, that is the entrance. One that was
    // not ready by then fades in where it stands.
    const calm = calmed()
    if (calm && (!late || reduced() || !root.animate)) return frostNow()
    const come = (node, by, delay) => play(node, [{ transform: calm ? 'none' : `translateY(${by}vmin)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 520, delay, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' })
    follow(700)
    await Promise.all([come(name, -1, 0), come(now, 1.2, 40), come(card, 1.8, 80)])
    if (mine !== turn) return
    settle()
    frostSoon()
  }

  async function leave() {
    turn++
    if (heading != null) { dark = heading; heading = null; tint() }
    running = false
    clearTimeout(timer)
    settle()
    if (calmed()) return
    follow(460)
    await Promise.all(blocks.map((node, i) => play(node, [{ transform: 'none', opacity: 1 }, { transform: `translateY(${[-0.8, 0.8, 1.2][i]}vmin)`, opacity: 0 }], { duration: 400, easing: 'cubic-bezier(0.7, 0, 0.84, 0)' })))
  }

  update(state)
  return {
    update, look, fit, enter, leave, ready,
    destroy() {
      gone = true; running = false; turn++
      clearTimeout(timer); settle()
      document.fonts?.removeEventListener?.('loadingdone', refit)
      try { frost?.([]) } catch { /* the scene may be gone already */ }
      root.remove()
    },
  }
}
