import { reducedMotion } from './dom.ts'

const DURATION = 540
const SAMPLES = 24
const SVG = 'http://www.w3.org/2000/svg'

interface Point { x: number; y: number }

/**
 * What happens when sharing starts: a point of light comes from the corner nearest to the
 * person, climbs to the display with two trails behind it, as in our mark, and becomes
 * the picture there. The trails pass behind the page, the light in front of it.
 *
 * Only `transform` and `opacity` move. The trails are drawn once and uncovered from the
 * left by a window that slides over them while they stay where they are.
 */
export function fly(display: HTMLElement, picture: HTMLElement): void {
  if (reducedMotion()) {
    picture.animate([{ opacity: 0 }, { opacity: 1 }], 200)
    return
  }
  const to = display.getBoundingClientRect()
  const end = { x: to.left + to.width * 0.74, y: to.top + to.height * 0.34 }
  const width = document.documentElement.clientWidth
  const height = innerHeight
  const start = { x: 0, y: height }

  const curve = Array.from({ length: SAMPLES + 1 }, (_, at) => pointOn(start, end, at / SAMPLES))
  // Faster and faster, like something that takes off.
  const paced = Array.from({ length: SAMPLES + 1 }, (_, at) => pointOn(start, end, (at / SAMPLES) ** 1.7))
  const flight: KeyframeAnimationOptions = { duration: DURATION * 0.66, fill: 'both' }

  const layer = document.createElement('div')
  layer.className = 'flight'
  layer.setAttribute('aria-hidden', 'true')
  const curtain = layer.appendChild(document.createElement('div'))
  curtain.className = 'flight-window'
  const sheet = curtain.appendChild(document.createElement('div'))
  sheet.className = 'flight-sheet'
  sheet.append(trails(curve, width, height))
  const light = document.createElement('i')
  light.className = 'flight-light'
  light.setAttribute('aria-hidden', 'true')
  document.body.append(layer, light)

  const hiddenPart = (p: Point) => width - p.x
  curtain.animate(paced.map(p => ({ transform: `translateX(${-hiddenPart(p)}px)` })), flight)
  sheet.animate(paced.map(p => ({ transform: `translateX(${hiddenPart(p)}px)` })), flight)
  light.animate(
    paced.map((p, at) => ({ transform: `translate(${p.x}px, ${p.y}px) scale(${0.6 + 0.6 * at / SAMPLES})` })),
    flight,
  )
  light.animate([{ opacity: 1 }, { opacity: 0 }], { delay: DURATION * 0.66, duration: 70, fill: 'forwards' })

  picture.style.transformOrigin = `${(end.x - to.left) / to.width * 100}% ${(end.y - to.top) / to.height * 100}%`
  picture.animate(
    [{ opacity: 0, transform: 'scale(0.04)' }, { opacity: 1, transform: 'scale(0.3)', offset: 0.25 }, { opacity: 1, transform: 'none' }],
    { delay: DURATION * 0.6, duration: DURATION * 0.4, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'backwards' },
  )
  const fading = sheet.animate([{ opacity: 1 }, { opacity: 0 }], { delay: DURATION * 0.75, duration: 700, fill: 'forwards', easing: 'ease-out' })
  fading.onfinish = () => {
    layer.remove()
    light.remove()
  }
}

/** Nearly level at first, then up: the curve of the mark. */
function pointOn(a: Point, b: Point, t: number): Point {
  const bend = { x: a.x + (b.x - a.x) * 0.62, y: a.y + (b.y - a.y) * 0.16 }
  const mix = (p: number, q: number, r: number) => (1 - t) ** 2 * p + 2 * (1 - t) * t * q + t * t * r
  return { x: mix(a.x, bend.x, b.x), y: mix(a.y, bend.y, b.y) }
}

function trails(curve: Point[], width: number, height: number): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
  svg.setAttribute('width', String(width))
  svg.setAttribute('height', String(height))
  for (const [side, className] of [[1, 'trail far'], [-1, 'trail near']] as const) {
    const path = document.createElementNS(SVG, 'path')
    path.setAttribute('d', ribbon(curve, side))
    path.setAttribute('class', className)
    svg.append(path)
  }
  return svg
}

/** One trail: nothing where it began, widest at the light, and a little to the side of the other. */
function ribbon(curve: Point[], side: 1 | -1): string {
  const edges = curve.map((p, at) => {
    const q = curve[Math.min(at + 1, curve.length - 1)]!
    const o = curve[Math.max(at - 1, 0)]!
    const length = Math.hypot(q.x - o.x, q.y - o.y) || 1
    const across = { x: -(q.y - o.y) / length, y: (q.x - o.x) / length }
    const grown = at / (curve.length - 1)
    const near = side * grown * 1.5
    const far = side * grown * 8
    return [
      `${(p.x + across.x * near).toFixed(1)} ${(p.y + across.y * near).toFixed(1)}`,
      `${(p.x + across.x * far).toFixed(1)} ${(p.y + across.y * far).toFixed(1)}`,
    ] as const
  })
  return `M${edges.map(([near]) => near).join('L')}L${edges.map(([, far]) => far).reverse().join('L')}Z`
}
