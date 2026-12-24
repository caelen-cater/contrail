// The face of the sky screen: the clock, the date and the weather in one corner, the way in (QR code, address and
// code) on a card in the other. The clock stands straight on the sky; everything smaller is on glass. There is one ink
// at a time: dark words on pale glass while the sun is up, light words on smoked glass from dusk to dawn.
// The layout is in face.css, in vmin. What is measured here is only what depends on the words themselves.
import { qrTrails } from '../../../lib/qr.js'
import { weatherKind } from './weather.js'

const INK = [12, 24, 38], PAPER = [244, 248, 251], PALE = [240, 245, 251], SMOKE = [26, 37, 58]
/** The sun's height, in degrees, under which the face wears light ink: the middle of civil twilight. */
const DUSK = -2.5
/** How wide the family sets the code, widest first. A code that does not fit gets narrower before it gets smaller. */
const CODE_WIDTHS = [112, 106, 100, 94, 88]
/** [width of the family, size in vmin]: what a name or an address too long for its line goes through, before it wraps. */
const NAME_STEPS = [[112, 4.2], [100, 4.2], [90, 4.2], [90, 3.8], [84, 3.5]]
const SITE_STEPS = [[112, 4.6], [100, 4.6], [90, 4.6], [80, 4.6], [80, 4.1], [78, 3.7]]

