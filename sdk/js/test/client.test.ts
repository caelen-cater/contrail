import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CastEnd, Mine, Session, Status } from '../src/api.ts'
import type { Body } from '../src/core.ts'
import type { LinkEvents } from '../src/driver.ts'
import { Emitter } from '../src/emitter.ts'
import { ContrailError } from '../src/error.ts'

/** A display at the other end of a link, which says yes to everything unless the test has another answer. */
class Display extends Emitter<LinkEvents> {
  static now: Display
  readonly heard: { type: string; body: Body }[] = []
  readonly answers: Record<string, (body: Body) => Promise<unknown>> = {}
  isClosed = false
  relay = null
  constructor() {
    super()
    Display.now = this
  }
  async request(type: string, body: Body = {}): Promise<unknown> {
    this.heard.push({ type, body })
    return this.answers[type]?.(body)
  }
  tell() {}
  iceServers = async () => ({ servers: [], ttl: 60, at: 0 })
  proceed() {
    this.say('hello', { name: 'Kitchen TV' })
    this.say('approval', { state: 'accepted', remember: true })
    this.say('caps', { modes: ['url', 'mirror', 'file'] })
    this.shows('idle')
  }
  forget() {}
  close() { this.isClosed = true }

  say(event: 'hello' | 'approval' | 'caps' | 'status' | 'session-closed', body: Body): void {
    this.emit(event, { event, body } as never)
  }
  /** What is on, and whose it is. */
  shows(state: Status['state'], sid?: string, owner = { id: '', name: 'Chrome' }, mode = 'url'): void {
    this.say('status', { rev: 1, state, volume: { level: 1, muted: false }, ...(sid && { session: { sid, mode, owner } }) })
  }
  /** The session that the last thing was opened as. */
  get opened(): string {
    return String(this.heard.findLast(({ type }) => type === 'session.open')?.body['sid'])
  }
}
vi.mock('../src/driver.ts', async original => ({ ...(await original<object>()), LinkDriver: Display }))
vi.mock('../src/rtc.ts', () => {
  const link = class { offer() {} async start() {} stop() {} async hold() {} }
  return { FileLink: link, MirrorLink: link }
})

const { createContrail } = await import('../src/client.ts')
const FILM = { url: 'https://example.org/film.mp4' }
const file = new File(['x'], 'notes.txt')

async function start() {
  const kept = new Map([['contrail.displays', JSON.stringify([{ id: 'tv', name: 'Kitchen TV', pairing: 'AAAA', usedAt: 1 }])]])
  const wasm = readFileSync(new URL('../../../core/contrail-wasm/pkg/contrail_wasm_bg.wasm', import.meta.url))
  const contrail = await createContrail({ wasm, storage: { get: key => kept.get(key), set: (key, value) => void kept.set(key, value) } })
  const session = await contrail.connect(contrail.devices[0]!)
  const display = Display.now
  const mine: (Mine | null)[] = []
  const ends: CastEnd[] = []
  session.on('mine', now => mine.push(now))
  session.on('end', end => ends.push(end))
  const me = { id: contrail.id!, name: 'Chrome' }
  return { contrail, session, display, mine, ends, me }
}
const reasonOf = (doing: Promise<unknown>) => doing.then(() => 'fine', thrown => (thrown instanceof ContrailError ? thrown.reason : thrown))

beforeEach(() => void vi.stubGlobal('RTCPeerConnection', class {}))
afterEach(() => void vi.unstubAllGlobals())

describe('one thing after another', () => {
  it('says that the first is over before the second is there, and it stays over when the second is refused', async () => {
    const { session, display, mine, ends, me } = await start()
    await session.castFile(new File(['x'], 'film.mp4'))
    const first = display.opened
    display.shows('playing', first, me, 'file')
    display.answers['media.load'] = async () => { throw new ContrailError('format') }
    expect(await reasonOf(session.castFile(file))).toBe('format')
    display.shows('idle')
    expect([session.mine, mine.map(now => now?.sid)]).toEqual([null, [first, undefined]])
    expect(ends).toEqual([{ mode: 'file', reason: 'replaced' }])
  })

  it('says it once when the second comes up', async () => {
    const { session, display, mine, ends, me } = await start()
    await session.cast(FILM)
    const first = display.opened
    display.shows('playing', first, me)
    await session.cast({ url: 'https://example.org/other.mp4' })
    const second = display.opened
    display.say('session-closed', { sid: first, reason: 'replaced' })
    display.shows('playing', second, me)
    expect([mine.map(now => now?.sid), ends]).toEqual([[first, undefined, second], [{ mode: 'url', reason: 'replaced' }]])
  })

  it('has the first back when the display never took the second', async () => {
    const { session, display, me } = await start()
    await session.cast(FILM)
    const first = display.opened
    display.shows('playing', first, me)
    display.answers['session.open'] = async () => { throw new ContrailError('timeout') }
    expect(await reasonOf(session.cast(FILM))).toBe('timeout')
    expect(session.mine?.sid).toBe(first)
  })

  it('takes a file away that has nothing left to come from', async () => {
    const { session, display } = await start()
    await session.castFile(file)
    const first = display.opened
    display.answers['session.open'] = async () => { throw new ContrailError('timeout') }
    await reasonOf(session.cast(FILM))
    expect([session.mine, display.heard.at(-1)]).toEqual([null, { type: 'session.close', body: { sid: first, reason: 'done' } }])
  })
})

describe('how a cast ends when nobody has said so', () => {
  const cast = async () => {
    const all = await start()
    await all.session.cast(FILM)
    all.display.shows('playing', all.display.opened, all.me)
    return all
  }

  it('was replaced from another tab of this browser', async () => {
    const { display, ends, me } = await cast()
    display.shows('playing', 'another', me)
    expect(ends).toEqual([{ mode: 'url', reason: 'replaced' }])
  })

  it('was replaced by somebody else', async () => {
    const { display, ends } = await cast()
    display.shows('playing', 'another', { id: 'sam', name: 'Sam' })
    expect(ends).toEqual([{ mode: 'url', reason: 'replaced', by: 'Sam' }])
  })

  it('was over', async () => {
    const { display, ends } = await cast()
    display.shows('idle')
    expect(ends).toEqual([{ mode: 'url', reason: 'ended' }])
  })
})
