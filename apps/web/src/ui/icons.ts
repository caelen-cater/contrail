import logo from '../../../../design/icons/contrail-logo.svg?raw'
import mark from '../../../../design/icons/contrail-mark.svg?raw'
import send from '../../../../design/icons/send-to-contrail.svg?raw'

const drawn = (shapes: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${shapes}</svg>`
const solid = (shapes: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">${shapes}</svg>`
const SPEAKER = '<path d="M4 9.500h3L11.500 5.500v13L7 14.500H4z"/>'

const ICONS = {
  logo, mark, send,
  screen: send,
  file: drawn('<rect x="3" y="4.500" width="18" height="15" rx="2"/><path d="m4 17 5-5.500 4 4.500 2.500-2.500 4.500 4"/><path d="M15.500 9h.01" stroke-width="2.800"/>'),
  camera: drawn('<rect x="2.500" y="6.500" width="13" height="11" rx="2"/><path d="m15.500 10.800 6-3.300v9l-6-3.300"/>'),
  link: drawn('<path d="M10 14a4 4 0 0 0 5.700 0l3.600-3.600a4 4 0 0 0-5.700-5.700L12.500 5.800"/><path d="M14 10a4 4 0 0 0-5.700 0l-3.600 3.600a4 4 0 0 0 5.700 5.700l1.100-1.100"/>'),
  play: solid('<path d="M7 4.200v15.600L19.500 12z"/>'),
  pause: solid('<path d="M6 4.500h4.200v15H6zM13.800 4.500H18v15h-4.200z"/>'),
  stop: solid('<path d="M5 5h14v14H5z"/>'),
  loud: drawn(`${SPEAKER}<path d="M15 9.300a4 4 0 0 1 0 5.400M17.700 6.700a7.600 7.600 0 0 1 0 10.600"/>`),
  muted: drawn(`${SPEAKER}<path d="m15.500 9.700 5 5M20.500 9.700l-5 5"/>`),
  next: drawn('<path d="m9 5 7 7-7 7"/>'),
  go: drawn('<path d="M5 12h13M12.500 6l6 6-6 6" stroke-width="2.200"/>'),
}

export type Icon = keyof typeof ICONS

/** An icon says nothing to a screen reader. The words next to it do. */
export function icon(name: Icon): SVGElement {
  const svg = new DOMParser().parseFromString(ICONS[name], 'image/svg+xml').documentElement as unknown as SVGElement
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('class', 'icon')
  return document.importNode(svg, true)
}
