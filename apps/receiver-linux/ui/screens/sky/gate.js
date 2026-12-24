/**
 * The two moments the display changes hands, both along the trail's line.
 *
 * Leaving: a light runs up the line, the twin trails behind it part, and
 * between them is black. Coming back: the light runs down the same line and
 * the sky opens behind it.
 *
 * Every shape is a plain black box turning about the light, so there is nothing
 * to rasterise. The stylesheet always describes the end state and the
 * animations only lie on top, so stopping halfway is a jump to the end.
 */
export function gate(root) {
  const $ = selector => root.querySelector(selector)
  const box = $('.sky-gate')
  const dark = $('.sky-dark')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let moving = []

  function stop() {
    for (const animation of moving) animation.cancel()
    moving = []
    box.hidden = true
  }

  async function run(direction, token, moves) {
    stop()
    const duration = milliseconds(getComputedStyle(root).getPropertyValue(token))
    const mine = moving = moves.map(([selector, keyframes, easing = 'linear']) => $(selector).animate(keyframes, { duration, easing }))
    box.dataset.direction = direction
    box.hidden = reduced.matches
    await Promise.allSettled(mine.map(animation => animation.finished))
    if (moving === mine) stop()
  }

  return {
    stop,

    depart(line) {
      if (reduced.matches) return run('up', '--motion-depart', [['.sky-dark', { opacity: [0, 1] }]])
      const { above, below } = line.wedge(2)
      const rush = 'cubic-bezier(.42, .05, .8, .7)'
      const part = 'cubic-bezier(.6, .02, .75, .6)'
      const fly = { transform: ['translateX(calc(-.06 * var(--line-length)))', 'translateX(calc(2 * var(--line-length)))'] }
      return run('up', '--motion-depart', [
        ['.sky-dark', { opacity: [0, 0, 1], offset: [0, .97, 1] }],
        ['.light', fly, rush],
        ['.light', { opacity: [0, 1, 1], offset: [0, .14, 1] }],
        ['.slit.above', fly, rush],
        ['.slit.below', fly, rush],
        ['.slit.above .black', { transform: ['rotate(.3deg)', `rotate(${above}deg)`] }, part],
        ['.slit.below .black', { transform: ['rotate(-.3deg)', `rotate(${-below}deg)`] }, part],
        ['.sky-sign', { transform: ['none', 'translate(8vmin, -1.8vmin)'] }, 'cubic-bezier(.6, 0, 1, .7)'],
      ])
    },

    arrive(line) {
      if (reduced.matches) return run('down', '--motion-arrive', [['.sky-dark', { opacity: [1, 0], visibility: ['visible', 'visible'] }]])
      const { above, below } = line.wedge(-1.2)
      const glide = 'cubic-bezier(.3, .35, .5, 1)'
      const fly = turn => ({ transform: [`translateX(var(--line-length)) rotate(0deg)`, `translateX(calc(-1.2 * var(--line-length))) rotate(${turn}deg)`] })
      return run('down', '--motion-arrive', [
        ['.sky-dawn', { opacity: [1, 0] }, 'cubic-bezier(.5, 0, .7, 1)'],
        ['.half.above', fly(-above), glide],
        ['.half.below', fly(below), glide],
        ['.light', fly(0), glide],
        ['.sky-sign', { transform: ['translate(8vmin, -1.8vmin)', 'none'] }, 'cubic-bezier(.2, .7, .2, 1)'],
      ])
    },
  }
}

const milliseconds = time => parseFloat(time) * (time.trim().endsWith('ms') ? 1 : 1000)
