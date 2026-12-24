// The face of the sky screen: the clock, the date and the weather in one corner, the way in (QR code, address and
// code) on a card in the other. The clock stands straight on the sky; everything smaller is on glass. One ink at a
// time: dark on pale glass while the sun is up, light on smoked glass from dusk to dawn.
// The layout is in face.css, in vmin. Only what depends on the words themselves is measured here.
import { qrTrails } from '../../../lib/qr.js'
import { weatherKind } from './weather.js'

const INK = [12, 24, 38], PALE = [240, 245, 251], SMOKE = [26, 37, 58]
/** The sun's height, in degrees, under which the face wears light ink: the middle of civil twilight. */
const DUSK = -2.5
/** How wide the family may set the code: it gets narrower before it gets smaller. */
const CODE_WIDE = 112, CODE_NARROW = 84
/** The least the code and the clock may be, in vmin, beside each other. Under either, the clock goes above the card. */
const CODE_SIZE = 7.41, CLOCK_LEAST = 14
/** [width of the family, size in vmin]: what a line too long goes through before it wraps. */
const NAME_STEPS = [[112, 4.2], [100, 4.2], [90, 4.2], [90, 3.8], [84, 3.5]]
const SITE_STEPS = [[112, 4.6], [100, 4.6], [90, 4.6], [80, 4.6], [80, 4.1], [78, 3.7]]
const ADDRESS_STEPS = [[100, 4.2], [100, 3.8], [100, 3.4], [100, 3.1]]
/** As the board and the chart have it: with a scheme, a port or numbers it is an address, without them a name. */
const isAddress = site => /[:/]|\d\.\d/.test(site)

const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t)
const clamp = (v, low, high) => Math.min(high, Math.max(low, v))
/** Rounded to steps: a sky that changes a little every 20 seconds must not repaint the face each time. */
const step = (v, size) => Math.round(v / size) * size
const rgb = (c, alpha = 1) => `rgb(${c.map(v => Math.round(v)).join(' ')}${alpha < 1 ? ` / ${alpha.toFixed(2)}` : ''})`
/** A colour as the scene writes one: 'rgb(140 192 242)'. */
function colourFrom(text) {
  const parts = /^rgba?\(/.test(text) && text.match(/[\d.]+/g)
  return parts?.length >= 3 ? parts.slice(0, 3).map(Number) : null
}

const h = (tag, className, ...children) => { const node = document.createElement(tag); node.className = className; node.append(...children); return node }
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const wait = ms => new Promise(done => setTimeout(done, ms))
const tongue = () => document.documentElement.lang || undefined

function loadStyle() {
  const href = new URL('./face.css', import.meta.url).href
  if ([...document.styleSheets].some(sheet => sheet.href === href)) return Promise.resolve()
  return new Promise(done => {
    const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href })
    link.onload = link.onerror = done
    document.head.append(link)
  })
}

const SIGN = () => h('div', 'sky-face-sign', h('span', '', 'Contrail'), h('i', ''), h('b', ''))

/** What the card says: `qr` is the code to scan, `code` the groups of the code to type, if there are any. */
function reading(pairing) {
  const { site, problem } = pairing
  const qr = pairing.qr?.size > 0 && Array.isArray(pairing.qr.rows) ? pairing.qr : null
  const groups = (Array.isArray(pairing.code) ? pairing.code : typeof pairing.code === 'string' ? pairing.code.split('-') : []).filter(group => typeof group === 'string' && group)
  const code = groups.length ? groups : null
  if (problem === 'offline') return { title: 'No connection', words: `${site || 'The server'} can’t be reached. The code comes back with the connection.` }
  if (problem === 'connecting') return { title: 'Connecting', words: 'The code will be here in a moment.', waiting: true }
  // How long typing stays off is the core's business, and the state does not say.
  if (problem === 'locked') return { qr, title: 'Too many wrong codes', words: qr ? 'Scanning still works. Try typing again later.' : 'Try typing again later.' }
  if (code && site) return { qr, code, site, lead: qr ? 'Scan, or go to' : 'Go to', then: 'and type' }
  if (code && !qr) return { code, lead: 'Open the Contrail app on the same network and type' }
  if (qr && !site) return { qr, title: 'Scan with the Contrail app', words: 'on the same network as this display' }
  if (qr) return { qr, title: 'Scan to share your screen here' }
  return { title: 'Getting ready', words: 'The code will be here in a moment.', waiting: true }
}

