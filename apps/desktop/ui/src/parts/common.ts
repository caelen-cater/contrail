/** The parts that the web sender has made already. */
export { fadeIn, h, reducedMotion, setText, show, type Part } from '../../../../web/src/ui/dom.ts'
export { codeText } from '../../../../web/src/ui/code-text.ts'
import { icon as webIcon, type Icon as WebIcon } from '../../../../web/src/ui/icons.ts'

const drawn = (shapes: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${shapes}</svg>`

/** In the same hand as those of the web sender: a grid of 24, a line of 2, round ends. */
const OURS = {
  window: drawn('<rect x="3" y="4.500" width="18" height="15" rx="2"/><path d="M3 9h18"/>'),
  region: drawn('<path d="M3.500 8V5.500a2 2 0 0 1 2-2H8M16 3.500h2.500a2 2 0 0 1 2 2V8M20.500 16v2.500a2 2 0 0 1-2 2H16M8 20.500H5.500a2 2 0 0 1-2-2V16"/>'),
  settings: drawn('<path d="M4 7.500h8M17.500 7.500H20M4 16.500h2.500M12 16.500h8"/><circle cx="14.750" cy="7.500" r="2.750"/><circle cx="9.250" cy="16.500" r="2.750"/>'),
  back: drawn('<path d="m15 5-7 7 7 7"/>'),
  display: drawn('<rect x="3" y="4.500" width="18" height="12.500" rx="2"/><path d="M8.500 20.500h7"/>'),
}

export type Icon = WebIcon | keyof typeof OURS

export function icon(name: Icon): SVGElement {
  if (!(name in OURS)) return webIcon(name as WebIcon)
  const svg = new DOMParser().parseFromString(OURS[name as keyof typeof OURS], 'image/svg+xml').documentElement as unknown as SVGElement
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('class', 'icon')
  return document.importNode(svg, true)
}
