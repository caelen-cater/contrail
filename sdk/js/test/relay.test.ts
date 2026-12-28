import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createContrail } from '../src/client.ts'
import { Contrail } from '../src/contrail.ts'
import type { ContrailError } from '../src/error.ts'
import { toText } from '../src/storage.ts'

const LINK = 'https://cast.example.org/c/mfrggzdfmztwq2lknnwg?r=cast.example.org#k=3q2-7wAAAAAAAAAAAAAAAA'
const NEARBY = LINK.replace('#', '&a=192.168.1.20:27272#')
const engine = readFileSync(new URL('../../../core/contrail-wasm/pkg/contrail_wasm_bg.wasm', import.meta.url))

/** What becomes of a socket: it is turned away with a code, or nobody answers it. */
let sockets: (url: string) => number | 'silence'
const opened: string[] = []

class Socket {
  onclose = (_: { code: number }) => {}
  constructor(url: string) {
    opened.push(url)
    const code = sockets(url)
    if (code !== 'silence') setTimeout(() => this.onclose({ code }), 5)
  }
  close() {}
}

/** What the engine keeps of a display that is on another relay than the one this sender looks codes up on. */
function pairingWith(relay: string): string {
  const text = (value: string) => [0x60 + value.length, ...new TextEncoder().encode(value)]
  const key = [0x58, 32, ...new Uint8Array(32).fill(7)]
  return toText(Uint8Array.from([
    0xa7, ...text('v'), 1, ...text('idk'), ...key, ...text('xpk'), ...key, ...text('kind'), ...text('receiver'), ...text('name'), ...text('Den'),
    ...text('guest'), 0xf4, ...text('relay'), ...text(relay),
  ]))
}

const asked: string[] = []
/** The real engine, with a relay that answers every request with `status`. */
async function start(status: number | 'silence', headers = {}) {
  vi.stubGlobal('fetch', async (url: URL | string) => {
    asked.push(String(url))
    if (status === 'silence') throw new TypeError('Failed to fetch')
    return new Response('{}', { status, headers })
  })
  const kept = new Map([['contrail.displays', JSON.stringify([{ id: 'den', name: 'Den', pairing: pairingWith('other.example.org'), usedAt: 1 }])]])
  return createContrail({ wasm: engine, storage: { get: key => kept.get(key), set: (key, value) => void kept.set(key, value) } })
}

/** How it ends, and after how many milliseconds. */
async function ending(doing: Promise<unknown>): Promise<{ reason: string; relay: string | undefined; retryAfter: number | undefined; after: number }> {
  const from = performance.now()
  let end: ContrailError | undefined
  let after = 0
  doing.catch(thrown => {
    end = thrown
    after = performance.now() - from
  })
  for (let step = 0; step < 300 && !end; step++) await vi.advanceTimersByTimeAsync(100)
  return { reason: end!.reason, relay: end!.details.relay, retryAfter: end!.details.retryAfter, after }
}

beforeEach(() => {
  vi.useFakeTimers()
  opened.length = asked.length = 0
  const quiet = { addEventListener() {}, removeEventListener() {} }
  vi.stubGlobal('document', { visibilityState: 'visible', ...quiet })
  vi.stubGlobal('addEventListener', () => {})
  vi.stubGlobal('removeEventListener', () => {})
  vi.stubGlobal('WebSocket', Socket)
  sockets = () => 1006
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a link whose relay lets nobody in', () => {
  it('says at once that the relay is out of order, and which one', async () => {
    const contrail = await start(503)
    const { after, ...end } = await ending(contrail.pair(LINK))
    expect(end).toMatchObject({ reason: 'relay_down', relay: 'cast.example.org' })
    expect(after).toBeLessThan(1000)
    expect(asked).toEqual(['https://cast.example.org/.well-known/contrail'])
  })

  it('says when to come back when there have been too many', async () => {
    const contrail = await start(429, { 'retry-after': '60' })
    expect(await ending(contrail.pair(LINK))).toMatchObject({ reason: 'relay_busy', relay: 'cast.example.org', retryAfter: 60 })
  })

  it('looks for as long as before when the relay does not say anything', async () => {
    const contrail = await start('silence')
    const { after, ...end } = await ending(contrail.pair(LINK))
    expect(end).toMatchObject({ reason: 'no_connection', relay: 'cast.example.org' })
    expect([after > 19_000, opened.length > 3]).toEqual([true, true])
  })

  it('gives a relay that is only slow its time', async () => {
    sockets = () => 'silence'
    const contrail = await start(200)
    expect((await ending(contrail.pair(LINK))).after).toBeGreaterThan(19_000)
  })

  it('goes on while the display may still answer from the same network', async () => {
    sockets = url => (url.includes('192.168.1.20') ? 'silence' : 1006)
    const contrail = await start(503)
    let end: ContrailError | undefined
    contrail.pair(NEARBY).catch(thrown => (end = thrown))
    await vi.advanceTimersByTimeAsync(5000)
    expect(end).toBeUndefined()
    contrail.release({ id: 'mfrggzdfmztwq2lknnwg', name: null, known: false })
  })

  it('knows when the relay does not want this browser', async () => {
    sockets = () => 4003
    const contrail = await start(200)
    expect(await ending(contrail.pair(LINK))).toMatchObject({ reason: 'relay_refused', relay: 'cast.example.org' })
  })
})

describe('a display that this browser knows, on another relay', () => {
  it('is asked for there, and that is the relay which is out of order', async () => {
    const contrail = await start(503)
    const [den] = contrail.devices
    const { after, ...end } = await ending(contrail.connect(den!))
    expect(end).toMatchObject({ reason: 'relay_down', relay: 'other.example.org' })
    expect(after).toBeLessThan(1000)
  })

  it('or cannot be reached', async () => {
    const contrail = await start('silence')
    expect(await ending(contrail.connect(contrail.devices[0]!))).toMatchObject({ reason: 'no_connection', relay: 'other.example.org' })
  })
})

describe('the name of a relay', () => {
  it('may be written as a browser shows it', async () => {
    const contrail = await start(404)
    for (const [relay, url] of [
      ['https://contrail.sh/', 'https://contrail.sh/v1/pair/code/'], ['contrail.sh/', 'https://contrail.sh/v1/pair/code/'], ['http://localhost:8080/', 'http://localhost:8080/v1/pair/code/'],
      ['http://[fd00::20]:8080', 'http://[fd00::20]:8080/v1/pair/code/'],
    ] as const) {
      asked.length = 0
      expect(await ending(contrail.pairCode('K74M9X', relay))).toMatchObject({ reason: 'code_unknown', relay: relay.replace(/\/$/, '') })
      expect(asked[0]).toBe(`${url}K7`)
    }
    expect(new Contrail({ relay: 'https://contrail.sh/' }).relay).toBe('https://contrail.sh')
  })

  it.each(['wss://contrail.sh', 'https://contrail.sh/api', 'my relay', 'https://', 'me@contrail.sh'])('%s is a mistake, and not a wrong code', async relay => {
    expect(() => new Contrail({ relay })).toThrow(expect.objectContaining({ reason: 'unexpected', message: expect.stringContaining(`"${relay}" is not a relay`) }))
    const contrail = await start(404)
    expect((await ending(contrail.pairCode('K74M9X', relay))).reason).toBe('unexpected')
  })
})