const lin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
const lum = c => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2])
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t)
const clamp = (v, low, high) => Math.min(high, Math.max(low, v))
/** Rounded to steps, so that a sky that changes a little every 20 seconds does not repaint the face every 20 seconds. */
const step = (v, size) => Math.round(v / size) * size
const rgb = (c, alpha = 1) => `rgb(${c.map(v => Math.round(v)).join(' ')}${alpha < 1 ? ` / ${alpha.toFixed(2)}` : ''})`
function colourFrom(text) {
  if (typeof text !== 'string') return null
  const hex = /^#([0-9a-f]{6})$/i.exec(text.trim())
  if (hex) return [0, 2, 4].map(i => parseInt(hex[1].slice(i, i + 2), 16))
  const parts = text.match(/-?\d+(\.\d+)?/g)
  return /^rgba?\(/.test(text.trim()) && parts?.length >= 3 ? parts.slice(0, 3).map(Number) : null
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

/** What the card says. `plate` is whether there is a QR code to show; `code` the groups of a code to type, if any. */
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
  root.dataset.ready = 'no'
  host.replaceChildren(root)

  const panes = [bar, card], blocks = [time, card]
  let state = first ?? {}
  let qr = null          // the QR code on the plate, if there is one
  let seen = null        // the last look() from the scene
  let dark = null        // light ink on smoked glass, or not. Null until the sky has been seen
  let storm = false      // a day so dark that it wears the night's ink
  let frosted = false    // whether the scene draws frost behind the panes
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
    .then(() => { if (gone) return; root.dataset.ready = 'yes'; fit() })

  const set = (name, value) => { if (shown[name] !== value) { shown[name] = value; root.style.setProperty(name, value) } }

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
        if (!fresh && running && !state.lite && !reduced()) cell.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 700, easing: 'ease-out' })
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

  const wraps = row => row.childElementCount > 1 && row.lastElementChild.offsetTop > row.firstElementChild.offsetTop + 2
  /**
   * The bar is as wide as the clock leaves it. The weekday is written in full where there is room for it and shorter
   * where there is not, and the weather is set narrower before it goes on a second line.
   */
  function fitBar() {
    const at = moment()
    for (const [weekday, month] of [['long', 'long'], ['long', 'short'], ['short', 'short']]) {
      let words
      try { words = new Intl.DateTimeFormat(tongue(), { weekday, day: 'numeric', month }).format(at) } catch { words = at.toDateString() }
      if (date.textContent !== words) date.textContent = words
      if (date.scrollWidth <= date.clientWidth + 1 && !wraps(date.parentNode)) break
    }
    // A line that wraps whatever its width goes back to the width it was designed in.
    for (const width of [100, 95, 90, 86, 100]) {
      weather.style.fontStretch = `${width}%`
      if (!wraps(weather) && !wraps(weather.firstElementChild ?? weather)) break
    }
  }

  /**
   * On the minute, from the display's own clock each time, and looked at again within ten seconds: a display that gets
   * its time from the network after it starts jumps by hours, and a timer aimed with the old time would sleep through it.
   */
  function tick() {
    clearTimeout(timer)
    if (drawTime() && root.dataset.ready === 'yes') { fitBar(); frostSoon() }
    if (running && !Number.isFinite(state.hour)) timer = setTimeout(tick, Math.min(10_000, 60_000 - (Date.now() % 60_000) + 30))
  }

  const degrees = value => `${String(Math.round(value) || 0).replace('-', '\u2212')}°`

  function drawWeather() {
    const report = state.weather && typeof state.weather === 'object' ? state.weather : {}
    const sunUp = Number.isFinite(seen?.sunHeight) ? seen.sunHeight > 0 : seen?.tone ? seen.tone !== 'night' : true
    const kind = Number.isFinite(report.code) ? weatherKind(report, sunUp) : null
    const temp = Number.isFinite(report.temp) ? `${degrees(report.temp)}${report.unit === 'F' || report.unit === 'C' ? report.unit : ''}` : ''
    // Nothing at all without a temperature or a sky to name: the display never guesses.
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
      if (says.site) way.append(h('div', 'sky-face-site', says.site), h('div', 'sky-face-words', says.then))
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
   * Light ink or dark, for the whole face at once. It turns at a fixed height of the sun, which passes any height only
   * twice a day, where a brightness can hover around a threshold all evening. A scene that does not say how high the
   * sun is gives its tone and the brightness of its ground, and those get two thresholds each.
   */
  function inkFor() {
    const height = seen?.sunHeight, ground = colourFrom(seen?.ground)
    let night
    if (Number.isFinite(height)) night = dark == null ? height < DUSK : height < DUSK + (dark ? 0.3 : -0.3)
    else {
      const level = ground ? lum(ground) : clamp(seen?.light ?? 0, 0, 1) ** 2.2
      night = seen?.tone === 'dusk' || seen?.tone === 'night' || level < (dark ? 0.2 : 0.16)
    }
    // A storm at noon can be darker than dusk. Dark ink on it would be lost, so it wears the night's.
    const top = seen?.corners?.left ? behind('left').max : null
    storm = !night && top != null && top < (storm ? 0.2 : 0.14)
    return night || storm
  }

  /**
   * The darkest and the brightest the sky gets behind one corner, as light (linear, 0 to 1). The scene gives them as it
   * gives `light`, on the scale of the picture's own values; one that does not say is guessed from its ground.
   */
  function behind(side) {
    const told = seen?.corners?.[side]
    if (Number.isFinite(told?.min) && Number.isFinite(told?.max)) return { min: clamp(told.min, 0, 1) ** 2.2, max: clamp(told.max, 0, 1) ** 2.2 }
    const ground = colourFrom(seen?.ground), level = ground ? lum(ground) : clamp(seen?.light ?? 0, 0, 1) ** 2.2
    return dark ? { min: level * 0.3, max: Math.min(1, level * 1.5 + 0.03) } : { min: level * 0.42, max: Math.min(1, level * 1.3 + 0.03) }
  }

  /** Every colour of the face, from what the scene says about its sky. */
  function tint() {
    if (dark == null) dark = inkFor()
    const ground = colourFrom(seen?.ground) ?? Array(3).fill(255 * clamp(seen?.light ?? 0, 0, 1))
    const left = behind('left'), right = behind('right'), darkest = Math.min(left.min, right.min), brightest = Math.max(left.max, right.max)
    // Without frost the sky would show through sharp, cloud edges and all, behind the words and around the QR code, which
    // then reads less far: the glass closes up. And so it does in rain and snow, which are drawn in front of the frost.
    const open = frosted && !seen?.falling
    let glass, alpha
    if (dark) {
      // White digits want the sky behind them under 0.16, where they stand at 5 to 1. Their own halo adds to that, right beside the strokes.
      set('--f-shade', '0 0 0')
      set('--f-shade-by', step(left.max > 0.16 ? clamp(1 - 0.16 / left.max, 0, 0.56) : 0, 0.04).toFixed(2))
      // Smoked glass is darker than a dusk and a shade lighter than a night, so that it is always there.
      glass = SMOKE
      alpha = open ? clamp(1 - 0.085 / Math.max(brightest, 0.001), 0.6, 0.9) : 0.96
      set('--f-ink', rgb(PAPER)); set('--f-soft', rgb(PAPER, 0.8)); set('--f-halo', 'rgb(0 0 0 / .34)')
      set('--f-rim', 'rgb(255 255 255 / .2)'); set('--f-line', 'rgb(255 255 255 / .09)'); set('--f-cast', 'rgb(2 6 12 / .36)'); set('--f-sheen', '.08')
      set('--f-plate', 'rgb(216 224 233)'); set('--f-clock-weight', '220')
    } else {
      // Dark digits want it over 0.3. Mist of the sky's own colour, so that it does not turn milky.
      const mist = mix(ground, [255, 255, 255], 0.72).map(v => step(v, 6))
      set('--f-shade', mist.join(' '))
      set('--f-shade-by', step(left.min < 0.3 ? clamp((0.3 - left.min) / (1 - left.min) * 1.5, 0, 0.6) : 0, 0.04).toFixed(2))
      // Pale glass takes a little of a blue sky and next to nothing of a warm one: it must never go beige, sand or salmon.
      // A fifth of the sky is as far as it goes: with more, a camera far away loses the white plate against the glass.
      const warm = clamp((ground[0] - ground[2]) / 60, 0, 1)
      glass = open ? PALE : mix(PALE, ground, 0.16 * (1 - warm)).map(v => step(v, 6))
      alpha = open ? Math.max(0.8 + 0.08 * warm, clamp((0.46 - darkest) / (0.9 - darkest), 0, 0.9)) : 0.97
      set('--f-ink', rgb(INK)); set('--f-soft', rgb(INK, 0.86)); set('--f-halo', `rgb(${mist.join(' ')} / .5)`)
      set('--f-rim', 'rgb(255 255 255 / .85)'); set('--f-line', 'rgb(255 255 255 / .34)'); set('--f-cast', rgb(mix(ground, INK, 0.8).map(v => step(v, 12)), 0.16)); set('--f-sheen', '.5')
      set('--f-plate', '#fff'); set('--f-clock-weight', '270')
    }
    set('--f-glass', rgb(glass, step(alpha, 0.04)))
    root.dataset.ink = dark ? 'light' : 'dark'
    root.dataset.glass = open ? 'frost' : 'tint'
    // Land along the foot of the picture is no place for words: the face stands above it.
    const land = Number.isFinite(seen?.horizon) ? clamp(seen.horizon, 0, 0.16) : 0
    const foot = land > 0.065 ? `${(land * 100 + 1.5).toFixed(1)}vh` : ''
    if (foot !== shown.foot) { shown.foot = foot; root.style.setProperty('--f-foot', foot ? `max(8vmin, ${foot})` : ''); frostSoon() }
  }

  function look(next) {
    seen = next ?? null
    if (drawWeather()) fit()
    const wanted = inkFor()
    if (dark == null || wanted === dark || !running || reduced() || !root.animate) { dark = wanted; return tint() }
    // The face changes ink twice a day. It goes out and comes back, so that nobody sees it flip.
    const mine = ++turn
    settle()
    follow(1300)
    Promise.all(blocks.map(node => play(node, [{ opacity: 1 }, { opacity: 0 }], { duration: 420, easing: 'ease-in' }))).then(() => {
      if (mine !== turn) return
      dark = wanted
      tint()
      return Promise.all(blocks.map(node => play(node, [{ opacity: 0 }, { opacity: 1 }], { duration: 700, easing: 'ease-out' })))
    }).then(() => { if (mine === turn) { settle(); frostSoon() } })
  }

  /** Sets a line narrower, then smaller, until it fits; one that never does wraps. */
  function fitLine(node, steps) {
    if (!node) return
    node.removeAttribute('data-wrap')
    for (const [width, size] of steps) {
      node.style.fontStretch = `${width}%`
      node.style.fontSize = `${size}vmin`
      if (node.scrollWidth <= node.clientWidth + 1) return
    }
    node.setAttribute('data-wrap', '')
  }

  /**
   * The code keeps its size and the words make room for it. A long code first asks the card for a wider column
   * (--f-how-want), which the stylesheet grants where the clock can keep its size. Then it is set narrower, a step at a
   * time, and only then smaller: capitals stay at 5.4vmin or more for as long as the display has that room at all.
   */
  function fitCode(vmin) {
    const code = body.querySelector('.sky-face-code')
    for (const name of ['--f-code', '--f-how-want', '--f-how-need']) root.style.removeProperty(name)
    if (!code) return
    let needs = 0
    for (const width of CODE_WIDTHS) {
      code.style.fontStretch = `${width}%`
      needs = code.offsetWidth / vmin
      if (width === CODE_WIDTHS[0]) root.style.setProperty('--f-how-want', `${(needs + 0.1).toFixed(2)}vmin`)
      if (needs <= how.clientWidth / vmin + 0.05) return
    }
    root.style.setProperty('--f-how-need', `${(needs * 7.4 / 8 + 0.1).toFixed(2)}vmin`)
    root.style.setProperty('--f-code', `${Math.min(8, 8 * (how.clientWidth / vmin) / needs).toFixed(3)}vmin`)
  }

  /**
   * The size of the QR code. A module is 1/144 of the display's shorter side, which is whole pixels at 720, 1440 and
   * 2160 and half a pixel short of eight at 1080: where it costs under a tenth of the size, a module is rounded to
   * whole pixels, because a camera reads edges and an edge that falls between two pixels is a grey one. The plate is
   * the code, its quiet zone and one module more: 30 to 35vmin for the codes a receiver shows, and up to 38 for one
   * with more in it.
   */
  function fitPlate(vmin) {
    if (!qr) return
    const modules = qr.size + 10, dot = 1 / (devicePixelRatio || 1), loose = clamp(modules * 25 / 36, 30, 38) * vmin / modules
    let module = Math.floor(loose / dot + 0.5) * dot
    if (module < 0.645 * vmin) module += dot
    const whole = Math.abs(module - loose) <= loose * 0.1
    if (!whole) module = loose
    // On whole pixels the trails get whole pixels too, with a gap of a tenth of a module between two rows. Under seven
    // pixels a module that gap would be a fifth and more, which costs range: those keep their soft edges.
    const count = Math.round(module / dot), gap = Math.round(count * 0.1), crisp = whole && count >= 7
    const drawn = `${shown.qr}|${crisp ? count : 0}`
    if (drawn !== shown.art) {
      shown.art = drawn
      art.replaceChildren(qrTrails(qr, { label: 'QR code to share to this display', ...(crisp ? { bar: (count - gap) / count, top: Math.floor(gap / 2) / count, crisp } : {}) }))
    }
    root.style.setProperty('--f-side', `${(module * modules / vmin).toFixed(6)}vmin`)
    root.style.setProperty('--f-module', `${(module / vmin).toFixed(6)}vmin`)
  }

  /**
   * Moves the QR code, inside its plate, onto whole pixels both ways. Where a module is four pixels or a multiple, it
   * goes onto a grid of four: a camera or a scaler that takes the picture down by two or by four then still has
   * module edges on its own pixels, where half a pixel off would smear every module into its neighbour at once.
   * It is moved in the layout and not with a transform, which is applied to a picture that has been drawn already.
   */
  function snapPlate(again = true) {
    if (!qr || moving.length || gone) return
    const dot = 1 / (devicePixelRatio || 1), frame = still.getBoundingClientRect(), box = art.getBoundingClientRect()
    const per = box.width / (qr.size + 8) / dot, grid = (Math.abs(per - Math.round(per)) < 0.01 && Math.round(per) % 4 === 0 ? 4 : 1) * dot
    for (const [side, at] of [['left', box.left - frame.left], ['top', box.top - frame.top]]) {
      const off = Math.round(at / grid) * grid - at, was = parseFloat(art.style[side]) || 0
      // one step of the grid back, when the corrections of many layouts have added up
      const next = was + off - (Math.abs(was + off) > grid ? Math.sign(was + off) * grid : 0)
      if (Math.abs(off) > 0.02) art.style[side] = `${next.toFixed(3)}px`
    }
    // Once more on the next frame: a layout that was still settling when this was measured would leave the code between pixels.
    if (again) requestAnimationFrame(() => snapPlate(false))
  }

  function fit() {
    const width = host.clientWidth, height = host.clientHeight
    if (!width || !height || root.dataset.ready !== 'yes') return
    const vmin = Math.min(width, height) / 100
    fitPlate(vmin)
    fitCode(vmin)
    fitLine(name, NAME_STEPS)
    fitLine(body.querySelector('.sky-face-site'), SITE_STEPS)
    fitBar()
    snapPlate()
    for (const pane of panes) pane.radius = parseFloat(getComputedStyle(pane).borderTopLeftRadius) || 0
    frostSoon()
  }

  /** Tells the scene where the panes are now, so that it frosts the sky behind them. Only when something has changed. */
  function frostNow() {
    if (gone || root.dataset.ready !== 'yes') return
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
    followUntil = Math.max(followUntil, performance.now() + ms)
    if (following) return
    following = true
    const frame = now => {
      frostNow()
      if (now < followUntil && !gone) requestAnimationFrame(frame); else following = false
    }
    requestAnimationFrame(frame)
  }
  const frostSoon = () => follow(0)
  // The page moves everything marked data-drift by a few pixels every minute or so, over four seconds.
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

  async function enter() {
    const mine = ++turn
    await Promise.race([ready, wait(500)])
    if (mine !== turn) return
    running = true
    tick()
    settle()
    fit()
    if (reduced() || !root.animate) return frostNow()
    const ease = 'cubic-bezier(0.16, 1, 0.3, 1)'
    const come = (node, by, delay) => play(node, [{ transform: `translateY(${by}vmin)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 520, delay, easing: ease })
    const comet = body.querySelector('.sky-face-comet')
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
    if (reduced() || !root.animate) return
    const ease = 'cubic-bezier(0.7, 0, 0.84, 0)'
    follow(460)
    await Promise.all(blocks.map((node, i) => play(node, [{ transform: 'none', opacity: 1 }, { transform: `translateY(${1.2 + i * 0.6}vmin)`, opacity: 0 }], { duration: 400, easing: ease })))
  }

  update(state)
  return {
    update, look, fit, enter, leave,
    destroy() {
      gone = true; running = false
      clearTimeout(timer); settle()
      try { frost?.([]) } catch { /* the scene may be gone already */ }
      root.remove()
    },
  }
}
