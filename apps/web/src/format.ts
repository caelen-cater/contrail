/** `83000` is `1:23`. Hours appear when `of`, the longest time next to it, has them. */
export function clock(ms: number, of = ms): string {
  const seconds = Math.floor(ms / 1000)
  const two = (n: number) => String(n).padStart(2, '0')
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  return of >= 3_600_000 ? `${hours}:${two(minutes)}:${two(seconds % 60)}` : `${minutes}:${two(seconds % 60)}`
}

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`

/** The same for a screen reader: `1 minute 23 seconds`. */
export function spokenTime(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  const parts = [
    [Math.floor(seconds / 3600), 'hour'],
    [Math.floor(seconds / 60) % 60, 'minute'],
    [seconds % 60, 'second'],
  ] as const
  const said = parts.filter(([n]) => n > 0).map(([n, one]) => count(n, one))
  return said.join(' ') || '0 seconds'
}

/** When to come back: `in 14 minutes, at about 16:20`. */
export function comeBack(seconds: number, now = new Date(), locale?: string): string {
  if (seconds < 60) return `in ${count(Math.max(1, Math.ceil(seconds)), 'second')}`
  const minutes = Math.ceil(seconds / 60)
  const wait = minutes < 100 ? count(minutes, 'minute') : count(Math.round(minutes / 60), 'hour')
  const at = new Date(now.getTime() + seconds * 1000).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
  return `in ${wait}, at about ${at}`
}
