import { qrSvg } from '../../lib/qr.js'
import { Flap, OFF } from './flap.js'
import { breakInTwo, dodge, fit } from './type.js'

/** The characters a code can have, in the order they come round. */
const DRUM = '23456789ACDEFGHJKMNPQRTVWXY'
const BLANK = { plate: 'blank', print: () => null }

/**
 * How the board moves. `turns` is how many characters a flap passes before it
 * settles, `foot` when the QR code and the words come in below.
 */
const LANDING = { stagger: 24, turns: () => 2, step: 78, last: 210, foot: 150 }
const NEW_CODE = { stagger: 40, turns: place => 3 + place, step: 85, last: 260, foot: 0 }
const WAVE = { stagger: 75, last: 460 }

/** How often a board at rest runs a wave through its flaps, and moves on to the next of these places (in vmin). */
const REST_EVERY = 10 * 60_000
const PLACES = [[0, 0], [2, .3], [.8, -1], [-1.2, -.5], [-2, .7], [-.4, 1], [1.4, .9]]

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const portrait = matchMedia('(orientation: portrait)')

export default { id: 'board', name: 'Board', mount }

function mount(root, state) {
  const name = make('h1', 'name')
  const tiles = make('div', 'tiles')
  const qr = new Flap('qr')
  const words = make('p', 'words')
  const foot = make('div', 'foot')
  const board = make('div', 'board')
  tiles.setAttribute('role', 'img')
  foot.append(qr.node, words)
  board.append(name, tiles, foot)
  board.dataset.drift = ''
  root.append(board)
  root.classList.add('dark')

  // Text is fitted by measuring it, so the font has to be there first. The flaps have one of their own.
  const fonts = Promise.all(['600 10px "Mona Sans"', '600 10px "Mona Sans Mono"'].map(font => document.fonts.load(font))).catch(() => {})

  let groups = [2, 4] // how many characters each half of the code has
  let cells = []      // one for each flap in the code row: { flap, row, group, at }
  let shape = ''      // what `cells` was built for
  let shown = {}      // what each part of the board says now
  let going = null    // the transition in progress
  let footTurn = 0    // goes up when a change below the code overtakes the one before
  let place = 0

  /** Starts a transition, or joins it when it is already running. It takes over from the other one. */
  function go(kind, play) {
    if (going?.kind === kind) return going.done
    const mine = { kind }
    going = mine
    mine.done = play(() => going === mine).finally(() => { if (going === mine) going = null })
    return mine.done
  }

  async function takeOff(cast, isCurrent) {
    root.classList.add('dark')
    footTurn++
    if (reducedMotion.matches) {
      await fade(board, 0)
      if (!isCurrent()) return
      blackOut()
      board.style.opacity = 1
      return
    }
    const off = [fade(name, 0), fade(words, 0), qr.flip([OFF], { delay: 30, last: 220 })]
    if (cast?.by) {
      printLine(cast.by).forEach((face, i) => cells[i].flap.flip([face], { delay: i * 7, last: 140 }))
      await wait(350)
      if (!isCurrent()) return
    }
    off.push(...cells.map(({ flap }, i) => flap.flip([OFF], { delay: i * 7, last: 130 })))
    await Promise.all(off)
    if (isCurrent()) blackOut()
  }

  async function land(isCurrent) {
    await fonts
    if (!isCurrent()) return
    blackOut()
    root.classList.remove('dark')
    if (reducedMotion.matches) {
      show()
      await fade(board, 1, { from: 0 })
    } else {
      await show(LANDING)
    }
    if (isCurrent()) show(NEW_CODE)
  }

  function blackOut() {
    for (const flap of [qr, ...cells.map(cell => cell.flap)]) flap.show(OFF)
    for (const node of [name, words]) node.style.opacity = 0
    shown = {}
  }

  /** Brings what is out of date up to date, moving at `pace`, or at once without one. */
  function show(pace) {
    const { code, line, text } = message(state.pairing)
    const moves = []
    const renew = (part, value, draw) => {
      if (shown[part] === value) return
      shown[part] = value
      moves.push(draw())
    }
    if (reducedMotion.matches) pace = undefined
    dim()
    renew('row', code?.join(' ') ?? line, () => showRow(code, line, pace))
    renew('foot', [...text, state.pairing.qr?.rows.join(), shape].join('\n'), () => showFoot(text, state.pairing, pace))
    const named = state.show?.name !== false
    renew('name', `${named} ${state.name}`, () => {
      board.classList.toggle('nameless', !named)
      if (!named) return
      name.textContent = state.name
      fit(name)
      return fade(name, 1, { from: 0, delay: pace?.foot })
    })
    return Promise.all(moves)
  }

  function showRow(code, line, pace) {
    if (code) groups = code.map(group => group.length)
    build()
    const faces = code
      ? cells.map(({ group, at }) => drumTo(code[group]?.[at], pace?.turns(group * 2 + at)))
      : printLine(line).map(face => [face])
    tiles.setAttribute('aria-label', code ? code.join('').split('').join(' ') : line)
    return Promise.all(cells.map(({ flap }, i) => turn(flap, faces[i], pace && { ...pace, delay: pace.stagger * i })))
  }

  /** The QR code and the words that go with it. What has to go is gone before the rest takes its place. */
  async function showFoot(text, { qr: matrix, site }, pace) {
    const mine = ++footTurn
    const says = [...text, shape].join('\n')
    const relaid = foot.classList.contains('without-qr') === Boolean(matrix)
    if (pace && (relaid || says !== words.dataset.says)) {
      await Promise.all([fade(words, 0), matrix || showQr(null, { last: 220 })])
      if (mine !== footTurn) return
    }
    foot.classList.toggle('without-qr', !matrix)
    if (matrix) foot.style.setProperty('--modules', matrix.size + 8)
    if (says !== words.dataset.says) {
      words.dataset.says = says
      const arrow = make('i', 'arrow')
      arrow.innerHTML = '<svg viewBox="0 0 10 18"><path d="M9 1.5 1.5 9 9 16.5"/></svg>'
      words.replaceChildren(arrow, ...text.map(part => make('span', part === site ? siteClass(site) : '', `${part} `)))
      words.classList.toggle('sentence', text.length === 1)
    }
    words.querySelectorAll('.site').forEach(fit)
    await Promise.all([showQr(matrix, pace && { delay: pace.foot, last: 300 }), fade(words, 1, { delay: pace?.foot })])
  }

  function showQr(matrix, timing) {
    const rows = matrix?.rows.join('\n')
    if (shown.qr === rows) return
    shown.qr = rows
    return turn(qr, [matrix ? { plate: 'paper', print: () => qrSvg(matrix) } : OFF], timing)
  }

  /**
   * Lays out the code row. Upright displays get a row for each group, filled up
   * with blank flaps. The others get one row, with a narrow blank flap as the space.
   */
  function build() {
    const wanted = `${groups} ${portrait.matches}`
    if (shape === wanted) return
    shape = wanted
    const widest = Math.max(...groups)
    const rows = groups.map((length, group) => (
      Array.from({ length: portrait.matches ? widest : length }, (_, at) => ({ group, at, flap: new Flap('tile') }))
    ))
    const laidOut = portrait.matches ? rows : [[...rows[0], { flap: new Flap('space') }, ...rows[1]]]
    cells = laidOut.flatMap((row, i) => row.map(cell => ({ ...cell, row: i })))
    tiles.replaceChildren(...laidOut.map(row => {
      const node = make('div', 'row')
      node.append(...row.map(cell => cell.flap.node))
      return node
    }))
    board.style.setProperty('--columns', portrait.matches ? widest : groups[0] + groups[1])
    board.style.setProperty('--first', groups[0])
  }

  /** Text across the whole code row: a face for each flap, with the part of the text that falls on it. */
  function printLine(line) {
    const rows = portrait.matches ? breakInTwo(line) : [line]
    const print = make('div', 'print', rows.join('\n'))
    tiles.append(print)
    fit(print)
    dodge(print, gaps())
    print.remove()
    return cells.map(({ flap, row }) => {
      const left = `${-flap.node.offsetLeft}px`
      return {
        plate: 'tile',
        print() {
          const part = print.cloneNode()
          part.textContent = rows[row]
          part.style.left = left
          return part
        },
      }
    })
  }

  /** Points across every gap between two flaps, and just next to it, from the left of the row. */
  function gaps() {
    const row = cells.filter(cell => cell.row === 0).map(({ flap: { node } }) => node)
    return row.slice(1).flatMap((node, i) => {
      const left = row[i].offsetLeft + row[i].offsetWidth
      return [-.5, 0, .5, 1, 1.5].map(part => left + (node.offsetLeft - left) * part)
    })
  }

  function dim() {
    const now = new Date()
    board.style.setProperty('--light', `${lightAt(state.hour ?? now.getHours() + now.getMinutes() / 60)}%`)
  }

  /** Keeps the board from burning into the display, and shows that it is still alive. */
  function rest() {
    place = (place + 1) % PLACES.length
    const unit = Math.min(innerWidth, innerHeight) / 100
    board.style.transform = `translate(${PLACES[place].map(by => `${Math.round(by * unit)}px`)})`
    dim()
    if (going || state.approval || reducedMotion.matches || root.classList.contains('dark')) return
    cells.forEach(({ flap }, i) => flap.turnOver({ delay: i * WAVE.stagger, last: WAVE.last }))
  }
  const resting = setInterval(rest, REST_EVERY)

  function relayout() {
    if (root.classList.contains('dark')) return
    shown = {}
    show()
  }
  addEventListener('resize', relayout)

  return {
    namesTheCast: true,
    update(next) {
      state = next
      if (going) return
      if (!root.classList.contains('dark')) show(NEW_CODE)
      else if (state.phase === 'home') go('land', land)
    },
    async depart(cast) {
      if (going || !root.classList.contains('dark')) await go('take off', isCurrent => takeOff(cast, isCurrent))
    },
    arrive(next) {
      state = next
      return go('land', land)
    },
    unmount() {
      clearInterval(resting)
      removeEventListener('resize', relayout)
    },
  }
}

