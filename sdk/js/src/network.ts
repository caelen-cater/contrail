/**
 * Chrome asks people before a page from the internet may reach their own network. After a no, everything there looks
 * as if it were not there: a request fails like any other, and a video connection gets no answer and no error.
 */
import { ContrailError } from './error.ts'

const ASK_LIMIT = 4_000

async function isRefused(): Promise<boolean> {
  // The last is the older name for both. Browsers without them throw.
  const states = ['local-network', 'loopback-network', 'local-network-access'].map(name =>
    navigator.permissions?.query({ name: name as PermissionName }).then(({ state }) => state, () => null))
  return (await Promise.all(states)).includes('denied')
}

/** Addresses that only work on the same network. */
const isNear = (host: string): boolean =>
  /^(https?:\/\/)?(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[(::1|f[cde])|[^/:]+\.local\b)/i.test(host)

/** A bare host means https, except on this machine. The relay that served this page over plain http is on that. */
export function relayAddress(host: string): string {
  const page = globalThis.location
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)
  return page?.protocol === 'http:' && host === page.host && !local ? page.origin : host
}

export function originOf(relay: string): string {
  const address = relayAddress(relay)
  if (address.includes('://')) return address
  return `${/^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(address) ? 'http' : 'https'}://${address}`
}

/** Why a relay cannot be reached. */
export async function noConnection(relay: string, cause?: unknown): Promise<ContrailError> {
  if (isNear(relay) && await isRefused()) return new ContrailError('network_blocked', { relay, cause })
  return new ContrailError(await isDown(relay) ? 'relay_down' : 'no_connection', { relay, cause })
}

/** A page learns nothing about a socket that was turned away, but it can read the answer to a request. */
async function isDown(relay: string): Promise<boolean> {
  try {
    const { status } = await fetch(new URL('/.well-known/contrail', originOf(relay)), { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(ASK_LIMIT) })
    return status >= 500
  } catch {
    return false
  }
}

/** Why video has not got through. A network that is in the way at least lets the browser try. */
export async function noPath(peer: RTCPeerConnection | undefined): Promise<ContrailError> {
  const stats = await peer?.getStats().catch(() => null)
  const tried = [...(stats?.values() ?? [])].some(({ type, requestsSent }) => type === 'candidate-pair' && requestsSent > 0)
  return new ContrailError(!tried && await isRefused() ? 'network_blocked' : 'no_path')
}
