import type { Drawing } from '@contrail/sdk/src/button/dom.ts'
import { ICONS as SHARED } from '@contrail/sdk/src/button/icons.ts'

const line = (...paths: string[]): Drawing => ['svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, ...paths.map((d): Drawing => ['path', { d }])]

export const ICONS = {
  ...SHARED,
  tab: line('M3.500 17V7.500a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z', 'M3.500 10h17', 'M11.500 5.700V10'),
  screen: line('M3.500 14.500V6.500a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z', 'M8.500 20h7'),
  video: line('M3.500 17V7a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z', 'm10.500 9.200 4.300 2.800-4.300 2.800z'),
  link: line('M10.300 13.700a3.700 3.700 0 0 0 5.300 0l3.200-3.200a3.700 3.700 0 0 0-5.300-5.300l-1.200 1.200', 'M13.700 10.300a3.700 3.700 0 0 0-5.300 0l-3.200 3.200a3.700 3.700 0 0 0 5.300 5.300l1.200-1.200'),
  more: line('M12 6v12M6 12h12'),
  settings: line('M4 8h8.500M17 8h3M4 16h3M11.500 16H20', 'M14.750 5.750a2.250 2.250 0 1 0 0 4.500 2.250 2.250 0 0 0 0-4.500zM9.250 13.750a2.250 2.250 0 1 0 0 4.500 2.250 2.250 0 0 0 0-4.500z'),
}
