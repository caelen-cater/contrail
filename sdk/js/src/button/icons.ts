import type { Drawing } from './dom.ts'
import { SEND } from './made.ts'

const line = (...paths: string[]): Drawing => ['svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, ...paths.map((d): Drawing => ['path', { d }])]
const solid = (d: string): Drawing => ['svg', { viewBox: '0 0 24 24', fill: 'currentColor' }, ['path', { d }]]
const SPEAKER = 'M4 9.500h3L11.500 5.500v13L7 14.500H4z'

export const ICONS = {
  send: SEND,
  close: line('m7 7 10 10M17 7 7 17'),
  next: line('m9.500 6.500 5.500 5.500-5.500 5.500'),
  play: solid('M8 5.200v13.600L18.800 12z'),
  pause: solid('M7 5.500h3.600v13H7zM13.400 5.500H17v13h-3.600z'),
  stop: solid('M7 7h10v10H7z'),
  loud: line(SPEAKER, 'M15 9.300a4 4 0 0 1 0 5.400M17.700 6.700a7.600 7.600 0 0 1 0 10.600'),
  muted: line(SPEAKER, 'm15.500 9.700 5 5M20.500 9.700l-5 5'),
}
