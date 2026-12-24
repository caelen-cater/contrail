/**
 * The one line everything flies along, from the lower left to the upper right.
 * It starts and ends just outside the display. Lengths in pixels.
 */
export function layLine(root) {
  const { clientWidth: width, clientHeight: height } = root
  const [low, high] = height > width ? [.27, .04] : [.4, .05]
  const x = -.06 * width
  const y = low * height
  const across = 1.12 * width
  const up = (low - high) * height
  const length = Math.hypot(across, up)
  const angle = -Math.atan2(up, across)

  root.style.setProperty('--line-x', `${x}px`)
  root.style.setProperty('--line-y', `${y}px`)
  root.style.setProperty('--line-length', `${length}px`)
  root.style.setProperty('--line-angle', `${angle}rad`)

  /**
   * How far a wedge must open, in degrees above and below the line, for the
   * whole display to fit inside it. `point` is where its tip is, in lengths of
   * the line from the start, always off the display.
   */
  function wedge(point) {
    const open = (cornerX, cornerY) => {
      const [dx, dy] = [cornerX - x, cornerY - y]
      const along = dx * Math.cos(angle) + dy * Math.sin(angle)
      const aside = dy * Math.cos(angle) - dx * Math.sin(angle)
      return Math.atan2(Math.abs(aside), Math.abs(point * length - along)) * 180 / Math.PI
    }
    return {
      above: Math.max(open(0, 0), open(width, 0)) + 2,
      below: Math.max(open(0, height), open(width, height)) + 2,
    }
  }

  return { wedge }
}
