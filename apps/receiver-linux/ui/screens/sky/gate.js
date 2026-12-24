/**
 * The two moments the display changes hands, along the trail's line.
 *
 * Leaving: a point of light runs up the line. The twin trails behind it part,
 * and what shows between them is black. Coming back: the light runs down the
 * same line and the sky opens behind it.
 *
 * Every shape is a plain black box turning about the point of light, so there
 * is nothing to rasterise. Stopping halfway jumps to the end, because the end
 * is what the stylesheet says; the animations only lie on top.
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

  async function run(direction, time, parts) {
    stop()
    const mine = moving = parts.map(([node, keyframes, easing = 'linear']) => node.animate(keyframes, { duration: time, easing }))
    box.hidden = false
    box.dataset.direction = direction
    await Promise.allSettled(mine.map(animation => animation.finished))
    if (moving === mine) stop()
  }

  return {
    stop,

    depart() {
      const time = duration('--motion-depart')
      if (reduced.matches) return run('none', time, [[dark, { opacity: [0, 1] }]])
      const fly = { transform: ['translateX(0)', 'translateX(66.6%)'] }
      const run_ = 'cubic-bezier(.4, 0, .8, .6)'
      const open = 'cubic-bezier(.7, 0, .75, .5)'
      return run('depart', time, [
        [dark, { opacity: [0, 0, 1], offset: [0, .97, 1] }],
        [$('.slit.up'), fly, run_],
        [$('.slit.down'), fly, run_],
        [$('.slit.up > div'), { transform: ['rotate(.1deg)', 'rotate(34deg)'] }, open],
        [$('.slit.down > div'), { transform: ['rotate(-.1deg)', 'rotate(-34deg)'] }, open],
        [$('.glow'), { opacity: [0, .9, 0], offset: [0, .45, 1] }],
        [$('.sky-sign'), { transform: ['none', 'translate(7vmin, -2.4vmin)'] }, 'cubic-bezier(.6, 0, 1, .7)'],
      ])
    },

    arrive() {
      const time = duration('--motion-arrive')
      if (reduced.matches) return run('none', time, [[dark, { opacity: [1, 0] }]])
      const run_ = 'cubic-bezier(.2, .5, .3, 1)'
      const open = 'cubic-bezier(.25, .4, .3, 1)'
      return run('arrive', time, [
        [$('.half.up'), { transform: ['translateX(0) rotate(0)', 'translateX(-55%) rotate(-32deg)'] }, run_],
        [$('.half.down'), { transform: ['translateX(0) rotate(0)', 'translateX(-55%) rotate(32deg)'] }, run_],
        [$('.glow'), { opacity: [0, 1, 0], offset: [0, .3, 1] }],
        [$('.sky-sign'), { transform: ['translate(5vmin, -1.7vmin)', 'none'] }, open],
      ])
    },
  }

  function duration(token) {
    const value = getComputedStyle(root).getPropertyValue(token)
    return parseFloat(value) * (value.includes('ms') ? 1 : 1000)
  }
}
