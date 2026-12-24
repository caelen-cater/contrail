export const el = (tag, className, ...children) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  node.append(...children)
  return node
}

/**
 * Makes the type of `node` smaller until its one line is no wider than `room` pixels, but never smaller than
 * `least` of what the stylesheet gives it. False when it is still too wide at that.
 */
export function shrinkToFit(node, room, least = 0) {
  node.style.fontSize = ''
  const width = node.scrollWidth
  if (width <= room) return true
  const share = (room - 1) / width
  node.style.fontSize = `${parseFloat(getComputedStyle(node).fontSize) * Math.max(least, share)}px`
  return share >= least
}