export default function face(host, first, { frost } = {}) {
  const clock = h('div', 'sky-face-clock'), date = h('span', 'sky-face-date'), place = h('span', 'sky-face-place'), weather = h('div', 'sky-face-row')
  const bar = h('div', 'sky-face-bar sky-face-pane', h('div', 'sky-face-row', date, place), weather)
  const time = h('div', 'sky-face-time', clock, bar)
  const art = h('div', 'sky-face-qr'), plate = h('div', 'sky-face-plate', art, SIGN())
  const name = h('div', 'sky-face-name'), body = h('div', 'sky-face-body'), how = h('div', 'sky-face-how', h('div', 'sky-face-to', h('div', 'sky-face-label', 'Send to'), name), body, SIGN())
  const card = h('div', 'sky-face-card sky-face-pane', plate, how)
  const still = h('div', 'sky-face-still', time, card)
  const root = h('div', 'sky-face-root', still)
  still.dataset.drift = ''
  clock.setAttribute('role', 'text')
  // Not from the stylesheet: until that is there, nothing else would hide a face without its layout.
  root.style.visibility = 'hidden'
  host.replaceChildren(root)

  const panes = [bar, card], blocks = [time, card]
  let state = first ?? {}
  let qr = null          // the QR code on the plate, if there is one
  let seen = null        // the last look() from the scene
  let dark = null        // light ink on smoked glass, or not. Null until the sky has been seen
  let storm = false      // a day so dark that it wears the night's ink
  let frosted = false    // whether the scene draws frost behind the panes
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

  const set = (name, value) => { if (shown[name] !== value) { shown[name] = value; root.style.setProperty(name, value); if (name === '--f-land') frostSoon() } }

  function moment() {
    const at = new Date()
    if (Number.isFinite(state.hour)) { const minutes = Math.round((((state.hour % 24) + 24) % 24) * 60) % 1440; at.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0) }
    return at
  }

  /** Twelve hours or 24: what the owner chose, or else what the language of the page is used to. */
  function twelveHours() {
    if (typeof state.clock?.hour12 === 'boolean') return state.clock.hour12
    try { return Boolean(new Intl.DateTimeFormat(tongue(), { hour: 'numeric' }).resolvedOptions().hour12) } catch { return false }
  }

  function drawTime() {
    const at = moment(), twelve = twelveHours()
    // h23, written out: midnight is 00 and never 24, whatever the language.
    const hours = twelve ? String(at.getHours() % 12 || 12) : String(at.getHours()).padStart(2, '0'), minutes = String(at.getMinutes()).padStart(2, '0')
    const half = twelve ? (at.getHours() < 12 ? 'am' : 'pm') : ''
    const cells = [...[...hours].map(digit => ['digit', digit]), ['colon', ':'], ...[...minutes].map(digit => ['digit', digit]), ...(half ? [['half', half]] : [])]
    const key = cells.map(cell => cell[1]).join(''), shape = cells.map(cell => cell[0]).join()
    if (key !== shown.time) {
      const fresh = shape !== shown.shape
      shown.shape = shape
      if (fresh) clock.replaceChildren(...cells.map(([kind]) => h('span', `sky-face-${kind}`)))
      cells.forEach(([kind, value], i) => {
        const cell = clock.children[i]
        if (cell.textContent === value) return
        cell.textContent = value
        if (kind === 'digit') cell.toggleAttribute('data-one', value === '1')
        if (!fresh && running && !calmed()) cell.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 700, easing: 'ease-out' })
      })
      clock.setAttribute('aria-label', `${hours}:${minutes}${half ? ` ${half}` : ''}`)
      root.toggleAttribute('data-twelve', twelve)
      shown.time = key
    }
    const day = `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`
    if (day === shown.day) return false
    shown.day = day
    return true
  }

  const cut = node => node.scrollWidth > node.clientWidth + 1
  /**
   * The bar is as wide as the clock leaves it and two rows whatever that is. The date gets shorter, then the place
   * is cut. The weather gets narrower, then loses its words, then the day's range.
   */
  function fitBar() {
    const at = moment()
    place.hidden = false
    for (const [weekday, month] of [['long', 'long'], ['long', 'short'], ['short', 'short']]) {
      let words
      try { words = new Intl.DateTimeFormat(tongue(), { weekday, day: 'numeric', month }).format(at) } catch { words = at.toDateString() }
      if (date.textContent !== words) date.textContent = words
      if (!cut(date.parentNode) && !cut(place)) break
    }
    // A few letters of a name are worse than none.
    place.hidden = cut(place) && place.clientWidth < 5 * place.clientHeight
    for (const [width, short] of [[100, 0], [94, 0], [88, 0], [100, 1], [88, 1], [88, 2]]) {
      weather.style.fontStretch = `${width}%`
      bar.dataset.short = short
      if (!cut(weather)) break
    }
  }

  /**
   * On the minute, by the display's own clock, and looked at again within ten seconds: a display that gets its time
   * from the network after it starts jumps by hours, and a timer aimed with the old time would sleep through it.
   */
  function tick() {
    clearTimeout(timer)
    if (drawTime() && live) { fitBar(); frostSoon() }
    if (running && !Number.isFinite(state.hour)) timer = setTimeout(tick, Math.min(10_000, 60_000 - (Date.now() % 60_000) + 30))
  }

  const degrees = value => `${String(Math.round(value) || 0).replace('-', '\u2212')}°`

  function drawWeather() {
    const report = state.weather && typeof state.weather === 'object' ? state.weather : {}
    const sunUp = !(seen?.sunHeight <= 0)
    const kind = Number.isFinite(report.code) ? weatherKind(report, sunUp) : null
    const temp = Number.isFinite(report.temp) ? `${degrees(report.temp)}${report.unit === 'F' || report.unit === 'C' ? report.unit : ''}` : ''
    // Nothing without a temperature or a sky to name: the display never guesses.
    const any = Boolean(temp || kind)
    const range = any ? [['\u2191', report.high], ['\u2193', report.low]].filter(([, value]) => Number.isFinite(value)).map(([arrow, value]) => `${arrow}${degrees(value)}`) : []
    const where = any && typeof state.place?.name === 'string' ? state.place.name.trim() : ''
    const key = JSON.stringify([kind?.words, kind?.svg.length, typeof report.isDay === 'boolean' ? report.isDay : sunUp, temp, range, where])
    if (key === shown.weather) return false
    shown.weather = key
    place.textContent = where
    const now = h('span', 'sky-face-now')
    if (kind) now.innerHTML = kind.svg
    if (temp) now.append(h('span', 'sky-face-temp', temp))
    if (kind) now.append(h('span', 'sky-face-sky', kind.words))
    weather.replaceChildren(...(any ? [now] : []), ...(range.length ? [h('span', 'sky-face-range', ...range.map(text => h('span', '', text)))] : []))
    return true
  }

  function drawHow() {
    const says = reading(state.pairing && typeof state.pairing === 'object' ? state.pairing : {})
    const label = typeof state.name === 'string' ? state.name : ''
    const key = JSON.stringify([{ ...says, qr: undefined }, label])
    const qrKey = says.qr ? `${says.qr.size}|${says.qr.rows.join('')}` : ''
    let changed = false
    if (qrKey !== shown.qr) {
      shown.qr = qrKey
      // fitPlate() draws it, once it knows how many pixels a module gets.
      qr = says.qr ?? null
      if (!qr) { art.replaceChildren(); shown.art = '' }
      card.dataset.plate = qr ? 'yes' : 'no'
      changed = true
    }
    if (key === shown.how) return changed
    shown.how = key
    card.toggleAttribute('data-wait', Boolean(says.waiting))
    name.textContent = label
    name.parentNode.hidden = !label
    const parts = []
    if (says.title) parts.push(h('div', 'sky-face-say', h('div', 'sky-face-title', says.title), ...(says.words ? [h('div', 'sky-face-words', says.words)] : [])))
    if (says.code) {
      const way = h('div', 'sky-face-way', h('div', 'sky-face-words', says.lead))
      if (says.site) {
        // An address breaks after its scheme and nowhere else, for as long as that is enough.
        const site = h('div', 'sky-face-site', ...(isAddress(says.site) ? says.site.split(/(?<=:\/\/)/).map(part => h('span', '', part)) : [says.site]))
        site.toggleAttribute('data-address', isAddress(says.site))
        way.append(h('div', 'sky-face-at', site, h('div', 'sky-face-words', says.then)))
      }
      const code = h('div', 'sky-face-code')
      code.setAttribute('role', 'text')
      code.setAttribute('aria-label', says.code.join('').split('').join(' '))
      says.code.forEach((group, i) => code.append(...(i ? [h('span', 'sky-face-comet', h('i', ''), h('b', ''))] : []), h('span', '', group)))
      parts.push(way, code)
    }
    body.replaceChildren(...parts)
    return true
  }

  /**
   * Light ink or dark, for the whole face at once. It turns at a fixed height of the sun, which passes any height
   * twice a day, where a brightness can hover around a threshold all evening.
   */
  function inkFor() {
    const height = seen?.sunHeight
    // A scene that does not say how high the sun is still gives its tone.
    const night = Number.isFinite(height) ? height < DUSK + (dark == null ? 0 : dark ? 0.3 : -0.3) : seen?.tone !== 'day'
    // A storm at noon can be darker than dusk. Under about half, white digits need less help than dark ones.
    storm = !night && seen?.light < (storm ? 0.56 : 0.5)
    return night || storm
  }

  /**
   * The darkest and the brightest of the sky behind one corner, on the scale of the picture's own values, as the
   * scene gives them and as colours are mixed. One that does not say is guessed.
   */
  function behind(side) {
    const told = seen?.corners?.[side]
    if (Number.isFinite(told?.min) && Number.isFinite(told?.max)) return { min: clamp(told.min, 0, 1), max: clamp(told.max, 0, 1) }
    const level = clamp(seen?.light ?? 0, 0, 1)
    return { min: level * 0.65, max: Math.min(1, level * 1.15 + 0.02) }
  }

  /** The colours that follow the sky. Those that follow only the ink are in the stylesheet, under data-ink. */
  function tint() {
    if (dark == null) dark = inkFor()
    const ground = colourFrom(seen?.ground) ?? Array(3).fill(255 * clamp(seen?.light ?? 0, 0, 1))
    const left = behind('left'), right = behind('right'), low = Math.min(left.min, right.min), high = Math.max(left.max, right.max)
    // The digits stand on the sky itself. Where it is uneven behind them it is calmed, by as much as it is uneven.
    // The scene reads a tiny copy that has smoothed the worst away, so its ends are taken a quarter further out.
    // Above the card the clock is higher than the corner the scene describes, and gets only what the ink needs.
    const uneven = left.max - left.min, calm = shown.stacked ? 0 : (uneven - 0.06) * 2
    // Without frost the sky shows through sharp. The glass closes as far as it takes to bring what shows of a cloud's
    // edge under a fifteenth, and stays a tint over a plain sky.
    const veil = clamp(1 - 0.07 / Math.max(high - low, 0.01), 0.62, 0.92)
    // By day a mist of the sky's own colour, which does not turn milky; by night black, which keeps the sky's colour.
    const mist = mix(ground, [255, 255, 255], 0.72).map(v => step(v, 6))
    let glass = SMOKE, alpha, shade
    if (dark) {
      // White digits stand at 5 to 1 on anything under 0.42.
      shade = clamp(Math.max(calm, 1 - 0.42 / (left.max + uneven / 4)), 0, 0.62)
      // Smoked glass is darker than a dusk and a shade lighter than a night, so that it is always there.
      alpha = frosted ? clamp(1 - 0.085 / Math.max(high ** 2.2, 0.001), 0.6, 0.9) : Math.max(veil, high > 0.4 ? (high - 0.4) / (high - 0.15) : 0)
    } else {
      // Dark digits want the sky over 0.56.
      const worst = Math.max(0, left.min - uneven / 4), warm = clamp((ground[0] - ground[2]) / 60, 0, 1)
      shade = clamp(Math.max(calm, (0.56 - worst) / ((0.2126 * mist[0] + 0.7152 * mist[1] + 0.0722 * mist[2]) / 255 - worst)), 0, 0.7)
      // Pale glass takes a little of a blue sky and next to nothing of a warm one: it must never go beige or salmon.
      glass = frosted ? PALE : mix(PALE, ground, 0.16 * (1 - warm)).map(v => step(v, 6))
      alpha = frosted ? 0.8 + 0.08 * warm : Math.max(veil, low < 0.7 ? (0.7 - low) / (0.95 - low) : 0)
    }
    set('--f-shade', dark ? '' : mist.join(' '))
    set('--f-shade-by', step(shade, 0.04).toFixed(2))
    set('--f-cast', dark ? '' : rgb(mix(ground, INK, 0.8).map(v => step(v, 12)), 0.16))
    set('--f-glass', rgb(glass, step(alpha, 0.04)))
    root.dataset.ink = dark ? 'light' : 'dark'
    root.dataset.glass = frosted ? 'frost' : 'tint'
    // Land along the foot of the picture is no place for words: the face stands above it.
    const land = Number.isFinite(seen?.horizon) ? clamp(seen.horizon, 0, 0.16) : 0
    set('--f-land', land > 0.065 ? `${(land * 100 + 1.5).toFixed(1)}vh` : '')
  }

  function look(next) {
    seen = next ?? null
    if (drawWeather()) fit()
    const wanted = inkFor()
    if (dark == null || wanted === dark || !running || calmed()) { dark = wanted; return tint() }
    // The face changes ink twice a day. It goes out and comes back, so that nobody sees it flip.
    const mine = ++turn
    settle()
    follow(500)
    Promise.all(blocks.map(node => play(node, [{ opacity: 1 }, { opacity: 0 }], { duration: 420, easing: 'ease-in' }))).then(async () => {
      if (mine !== turn) return
      dark = wanted
      tint()
      // A slow display takes most of a second to draw the new ink: the face comes back after that, not during it.
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
      if (mine !== turn) return
      follow(900)
      return Promise.all(blocks.map(node => play(node, [{ opacity: 0 }, { opacity: 1 }], { duration: 700, easing: 'ease-out' })))
    }).then(() => { if (mine === turn) { settle(); frostSoon() } })
  }

  /** Sets a line narrower, then smaller, until it fits. One that never does wraps, at step `back`: two lines need not be small. */
  function fitLine(node, steps, back = steps.length - 1) {
    if (!node) return
    node.removeAttribute('data-wrap')
    for (const [width, size] of [...steps, steps[back]]) {
      node.style.fontStretch = `${width}%`
      node.style.fontSize = `${size}vmin`
      if (node.scrollWidth <= node.clientWidth + 1) return
    }
    node.setAttribute('data-wrap', '')
  }

  /**
   * The code fills its column in as wide a cut as fits, found by halving: letters do not grow in a straight line.
   * One too long in the narrowest cut asks for a wider column (--f-how-need), and only then is it set smaller.
   */
  function fitCode(vmin, stacked) {
    const code = body.querySelector('.sky-face-code')
    for (const name of ['--f-code', '--f-how-need']) root.style.removeProperty(name)
    if (!code) return
    const wide = () => code.getBoundingClientRect().width, room = () => how.getBoundingClientRect().width + 0.05
    const fits = width => { code.style.fontStretch = `${width}%`; return wide() <= room() }
    const ask = () => root.style.setProperty('--f-how-need', `${(wide() / vmin + 0.1).toFixed(2)}vmin`)
    if (fits(CODE_WIDE)) return
    // Above or below the clock there is the whole width to ask for.
    if (stacked) { ask(); if (fits(CODE_WIDE)) return }
    if (!fits(CODE_NARROW)) {
      ask()
      if (wide() > room()) root.style.setProperty('--f-code', `${(CODE_SIZE * room() / wide()).toFixed(3)}vmin`)
      return
    }
    let low = CODE_NARROW, high = CODE_WIDE
    for (let i = 0; i < 5; i++) { const middle = (low + high) / 2; if (fits(middle)) low = middle; else high = middle }
    fits(low)
  }

  /**
   * The size of the QR code. A module is 1/180 of the display's shorter side, six pixels at 1080 and four at 720, and
   * the nearest whole pixels elsewhere: a camera reads edges, and an edge between two pixels is a grey one. With its
   * quiet zone of four modules, a code as a receiver shows it is 25vmin.
   */
  function fitPlate(vmin) {
    if (!qr) return
    const modules = qr.size + 8, dot = 1 / (devicePixelRatio || 1), count = Math.max(1, Math.round(vmin / 1.8 / dot)), module = count * dot
    // From six pixels a module the trails are on whole pixels too, with a gap of one between rows. Under six that
    // gap is a fifth of a module and more, which costs range: those keep soft edges.
    const gap = Math.round(count * 0.1), crisp = count >= 6
    const drawn = `${shown.qr}|${crisp ? count : 0}`
    if (drawn !== shown.art) {
      shown.art = drawn
      art.replaceChildren(qrTrails(qr, { label: 'QR code to share to this display', ...(crisp ? { bar: (count - gap) / count, top: Math.floor(gap / 2) / count, crisp } : {}) }))
    }
    root.style.setProperty('--f-side', `${(module * modules / vmin).toFixed(6)}vmin`)
    root.style.setProperty('--f-module', `${(module / vmin).toFixed(6)}vmin`)
  }

  /**
   * Moves the QR code, inside its plate, onto whole pixels, and onto a grid of two or four where a module is a
   * multiple of that: a scaler that halves or quarters the picture then still has module edges on its own pixels.
   * It is moved in the layout and not with a transform, which is applied to a picture already drawn.
   */
  function snapPlate(again = true) {
    if (!qr || moving.length || gone) return
    art.style.left = art.style.top = ''
    const dot = 1 / (devicePixelRatio || 1), frame = still.getBoundingClientRect(), box = art.getBoundingClientRect()
    const per = Math.round(box.width / (qr.size + 8) / dot), grid = (per % 4 ? per % 2 ? 1 : 2 : 4) * dot
    for (const [side, at] of [['left', box.left - frame.left], ['top', box.top - frame.top]]) art.style[side] = `${(Math.round(at / grid) * grid - at).toFixed(3)}px`
    // Once more on the next frame, in case the layout was still settling.
    if (again) requestAnimationFrame(() => snapPlate(false))
  }

  function fit() {
    const width = host.clientWidth, height = host.clientHeight
    if (!width || !height || !live) return
    const vmin = Math.min(width, height) / 100, size = node => node ? parseFloat(getComputedStyle(node).fontSize) / vmin : 99
    root.removeAttribute('data-stack')
    fitPlate(vmin)
    fitCode(vmin)
    // Too narrow for both at their least: the clock goes above the card and each has the width.
    const stacked = size(clock) < CLOCK_LEAST - 0.05 || size(body.querySelector('.sky-face-code')) < CODE_SIZE - 0.05
    if (stacked) { root.setAttribute('data-stack', ''); fitCode(vmin, true) }
    if (stacked !== shown.stacked) { shown.stacked = stacked; if (seen) tint() }
    fitLine(name, NAME_STEPS, 1)
    const site = body.querySelector('.sky-face-site')
    if (site?.hasAttribute('data-address')) fitLine(site, ADDRESS_STEPS); else fitLine(site, SITE_STEPS, 1)
    fitBar()
    snapPlate()
    for (const pane of panes) pane.radius = parseFloat(getComputedStyle(pane).borderTopLeftRadius) || 0
    frostSoon()
  }

  /** Tells the scene where the panes are, so that it frosts the sky behind them. Only when something has changed. */
  function frostNow() {
    if (gone || !live) return
    const frame = host.getBoundingClientRect(), fading = moving.length > 0
    const list = []
    for (const [i, pane] of panes.entries()) {
      const box = pane.getBoundingClientRect()
      if (!box.width || !box.height) continue
      const opacity = fading ? Number(getComputedStyle(blocks[i]).opacity) : 1
      list.push({ x: Math.round(box.left - frame.left), y: Math.round(box.top - frame.top), width: Math.round(box.width), height: Math.round(box.height), radius: Math.round(pane.radius ?? 0), opacity: Math.round(opacity * 50) / 50 })
    }
    const key = JSON.stringify(list)
    if (key === shown.frost) return
    shown.frost = key
    let done = false
    try { done = frost?.(list) === true } catch { done = false }
    if (done !== frosted) { frosted = done; if (seen) tint() }
  }
  /** Follows the panes for this long, a frame at a time: while they come in, go out or drift. */
  function follow(ms) {
    const began = performance.now()
    followUntil = Math.max(followUntil, began + ms)
    if (following) return
    following = true
    let frames = 0
    const frame = now => {
      frostNow()
      frames++
      if (now < followUntil && !gone) return requestAnimationFrame(frame)
      following = false
      // Under twenty frames a second a slide is a few jumps: such a display gets the face in its place at once.
      if (frames > 1) slow = (performance.now() - began) / frames > 50
    }
    requestAnimationFrame(frame)
  }
  const frostSoon = () => follow(0)
  // The page moves what is marked data-drift by a few pixels every minute or so, over four seconds.
  still.addEventListener('transitionrun', event => { if (event.target === still && running) follow(4400) })
  still.addEventListener('transitionend', event => { if (event.target === still) frostSoon() })

  function update(next) {
    state = next && typeof next === 'object' ? next : {}
    tick()
    const changed = [drawWeather(), drawHow()].includes(true)
    const layout = [shown.shape, host.clientWidth, host.clientHeight].join('|')
    if (changed || layout !== shown.layout) { shown.layout = layout; fit() }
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
    const ease = 'cubic-bezier(0.16, 1, 0.3, 1)'
    const come = (node, by, delay) => play(node, [{ transform: calm ? 'none' : `translateY(${by}vmin)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 520, delay, easing: ease })
    const comet = !calm && body.querySelector('.sky-face-comet')
    follow(700)
    await Promise.all([
      come(time, 1.8, 0), come(card, 2.6, 80),
      // The dot flies in, and its trail grows out behind it.
      comet && play(comet.firstElementChild, [{ transform: 'scaleX(0)' }, { transform: 'none' }], { duration: 400, delay: 220, easing: ease }),
      comet && play(comet.lastElementChild, [{ transform: 'translateX(-.8em) scale(.2)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 400, delay: 220, easing: ease }),
    ])
    if (mine !== turn) return
    settle()
    snapPlate()
    frostSoon()
  }

  async function leave() {
    turn++
    running = false
    clearTimeout(timer)
    settle()
    if (calmed()) return
    const ease = 'cubic-bezier(0.7, 0, 0.84, 0)'
    follow(460)
    await Promise.all(blocks.map((node, i) => play(node, [{ transform: 'none', opacity: 1 }, { transform: `translateY(${1.2 + i * 0.6}vmin)`, opacity: 0 }], { duration: 400, easing: ease })))
  }

  update(state)
  return {
    update, look, fit, enter, leave, ready,
    destroy() {
      gone = true; running = false
      clearTimeout(timer); settle()
      document.fonts?.removeEventListener?.('loadingdone', refit)
      try { frost?.([]) } catch { /* the scene may be gone already */ }
      root.remove()
    },
  }
}
