/**
 * Chrome asks people before a page from the internet may reach their own network. After a no, everything there looks
 * as if it were not there: a request fails like any other, and a video connection gets no answer and no error.
 */
import { ContrailError } from './error.ts'

async function isRefused(): Promise<boolean> {
  // The last is the older name for both. Browsers without them throw.
  const states = ['local-network', 'loopback-network', 'local-network-access'].map(name =>
    navigator.permissions?.query({ name: name as PermissionName }).then(({ state }) => state, () => null))
  return (await Promise.all(states)).includes('denied')
}

/** Addresses that only work on the same network. */
const isNear = (host: string): boolean =>
  /^(https?:\/\/)?(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[(::1|f[cde])|[^/:]+\.local\b)/i.test(host)

/** Why a relay cannot be reached. */
export async function noConnection(relay: string, cause?: unknown): Promise<ContrailError> {
  const blocked = isNear(relay) && await isRefused()
  return new ContrailError(blocked ? 'network_blocked' : 'no_connection', { relay, cause })
}

/** Why video has not got through. A network that is in the way at least lets the browser try. */
export async function noPath(peer: RTCPeerConnection | undefined): Promise<ContrailError> {
  const stats = await peer?.getStats().catch(() => null)
  const tried = [...(stats?.values() ?? [])].some(({ type, requestsSent }) => type === 'candidate-pair' && requestsSent > 0)
  return new ContrailError(!tried && await isRefused() ? 'network_blocked' : 'no_path')
}
