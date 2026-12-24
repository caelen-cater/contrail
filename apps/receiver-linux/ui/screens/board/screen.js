import { qrSvg } from '../../lib/qr.js'
import { Flap, OFF } from './flap.js'

/** The characters a code can have, in the order they come round. */
const DRUM = '23456789ACDEFGHJKMNPQRTVWXY'
const WIDTHS = ['125%', '112%', '100%', '88%', '75%', '62%']
const BLANK = { plate: 'tile', print: () => null }

const LANDING = { stagger: 26, turns: () => 2, step: 80, last: 220 }
const NEW_CODE = { stagger: 40, turns: i => 3 + i, step: 90, last: 260 }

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
  foot.append(qr.node, words)
  board.append(name, tiles, foot)
  board.dataset.drift = ''
  root.append(board)
  root.classList.add('dark')

  // Text is fitted by measuring it, so both files of the font have to be there first.
  const fonts = document.fonts.load('600 10px "Archivo Variable"', 'Aā').catch(() => {})

  let cells = []      // one per flap in the code row: { flap, row, group, at }
  let shape = ''      // what `cells` was built for
  let shown = {}      // what each part of the board says now
  let going = null    // the transition in progress

  /** Runs `play`, or returns the same transition when it is already running. */
  function go(kind, play) {
    if (going?.kind === kind) return going.done
    const mine = { kind }
    going = mine
    mine.done = play(() => going === mine).finally(() => { if (going === mine) going = null })
    return mine.done
  }

  async function takeOff(cast, isCurrent) {
    root.classList.add('dark')
    if (reducedMotion.matches) {
      await fade(board, 1, 0)
    } else {
      const off = [qr.flip([OFF], { delay: 40, last: 220 })]
      if (cast?.by) {
        printLine(cast.by).forEach((face, i) => cells[i].flap.flip([face], { delay: i * 12, last: 180 }))
        await wait(290)
        if (!isCurrent()) return
      }
      off.push(...cells.map(({ flap }, i) => flap.flip([OFF], { delay: i * 10, last: 150 })))
      await Promise.all(off)
    }
    if (isCurrent()) blackOut()
  }

  async function land(isCurrent) {
    await fonts
    if (!isCurrent()) return
    blackOut()
    root.classList.remove('dark')
    await (reducedMotion.matches ? fade(board, 0, 1, show()) : show(LANDING))
    if (isCurrent()) show(NEW_CODE)
  }

  function blackOut() {
    for (const flap of [qr, ...cells.map(cell => cell.flap)]) flap.show(OFF)
    shown = {}
  }

  /** Brings every part that is out of date up to date: flipping at `pace`, or at once without one. */
  function show(pace) {
    const { code, line, text } = message(state)
    const moves = []
    const renew = (part, value, draw) => {
      if (shown[part] === value) return
      shown[part] = value
      draw()
    }
    const turn = (flap, faces, options) => pace ? moves.push(flap.flip(faces, options)) : flap.show(faces.at(-1))

    renew('name', state.name, () => {
      name.textContent = state.name
      fit(name)
    })
    renew('words', text.join('\n'), () => {
      words.replaceChildren(...text.map(part => make('span', part === state.pairing.site ? 'site' : '', `${part} `)))
      words.classList.toggle('sentence', text.length > 1)
      const site = words.querySelector('.site')
      if (site) fit(site)
      if (pace === NEW_CODE) fade(words, 0, 1)
    })
    renew('qr', state.pairing.qr?.rows.join('\n') ?? '', () => {
      qr.node.hidden = !state.pairing.qr
      const face = state.pairing.qr ? { plate: 'paper', print: () => qrSvg(state.pairing.qr) } : OFF
      turn(qr, [face], { delay: 120, last: 300 })
    })
    renew('row', line ?? code.join(' '), () => {
      if (code) build(code.map(group => group.length))
      else if (!cells.length) build([2, 4])
      const faces = code
        ? cells.map(cell => drumTo(code[cell.group]?.[cell.at], pace?.turns(cell.order)))
        : printLine(line).map(face => [face])
      faces.forEach((list, i) => turn(cells[i].flap, list, { delay: i * pace?.stagger, step: pace?.step, last: pace?.last }))
    })
    return Promise.all(moves)
  }

  return {
    update(next) {
      state = next
      if (going) return
      if (!root.classList.contains('dark')) show(NEW_CODE)
      else if (state.phase === 'home') go('land', land)
    },
    depart: cast => go('take off', isCurrent => takeOff(cast, isCurrent)),
    arrive(next) {
      state = next
      return go('land', land)
    },
    unmount() {},
  }
}
