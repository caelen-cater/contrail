/** Whether some text holds a link from a display's QR code. The client checks the rest of it. */
export function findLink(text: string): string | null {
  return /(?:https?|contrail):\/\/\S*?\/?c\/[a-z2-7]{20}\b[^\s<>"]*/i.exec(text)?.[0] ?? null
}

/** The device ID in the address of this page, if it has one. */
export const deviceInPath = (path: string): string | null => /^\/c\/([a-z2-7]{20})\/?$/.exec(path)?.[1] ?? null

/** A typed code that came with the address, as in `/send#code=K7QM2X`, just as it was written. */
export const codeInAddress = (hash: string): string | null => new URLSearchParams(hash.slice(1)).get('code')?.trim().slice(0, 40) || null

/** The same link, for the installed app (PROTOCOL.md, section 8.2). */
export function appLink(link: string, relay: string): string | null {
  const url = new URL(link)
  const id = deviceInPath(url.pathname)
  if (!id || !url.hash) return null
  if (!url.searchParams.has('r')) url.searchParams.set('r', relay)
  return `contrail://c/${id}?${url.searchParams}${url.hash}`
}

/**
 * What a person typed as an address, made whole, or `null` when a display could not
 * open it. `example.org/film.mp4` means `https://example.org/film.mp4`.
 */
export function mediaAddress(text: string): string | null {
  const trimmed = text.trim()
  const whole = /^[a-z][a-z\d+.-]*:/i.test(trimmed) && !/^[^/]+:\d/.test(trimmed) ? trimmed : `https://${trimmed}`
  let url: URL
  try { url = new URL(whole) } catch { return null }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (!url.hostname.includes('.') && url.hostname !== 'localhost' && !url.hostname.startsWith('[')) return null
  return url.href.length <= 8192 ? url.href : null
}

/** A title from the last part of an address: `Big%20Buck_Bunny.mp4` gives `Big Buck Bunny`. */
export function titleFromAddress(address: string): string {
  const url = new URL(address)
  const last = url.pathname.split('/').filter(Boolean).at(-1) ?? ''
  let name = last
  try { name = decodeURIComponent(last) } catch { /* A stray % sign. The raw text will do. */ }
  return withoutEnding(name).replace(/[_+]+/g, ' ').trim() || url.hostname
}

/** `Harbour.mp4` gives `Harbour`. */
export const withoutEnding = (name: string): string => name.replace(/(?<=.)\.[a-z\d]{2,5}$/i, '')
