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
  name = ''
  rename(name: string) { this.name = name }
  forget() {}
  close() { this.isClosed = true }

  say(event: 'hello' | 'approval' | 'caps' | 'status' | 'session-closed', body: Body): void {
    this.emit(event, { event, body } as never)
  }
  is(phase: 'reached' | 'reconnecting' | 'ready'): void {
    this.emit('phase', { event: 'phase', phase })
  }
  isOnline(online: boolean): void {
    this.emit('presence', { event: 'presence', online })
  }
  isSwitchedOff(): void {
    this.emit('switched-off', { event: 'switched-off' })
    this.is('reconnecting')
  }
  goes(why: string): void {
    this.emit('ended', { event: 'ended', reason: 'closed', why })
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

async function start(id = 'tv') {
  const kept = new Map([['contrail.displays', JSON.stringify([{ id, name: 'Kitchen TV', pairing: 'AAAA', usedAt: 1 }])]])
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

/** What the page listens for on its window. */
const window = new EventTarget()
beforeEach(() => {
  vi.stubGlobal('RTCPeerConnection', class {})
  vi.stubGlobal('addEventListener', window.addEventListener.bind(window))
})
afterEach(() => void vi.unstubAllGlobals())

describe('a display that has forgotten this browser', () => {
  const ID = 'mfrggzdfmztwq2lknnwg'
  const LINK = `https://contrail.sh/c/${ID}?r=contrail.sh#k=3q2-7wAAAAAAAAAAAAAAAA`

  it('is not asked by a look at what is on, and can be reached as a new one after it', async () => {
    const { contrail } = await start(ID)
    const asked = vi.spyOn(Display.prototype, 'proceed').mockImplementationOnce(function (this: Display) { this.goes('forgotten') })
    const [device] = contrail.devices
    // The link has just been scanned, so there is a way to ask.
    expect((await contrail.pair(LINK)).known).toBe(true)
    expect(await reasonOf(contrail.connect(device!, { ask: false }))).toBe('forgotten')
    expect([asked.mock.calls.length, contrail.devices]).toEqual([1, []])

    const pairing = contrail.pair(LINK)
    await Promise.resolve()
    Display.now.is('reached')
    const again = await pairing
    expect([again.known, asked.mock.calls.length]).toEqual([false, 1])
    expect((await contrail.connect(again)).device.name).toBe('Kitchen TV')
    expect(asked).toHaveBeenCalledTimes(2)
    asked.mockRestore()
  })
})

describe('a new name', () => {
  it('reaches the display that has not asked yet, and the one that is connected', async () => {
    const { contrail, display } = await start()
    const pairing = contrail.pair('https://contrail.sh/c/mfrggzdfmztwq2lknnwg?r=contrail.sh#k=3q2-7wAAAAAAAAAAAAAAAA')
    await Promise.resolve()
    const other = Display.now
    other.is('reached')
    await pairing
    contrail.name = 'Mia'
    expect([display.name, other.name]).toEqual(['Mia', 'Mia'])
  })
})

describe('a display that goes away', () => {
  it('says whether it was switched off or only cannot be reached', async () => {
    const { session, display } = await start()
    const seen: unknown[] = []
    session.on('connection', connection => seen.push([connection, session.off]))
    display.isSwitchedOff()
    display.is('ready')
    display.is('reconnecting')
    expect(seen).toEqual([['down', true], ['up', false], ['down', false]])
  })
})

describe('a display that asks and is gone', () => {
  it('is not there until the relay has it back', async () => {
    const asked = vi.spyOn(Display.prototype, 'proceed').mockImplementationOnce(function (this: Display) {
      this.say('hello', { name: 'Kitchen TV' })
      this.say('approval', { state: 'pending', method: 'number' })
    })
    const { session, display } = await start()
    display.isOnline(false)
    expect([session.connection, session.approval.state]).toEqual(['down', 'asking'])
    display.isOnline(true)
    expect(session.connection).toBe('up')
    display.say('approval', { state: 'accepted', remember: true })
    display.isOnline(false)
    // From here on the engine knows better: it may have another way there.
    expect(session.connection).toBe('up')
    asked.mockRestore()
  })
})

describe('a display with another name', () => {
  it('says so to whoever is connected, once', async () => {
    const { session, display } = await start()
    const names: (string | null)[] = []
    session.on('device', ({ name }) => names.push(name))
    display.say('hello', { name: 'Attic' })
    display.say('hello', { name: 'Attic', app: 'contrail/2' })
    expect([names, session.device.name]).toEqual([['Attic'], 'Attic'])
  })
})

describe('a cast that is stopped here', () => {
  it('is gone at once, whatever the display still says', async () => {
    const { session, display, mine, me } = await start()
    await session.castFile(file)
    const sid = display.opened
    display.shows('playing', sid, me, 'file')
    const seen: unknown[] = []
    session.on('status', ({ state, session }) => seen.push([state, session?.sid]))
    await session.stop()
    display.shows('playing', sid, me, 'file')
    expect(seen).toEqual([['idle', undefined], ['idle', undefined]])
    // An address could be taken for one that plays on from before.
    await session.cast(FILM)
    display.shows('playing', display.opened, me)
    await session.stop()
    display.shows('playing', display.opened, me)
    expect([session.status?.session, session.mine, mine.at(-1)]).toEqual([undefined, null, null])
  })

  it('is gone when it is given up while it loads, or before the display has agreed', async () => {
    const { session, display, me } = await start()
    display.answers['media.load'] = () => new Promise(() => {})
    const loading = reasonOf(session.cast(FILM))
    await Promise.resolve()
    await vi.waitFor(() => expect(display.heard.at(-1)?.type).toBe('media.load'))
    display.shows('loading', display.opened, me)
    session.cancel()
    expect(await loading).toBe('cancelled')
    expect(session.status?.state).toBe('idle')

    let agree = () => {}
    display.answers['session.open'] = () => new Promise<void>(resolve => (agree = resolve))
    const opening = reasonOf(session.cast(FILM))
    await vi.waitFor(() => expect(display.heard.at(-1)?.type).toBe('session.open'))
    session.cancel()
    display.shows('connecting', display.opened, me)
    expect(session.status?.state).toBe('idle')
    agree()
    expect(await opening).toBe('cancelled')
  })

  it('is there again when the display has not heard of it', async () => {
    const { session, display, me } = await start()
    await session.cast(FILM)
    display.shows('playing', display.opened, me)
    display.answers['session.close'] = async () => { throw new ContrailError('timeout') }
    await session.stop()
    await new Promise(resolve => setTimeout(resolve))
    display.shows('playing', display.opened, me)
    expect(session.status?.session?.sid).toBe(display.opened)
  })
})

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

describe('a page that goes away', () => {
  const pagehide = (persisted: boolean) => void window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted }))

  it.each([['castFile', 'file'], ['cast', 'url']] as const)('after %s', async (call, mode) => {
    const { session, display } = await start()
    await (call === 'cast' ? session.cast(FILM) : session.castFile(file))
    pagehide(false)
    const closes = display.heard.filter(({ type }) => type === 'session.close')
    expect([closes.length, display.isClosed]).toEqual([mode === 'url' ? 0 : 1, true])
  })

  it('and may come back ends its file and stays connected', async () => {
    const { session, display, ends } = await start()
    await session.castFile(file)
    pagehide(true)
    expect([display.heard.at(-1)?.type, display.isClosed, ends]).toEqual(['session.close', false, [{ mode: 'file', reason: 'done' }]])
  })
})

