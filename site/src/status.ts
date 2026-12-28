// Asks the service whether it is there, and says the answer in words. The service has one address that costs it
// next to nothing and says what it is: /.well-known/contrail.

export const WHERE = '/.well-known/contrail'
const PATIENCE = 8000

export type Asked =
  | { kind: 'answers'; ms: number; info: Info }
  | { kind: 'strange'; ms: number }
  | { kind: 'refuses'; status: number }
  | { kind: 'silent'; offline: boolean; slow: boolean }

export interface Info {
  software?: { name?: string; version?: string } | string
  protocol?: number[]
  features?: string[]
  codeLength?: number
}

type Fetch = (address: string, how: RequestInit) => Promise<Response>

export async function ask(get: Fetch, clock: () => number, online = true): Promise<Asked> {
  const stop = new AbortController()
  const wait = setTimeout(() => stop.abort(), PATIENCE)
  const from = clock()
  try {
    const response = await get(WHERE, { cache: 'no-store', signal: stop.signal })
    const ms = Math.max(1, Math.round(clock() - from))
    if (!response.ok) return { kind: 'refuses', status: response.status }
    const info = await response.json().catch(() => null) as Info | null
    return info && Array.isArray(info.protocol) ? { kind: 'answers', ms, info } : { kind: 'strange', ms }
  } catch {
    return { kind: 'silent', offline: !online, slow: stop.signal.aborted }
  } finally {
    clearTimeout(wait)
  }
}

export interface Told { good: boolean; said: string; more: string; facts: [string, string][] }

const time = (ms: number): string => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} seconds`)

export function words(asked: Asked): Told {
  switch (asked.kind) {
    case 'answers': {
      const { info, ms } = asked
      const facts: [string, string][] = [['It answered in', `${time(ms)}, from where you are. That is one question and its way there and back.`]]
      if (info.protocol?.length) facts.push(['It speaks', `version ${info.protocol.join(' and ')} of the protocol.`])
      if (typeof info.codeLength === 'number') facts.push(['Its codes have', `${info.codeLength} characters.`])
      facts.push(['Video that finds no direct way', info.features?.includes('turn')
        ? 'may go through a server that passes it on, still encrypted. The service says it has one. This page cannot try it.'
        : 'has no server here to pass it on. Devices on the same network need none. From another network, a screen or a file can fail to arrive, and on a display with Ubuntu 24.04 or Debian 13 it usually does. Links play all the same.'])
      const software = typeof info.software === 'string' ? info.software : [info.software?.name, info.software?.version].filter(Boolean).join(' ')
      if (software) facts.push(['It runs', software])
      return {
        good: true,
        said: 'The service answers.',
        more: ms > 2000 ? 'It took its time, though. If codes are slow to be found, that is why.' : 'Displays can show their codes, and codes can be found.',
        facts,
      }
    }
    case 'strange':
      return { good: false, said: 'Something answers, but not as the service does.', more: 'A network that asks you to sign in first does this, and so does a filter between you and the service. Try from another network.', facts: [] }
    case 'refuses':
      if (asked.status === 429) return { good: false, said: 'The service is turning questions away.', more: 'It does that when it has been asked more than it is allowed, by you or by everybody. Casts that are running go on. Try again in a few minutes.', facts: [['It said', '429, too many requests.']] }
      if (asked.status === 503) return { good: false, said: 'The service is switched off for now.', more: 'Casts that are running go on, because video does not pass through it. Displays and apps come back by themselves when it does.', facts: [['It said', '503, not available.']] }
      return { good: false, said: 'The service answers with an error.', more: 'Casts that are running go on. New ones may not start until this is mended.', facts: [['It said', String(asked.status)]] }
    case 'silent':
      if (asked.offline) return { good: false, said: 'This device is not connected.', more: 'So this page cannot tell how the service is. Look at your own connection first.', facts: [] }
      return {
        good: false,
        said: asked.slow ? 'No answer within eight seconds.' : 'No answer from here.',
        more: 'That can be your connection, a network that blocks the service, or the service itself. Casts that are running go on. Displays keep trying and come back by themselves.',
        facts: [],
      }
  }
}
