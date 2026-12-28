// Which sky the first screen shows before the live one has painted itself: the sun's height over a rough place for
// this clock's time zone, as the scene itself goes by when nobody has named a place.

export type Tone = 'dawn' | 'day' | 'gold' | 'dusk' | 'night'
export const TONES: readonly Tone[] = ['dawn', 'day', 'gold', 'dusk', 'night']

const LATITUDES: Readonly<Record<string, number>> = { Europe: 50, America: 38, Asia: 32, Africa: 5, Australia: -32, Pacific: -14, Atlantic: 35, Indian: -12 }
const RAD = Math.PI / 180

/** The colour at the top of each still sky, which a phone's browser wears around the page. */
export const TOPS: Readonly<Record<Tone, string>> = { dawn: '#1f3872', day: '#2161b8', gold: '#3f70a9', dusk: '#1f3771', night: '#0b1022' }

export interface Moment {
  /** Milliseconds since 1970. */
  time: number
  /** Minutes behind UTC in winter, as `getTimezoneOffset` gives them: without summer time a clock is close to the sun's own. */
  winterOffset: number
  /** An IANA time zone, or nothing. */
  zone?: string | undefined
}

/** Degrees above the horizon. */
export function sunHeight({ time, winterOffset, zone }: Moment): number {
  const latitude = (LATITUDES[zone?.split('/')[0] ?? ''] ?? 40) * RAD
  const hour = solarHour({ time, winterOffset })
  const year = new Date(time).getUTCFullYear()
  const day = (time - Date.UTC(year, 0, 1)) / 86_400_000
  const lean = -23.44 * RAD * Math.cos((2 * Math.PI * (day + 10)) / 365)
  return Math.asin(Math.sin(latitude) * Math.sin(lean) + Math.cos(latitude) * Math.cos(lean) * Math.cos((hour - 12) * 15 * RAD)) / RAD
}

export function solarHour({ time, winterOffset }: Pick<Moment, 'time' | 'winterOffset'>): number {
  return (((time / 3_600_000 - winterOffset / 60) % 24) + 24) % 24
}

/** How high the sun stands before light ink reads on the sky around the code. Lower, the air there is pale. Measured on the live scene. */
const DAY = 11
/** And how low before the sky overhead is deep again, and light ink is back. The same on either side of the day. */
const LOW = 3.5

export function tone(moment: Moment): Tone {
  const height = sunHeight(moment)
  if (height > DAY) return 'day'
  if (height < -9) return 'night'
  if (height > LOW) return 'gold'
  return solarHour(moment) < 12 ? 'dawn' : 'dusk'
}

export const isTone = (name: string | null): name is Tone => TONES.includes(name as Tone)

/** Which ink stands where on each sky: by the code, and at the foot. The top is always light. */
export const INKS: Readonly<Record<Tone, { code: 'light' | 'dark'; foot: 'light' | 'dark' }>> = {
  dawn: { code: 'light', foot: 'dark' },
  day: { code: 'light', foot: 'dark' },
  gold: { code: 'dark', foot: 'dark' },
  dusk: { code: 'light', foot: 'dark' },
  night: { code: 'light', foot: 'light' },
}

/** The time by the clock of this place, as the display writes it: the digits, and the half of the day where a place counts in twelves. */
export function clockParts(now: Date, locale?: string): { digits: string; half: string } {
  const parts = new Intl.DateTimeFormat(locale ?? [], { hour: 'numeric', minute: '2-digit' }).formatToParts(now)
  return {
    digits: parts.filter(part => part.type === 'hour' || part.type === 'minute' || (part.type === 'literal' && part.value.trim() !== '')).map(part => part.value).join(''),
    half: parts.find(part => part.type === 'dayPeriod')?.value.toLowerCase() ?? '',
  }
}

/** The same without the half of the day, which the sky says. */
export const clockText = (now: Date, locale?: string): string => clockParts(now, locale).digits