/** What the board says: `code` or else `line` on the flaps, and `text` below them. */
function message({ code, qr, site, problem }) {
  const trouble = {
    offline: ['No connection now', `${site ?? 'The server'} can’t be reached. There will be a code here again as soon as it can.`],
    connecting: ['Nearly ready', 'Getting a code for this screen. It only takes a moment.'],
    locked: ['Too many wrong codes', qr ? 'Scanning still works, or try typing again in 15 minutes.' : 'Try typing again in 15 minutes.'],
  }[problem]
  if (trouble) {
    const [line, help] = trouble
    return code ? { code, text: [`${line}. ${help}`] } : { line, text: [help] }
  }
  if (!site && qr) return { code, line: 'Share your screen', text: ['Scan this with the Contrail app, on the same network'] }
  if (!code) return { line: 'Share your screen', text: [qr ? 'Scan this to start' : 'Open Contrail on your phone or laptop to start'] }
  if (!site) return { code, text: ['Open Contrail on your phone or laptop and type the code'] }
  return { code, text: [qr ? 'Scan this, or go to' : 'Go to', site, 'and type the code'] }
}

/** A bare host name is set as a name. With a scheme, a port or numbers it is an address, which somebody copies letter by letter. */
function siteClass(site) {
  return /[:/]|\d\.\d/.test(site) ? 'site address' : 'site'
}

