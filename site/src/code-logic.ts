// The parts of the code box that need no page: what it says, and where a finished code goes.
import type { Rejected } from '../../apps/web/src/code.ts'
import { codeInAddress, deviceInPath, findLink } from '../../apps/web/src/link.ts'

export const REJECTED: Readonly<Record<Rejected, string>> = {
  o: 'No code has an O or a 0 in it. It may be a Q or a D.',
  i: 'No code has a 1, an I or an L in it. It may be a 7, a T or a J.',
  other: 'Codes only have letters and numbers in them.',
}
export const TOO_SHORT = 'That code is too short. Look at the display again.'
export const NO_CODE_YET = 'Type the code the display shows.'

/** The web sender, with the code in the fragment, which no server is sent. */
export const addressFor = (chars: string): string => `/send#code=${encodeURIComponent(chars)}`

/** The length of the longest code this service gives out, from what `/.well-known/contrail` answered. Null when it did not say. */
export function longestFrom(answer: unknown): number | null {
  const length = (answer as { codeLength?: unknown } | null)?.codeLength
  return typeof length === 'number' && Number.isInteger(length) && length >= 6 && length <= 16 ? length : null
}

/** What was put into the box when it is no code but a whole link: the one in a display's QR code, or one to the page that sends. */
export type Link = { kind: 'display'; address: string } | { kind: 'code'; code: string }

/**
 * Reads a link out of pasted text. The link of a display leads to the page that opens it, with its secret still in
 * the fragment, which no server is sent. `host` is the host of this page: a link that names another service is
 * left as it is, because that service has its own page that sends.
 */
export function linkIn(text: string, host: string): Link | null {
  const link = findLink(text)
  if (link) {
    let url: URL
    try { url = new URL(link) } catch { return null }
    // `contrail://c/<id>` has the `c` where an address has its host.
    const app = url.protocol === 'contrail:'
    const id = app ? /^\/{0,2}(?:c\/)?([a-z2-7]{20})\/?$/i.exec(`${url.host === 'c' ? '' : url.host}${url.pathname}`)?.[1]?.toLowerCase() : deviceInPath(url.pathname.toLowerCase())
    if (!id) return null
    if (!app && url.host !== host) return { kind: 'display', address: url.href }
    return { kind: 'display', address: `/c/${id}${url.search}${url.hash}` }
  }
  const sender = /\/send\/?(#\S+)/i.exec(text)
  const code = sender ? codeInAddress(sender[1]!) : null
  return code ? { kind: 'code', code } : null
}