describe('what cannot be done', () => {
  /** As the engine answers what it cannot send. */
  const malformed = async () => { throw new Error('the field "number" is missing or malformed') }

  it('always has a reason', async () => {
    const { session, display } = await start()
    display.answers['pair.answer'] = malformed
    expect(await reasonOf(session.answer(47 as unknown as string))).toBe('unexpected')
    expect(await reasonOf(session.mirror({ getVideoTracks: () => [] } as unknown as MediaStream))).toBe('unexpected')
    for (const [url, why] of [[undefined, /undefined/], ['film.mp4', /"film\.mp4"/], ['ftp://example.org/film.mp4', /ftp:/], [`https://example.org/${'x'.repeat(9000)}`, /9020 characters/]] as const) {
      await expect(session.cast({ url } as { url: string })).rejects.toMatchObject({ reason: 'bad_address', message: expect.stringMatching(why) })
    }
  })

  it('has the reason why the session is over once it is', async () => {
    const left = await start()
    left.display.answers['pause'] = malformed
    left.session.end()
    expect(await Promise.all([left.session.pause(), left.session.cast(FILM), left.session.castFile(file)].map(reasonOf))).toEqual(['cancelled', 'cancelled', 'cancelled'])

    const off = await start()
    off.display.answers['pause'] = malformed
    off.display.goes('shutdown')
    expect(await Promise.all([off.session.pause(), off.session.cast(FILM)].map(reasonOf))).toEqual(['switched_off', 'switched_off'])
  })

  it('takes a time as players give it, and a file without a name', async () => {
    const { session, display } = await start()
    const loaded = () => display.heard.findLast(({ type }) => type === 'media.load')!.body
    await session.cast({ ...FILM, startAt: 1.5004 * 1000 })
    expect(loaded()['startAt']).toBe(1500)
    await session.castFile(new Blob(['x'], { type: 'video/mp4' }))
    expect(loaded()).toMatchObject({ title: 'file', mime: 'video/mp4' })
  })
})