/** How bright the board is, in per cent. It dims in the hour before ten at night and is back by seven. */
function lightAt(hour) {
  const night = hour > 12 ? hour - 21 : 7 - hour
  return Math.round(100 - 32 * Math.min(1, Math.max(0, night)))
}

/** The faces a flap passes on its way to `char`, starting `turns` before it. */
function drumTo(char, turns = 0) {
  if (!char) return [BLANK]
  const end = DRUM.indexOf(char) + DRUM.length
  const passing = Array.from({ length: turns }, (_, i) => DRUM[(end - turns + i) % DRUM.length])
  return [...passing, char].map(char => ({
    plate: 'tile',
    print: () => make('span', 'char', char),
  }))
}

/** Flips through `faces` with this timing, or shows the last one at once without it. */
function turn(flap, faces, timing) {
  return timing ? flap.flip(faces, timing) : flap.show(faces.at(-1))
}

/** Takes over from a fade that is still running, from where that one had got to. Resolves when it is done. */
async function fade(node, opacity, { from = getComputedStyle(node).opacity, delay = 0 } = {}) {
  node.getAnimations().forEach(running => running.cancel())
  node.style.opacity = opacity
  if (Number(from) === opacity) return
  const fading = node.animate({ opacity: [from, opacity] }, { duration: 170, delay, fill: 'backwards', easing: 'ease-out' })
  await fading.finished.catch(() => {})
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function make(tag, className, text = '') {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = text
  return node
}
