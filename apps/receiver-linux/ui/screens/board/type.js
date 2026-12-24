/** The widths the type is drawn in: Mona Sans at its narrowest, and the wide cut that names have everywhere. */
const NARROWEST = 75
const WIDEST = 112

/** Sets a line in letters as wide as fit. Smaller type only when the narrowest letters do not. */
export function fit(node) {
  const { paddingLeft, paddingRight } = getComputedStyle(node)
  const room = node.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight)
  const text = document.createRange()
  text.selectNodeContents(node)
  const widthAt = stretch => {
    node.style.fontStretch = `${stretch}%`
    return text.getBoundingClientRect().width
  }
  node.style.fontSize = ''
  if (widthAt(WIDEST) <= room) return
  const narrow = widthAt(NARROWEST)
  if (narrow > room) {
    node.style.fontSize = `${parseFloat(getComputedStyle(node).fontSize) * room / narrow}px`
    return
  }
  // By halves, because the letters do not grow in a straight line from one width to the next.
  let [fits, tooWide] = [NARROWEST, WIDEST]
  while (tooWide - fits > 1) {
    const between = (fits + tooWide) >> 1
    if (widthAt(between) <= room) fits = between
    else tooWide = between
  }
  widthAt(fits)
}

/**
 * Shifts and shrinks a fitted line a little, to where the gaps between the
 * flaps hide the least of it. A gap that runs down the stem of an l or an h
 * leaves two thin bars that nobody can read. `gaps` are the places to keep
 * clear, measured from the left of the node.
 */
export function dodge(node, gaps) {
  const { paddingLeft, paddingRight, fontSize } = getComputedStyle(node)
  const [start, end] = [parseFloat(paddingLeft), node.clientWidth - parseFloat(paddingRight)]
  const from = node.getBoundingClientRect().left + start
  const letters = lettersOf(node).map(({ letter, left, width }) => ({ ink: inkOf(letter), left: left - from, width }))
  const length = Math.max(...letters.map(({ left, width }) => left + width))

  const hidden = (shift, scale) => {
    let ink = 0
    for (const at of gaps) {
      const place = (at - start - shift) / scale
      for (const letter of letters) ink += letter.ink[Math.floor((place - letter.left) / letter.width * COLUMNS)] ?? 0
    }
    return ink / gaps.length
  }

  let best = { cost: Infinity }
  for (let scale = 1; scale > .93; scale -= .01) {
    const room = Math.min(end - start - length * scale, start)
    for (let shift = 0; shift <= room; shift += 2) {
      const cost = hidden(shift, scale) + (1 - scale) * 4 + shift / node.clientWidth
      if (cost < best.cost) best = { cost, shift, scale }
    }
  }
  if (!best.scale) return
  node.style.fontSize = `${parseFloat(fontSize) * best.scale}px`
  node.style.paddingLeft = `${start + best.shift}px`
}

export function breakInTwo(line) {
  const words = line.split(' ')
  const breaks = words.map((_, i) => [words.slice(0, i).join(' '), words.slice(i).join(' ')])
  const longest = ([first, second]) => Math.max(first.length, second.length)
  return breaks.reduce((best, next) => longest(next) < longest(best) ? next : best)
}

function lettersOf(node) {
  const text = node.firstChild
  const range = document.createRange()
  let end = 0
  return [...text.data].map(letter => {
    range.setStart(text, end)
    range.setEnd(text, end += letter.length)
    const { left, width } = range.getBoundingClientRect()
    return { letter, left, width }
  })
}

const COLUMNS = 24
const CAPITAL = .729   // how tall a capital of Mona Sans is, in ems
const inks = new Map()

/** How much of a letter lies in each of its columns, from left to right: 1 for a stem as tall as a capital. */
function inkOf(letter) {
  if (!inks.has(letter)) inks.set(letter, measureInk(letter))
  return inks.get(letter)
}

function measureInk(letter) {
  const [height, size] = [48, 40]
  const ctx = Object.assign(document.createElement('canvas'), { width: COLUMNS, height }).getContext('2d')
  ctx.font = `640 ${size}px "Mona Sans"`
  ctx.scale(COLUMNS / ctx.measureText(letter).width, 1)
  ctx.fillText(letter, 0, size * .9)
  const { data } = ctx.getImageData(0, 0, COLUMNS, height)
  return Array.from({ length: COLUMNS }, (_, x) => {
    let ink = 0
    for (let y = 0; y < height; y++) ink += data[(y * COLUMNS + x) * 4 + 3]
    return ink / 255 / (size * CAPITAL)
  })
}
