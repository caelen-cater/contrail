const HALVES = ['upper', 'lower', 'falling', 'landing']

const FALL = 'cubic-bezier(.5, 0, .9, .55)'
const LAND = 'cubic-bezier(.2, .5, .6, 1)'

/** A flap with nothing printed on it, as black as the display. */
export const OFF = { plate: 'off', print: () => null }

/**
 * One split-flap module. What it shows is a face: `{ plate, print }`, where
 * `plate` picks the background and `print()` makes a new node, or null.
 */
export class Flap {
  #halves = {}
  #face = OFF
  #moving = []
  #turn = 0

  constructor(className) {
    this.node = make('div', `flap ${className}`)
    for (const name of HALVES) {
      const half = make('div', `half ${name}`)
      half.append(make('div', 'face'), make('i', 'shade'))
      this.#halves[name] = half
      this.node.append(half)
    }
    this.show(OFF)
  }

  /** Shows a face at once, whatever was going on. */
  show(face) {
    this.#stop()
    this.#face = face
    this.#print('upper', face)
    this.#print('lower', face)
  }

  /** Flips through `faces` and stays on the last one. Resolves early when something else takes over. */
  async flip(faces, { delay = 0, step = 80, last = 200 } = {}) {
    this.show(this.#face)
    const turn = this.#turn
    this.node.classList.add('turning')
    for (const [i, face] of faces.entries()) {
      const settles = i === faces.length - 1
      await this.#drop(face, { duration: settles ? last : step, delay: i ? 0 : delay, settles })
      if (turn !== this.#turn) return
    }
    this.#stop()
  }

  /** One flip that lands on what is there already. */
  turnOver(timing) {
    return this.flip([this.#face], timing)
  }

  #stop() {
    this.#turn++
    for (const animation of this.#moving) animation.cancel()
    this.#moving = []
    this.node.classList.remove('turning')
  }

  async #drop(face, { duration, delay, settles }) {
    const { falling, landing, lower } = this.#halves
    this.#print('falling', this.#face)
    this.#print('landing', face)
    this.#print('upper', face)
    this.#face = face

    const half = duration / 2
    const down = { duration: half, delay, easing: FALL, fill: 'both' }
    const flat = { duration: half, delay: delay + half, easing: LAND, fill: 'both' }
    const last = landing.animate(
      settles
        ? [{ transform: 'rotateX(90deg)' }, { transform: 'none', offset: 0.62 }, { transform: 'rotateX(9deg)', offset: 0.8 }, { transform: 'none' }]
        : [{ transform: 'rotateX(90deg)' }, { transform: 'none' }],
      flat,
    )
    const animations = [
      last,
      falling.animate([{ transform: 'none' }, { transform: 'rotateX(-90deg)' }], down),
      falling.lastChild.animate({ opacity: [0, 0.7] }, down),
      landing.lastChild.animate({ opacity: [0.6, 0] }, flat),
      lower.lastChild.animate({ opacity: [0, 0.5] }, down),
    ]
    const before = this.#moving
    this.#moving = animations
    for (const animation of before) animation.cancel()

    await last.finished.catch(() => {})
    if (this.#moving === animations) this.#print('lower', face)
  }

  #print(name, face) {
    const half = this.#halves[name]
    half.dataset.plate = face.plate
    half.firstChild.replaceChildren(face.print() ?? '')
  }
}

function make(tag, className) {
  const node = document.createElement(tag)
  node.className = className
  return node
}
