/** Every sentence of the button and its panel, in the words of the web sender: what went wrong, then what to do next. */
import { plainSite, type ContrailError } from '../error.ts'
import type { View } from './caster.ts'

export interface Message {
  readonly title: string
  readonly body: string
  /** What the button under it says. None when trying again is no use. */
  readonly again?: string
}

let troubles: typeof import('./troubles.ts') | null = null

/** Fetches the words for what can go wrong. */
export const loadTroubles = (): Promise<void> => import('./troubles.ts').then(loaded => void (troubles = loaded), () => {})

/** What went wrong and what to do next. `name` is that of the display, if it has said it, and `site` where its codes are looked up. */
export const explain = (error: ContrailError, name: string | null, site: string): Message =>
  troubles?.explain(error, name, site) ?? { title: 'Part of this page did not load', body: 'Check your internet connection, then try again.', again: 'Try again' }

/** What a code looks like, and where on the display it is. */
export const whereCode = (site: string): string => `It looks like K7\u00a04M9X. The display shows it next to ${plainSite(site)}.`

const isPicture = ({ status }: View): boolean => status?.media?.mime?.startsWith('image/') ?? false

/** What is happening on the display, in a few words. */
function happening(view: View): string {
  const tv = view.device?.name ?? 'the display'
  switch (view.status?.state) {
    case 'playing': return `${isPicture(view) ? 'Showing' : 'Playing'} on ${tv}`
    case 'paused': return `Paused on ${tv}`
    case 'ended': return `Finished on ${tv}`
    default: return `Loading on ${tv}`
  }
}

/** The heading of the panel and the sentence under it. */
export function heading(view: View, { me, site, known, title }: { me: string; site: string; known: boolean; title: string }): Message {
  const tv = view.device?.name ?? 'the display'
  switch (view.scene) {
    case 'pick': return known ? { title: 'Send to a display', body: '' } : { title: 'Enter the code on your display', body: whereCode(site) }
    case 'connecting': return { title: view.approval ? `Putting it on ${tv}` : `Finding ${tv}`, body: 'This takes a moment.' }
    case 'queue': return { title: `Waiting for ${tv}`, body: 'It asks about one person at a time. Yours comes up by itself.' }
    case 'approve': return { title: `Say yes on ${tv}`, body: `It is asking about ${me}. Use its remote or touch the screen.` }
    case 'number': return { title: `Type the number ${tv} shows`, body: `Two digits, for ${me}.` }
    case 'replace': return { title: `${view.replace!.owner} is showing something on ${tv}. Replace it?`, body: '' }
    case 'remote': return { title: view.status?.media?.title || title, body: happening(view) }
    case 'trouble': return explain(view.error!, view.device?.name ?? null, site)
  }
}

/** What the button on the page says instead of its own words. */
export function onButton(view: View, title: string): string {
  switch (view.scene) {
    case 'pick': case 'trouble': return ''
    case 'connecting': return 'Connecting'
    case 'number': return 'Type the number'
    case 'replace': return `${view.device?.name} is in use`
    case 'remote': return happening(view)
    default: return title
  }
}

/** What covers the cast, when something does. */
export function covered({ connection, device, status, note }: View): string {
  const tv = device?.name ?? 'The display'
  if (connection === 'down') return `The connection to ${tv} dropped. Getting it back.`
  if (status?.hidden === 'display_off') return `${tv} seems to be switched off.`
  if (status?.hidden) return `${tv} is showing something else for a moment. This comes back by itself.`
  return note ?? ''
}

export const straying = (char: string): string =>
  '0O'.includes(char) ? 'No code has an O or a 0 in it. It may be a Q or a D.'
    : '1IL'.includes(char) ? 'No code has a 1, an I or an L in it. It may be a 7, a T or a J.'
      : 'Codes only have letters and numbers in them.'

export const NOT_WHOLE = 'That is not the whole code yet. It has two groups, and four characters in the second.'

/** `83000` is `1:23`. Hours appear when `of`, the longest time next to it, has them. */
export function clock(ms: number, of = ms): string {
  const seconds = Math.floor(ms / 1000)
  const two = (n: number) => String(n).padStart(2, '0')
  const minutes = Math.floor(seconds / 60)
  return of >= 3_600_000 ? `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(seconds % 60)}` : `${minutes}:${two(seconds % 60)}`
}

/** The same for a screen reader. */
export function spokenTime(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  const parts = [[Math.floor(seconds / 3600), 'hour'], [Math.floor(seconds / 60) % 60, 'minute'], [seconds % 60, 'second']] as const
  return parts.filter(([n]) => n > 0).map(([n, one]) => `${n} ${one}${n === 1 ? '' : 's'}`).join(' ') || '0 seconds'
}
