import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Caster, type Scene, type View } from '../src/button/caster.ts'
import { ContrailError, type FailureReason } from '../src/error.ts'
import { MockContrail, NUMBER, scenario, SCENARIOS, type Scenario } from '../src/mock.ts'

const FILM = { url: 'https://example.org/film.mp4', title: 'Film' }

function start(name: string | Scenario) {
  const client = new MockContrail(typeof name === 'string' ? scenario(name) : name)
  const own = { sid: null as string | null }
  const media = vi.fn(() => FILM)
  const caster = new Caster(() => client, media, own)
  const scenes: Scene[] = []
  caster.on('view', ({ scene }) => scenes.at(-1) !== scene && scenes.push(scene))
  const heard: string[] = []
  for (const event of ['cast', 'end', 'failure'] as const) caster.on(event, () => heard.push(event))
  return { client, own, media, caster, scenes, heard, view: (): View => caster.view, home: () => client.devices[0]! }
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('from a code to a film on the display', () => {
  it('asks for a yes on the display, and is a remote control after it', async () => {
    const { caster, scenes, heard, media, own, view } = start('first')
    void caster.type('K74M9X')
    expect(view().checking).toBe(true)
    await pass(2000)
    expect(view().scene).toBe('approve')
    expect(media, 'a player on the page goes on until the display takes over').not.toHaveBeenCalled()
    await pass(8000)
    expect(scenes).toEqual(['pick', 'connecting', 'approve', 'connecting', 'remote'])
    expect(view().status).toMatchObject({ state: 'playing', media: { title: 'Film' } })
    expect([heard, own.sid]).toEqual([['cast'], caster.session?.mine?.sid])

    caster.pause()
    await pass(500)
    expect(view().status?.state).toBe('paused')
    caster.stop()
    await pass(500)
    expect([view().scene, view().note, heard, own.sid]).toEqual(['pick', null, ['cast', 'end'], null])
  })

  it('takes the number that the display shows, and says when it is another', async () => {
    const { caster, view, heard } = start('number')
    void caster.type('K74M9X')
    await pass(2000)
    expect(view().scene).toBe('number')
    void caster.answer('12')
    await pass(500)
    expect([view().scene, view().numberWrong, heard]).toEqual(['number', true, ['failure']])
    void caster.answer(NUMBER)
    await pass(3000)
    expect(view().scene).toBe('remote')
  })

  it('tries a wrong code once, and stays with the box for it', async () => {
    const { caster, client, view, heard } = start('first')
    const tried = vi.spyOn(client, 'pairCode')
    void caster.type('K74M9Q')
    void caster.type('K74M9Q')
    await pass(2000)
    expect(tried).toHaveBeenCalledOnce()
    expect(heard).toEqual(['failure'])
    expect([view().scene, view().codeError?.reason, view().checking]).toEqual(['pick', 'bad_code', false])
    void caster.type('K74M9X')
    expect(view().codeError).toBeNull()
  })

  it('is not in the way of a display that knows this browser', async () => {
    const { caster, scenes, home } = start('known')
    void caster.pick(home())
    await pass(3000)
    expect(scenes).toEqual(['connecting', 'remote'])
  })

  it('says that the display was switched off, and does not go on as if it were coming back', async () => {
    const { caster, view, heard } = start('off')
    void caster.type('K74M9X')
    await pass(9000)
    expect([view().scene, view().error?.reason, heard, caster.session]).toEqual(['trouble', 'switched_off', ['cast', 'failure'], null])
  })

  it('takes a question back', async () => {
    const { caster, view } = start('first')
    void caster.type('K74M9X')
    await pass(2000)
    const session = caster.session!
    const ended = vi.spyOn(session, 'end')
    caster.cancel()
    expect(ended).toHaveBeenCalledOnce()
    await pass(10_000)
    expect([view().scene, caster.session]).toEqual(['pick', null])
  })
})

describe('someone else is showing something', () => {
  it('is asked about, and replaced only after a yes', async () => {
    const { caster, view, home } = start('busy')
    void caster.pick(home())
    await pass(2000)
    expect(view()).toMatchObject({ scene: 'replace', replace: { owner: 'Sam' } })
    void caster.takeOver()
    await pass(3000)
    expect([view().scene, view().status?.session?.owner.name]).toEqual(['remote', 'Chrome on Mac'])
  })

  it('keeps it when the person leaves it on', async () => {
    const { caster, view, home, client } = start('busy')
    void caster.pick(home())
    await pass(2000)
    caster.cancel()
    expect(view().scene).toBe('pick')
    const session = await Promise.all([client.connect(home()), pass(2000)]).then(([session]) => session)
    expect(session.status?.session?.owner.name).toBe('Sam')
  })
})

describe('after a page was loaded again', () => {
  it('finds its film where it is, and does not start it over', async () => {
    const { caster, own, client, heard, home, view } = start('playing')
    own.sid = 'already-on-1'
    const connect = client.connect.bind(client)
    vi.spyOn(client, 'connect').mockImplementation(async (...given) => Object.assign(await connect(...given), { mine: { sid: 'already-on-1', mode: 'url', held: false } }))
    void caster.pick(home())
    await pass(3000)
    expect([view().scene, view().status?.media?.title, heard]).toEqual(['remote', 'Big Buck Bunny', []])
  })
})

describe('the end of a cast', () => {
  const cases: [string, string | null][] = [
    ['replaced', 'Sam is showing something on Kitchen TV now.'],
    ['stopped', 'Someone else stopped it.'],
    ['receiver', 'Someone stopped it on Kitchen TV.'],
    ['unchanged', 'Kitchen TV stopped it after an hour without a change.'],
  ]
  it.each(cases)('says what happened: %s', async (name, note) => {
    const { caster, heard, view } = start(name)
    void caster.type('K74M9X')
    await pass(12_000)
    expect([view().scene, view().note, heard]).toEqual(['pick', note, ['cast', 'end']])
    expect(caster.session).toBeNull()
  })
})

describe('failures', () => {
  // Those of a link, of a screen and of a file cannot happen here.
  const reasons: FailureReason[] = ['offline', 'timeout', 'out_of_date', 'forgotten', 'crowded', 'unexpected', 'declined', 'no_answer', 'not_allowed', 'too_many_numbers', 'code_replaced', 'not_supported', 'load_failed', 'format', 'protected', 'visit_over', 'switched_off']
  it.each(reasons)('end in words, and not in silence: %s', async reason => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { caster, heard, view } = start(reason)
    void caster.type('K74M9X')
    await pass(3000)
    if (view().scene === 'number') void caster.answer('12')
    await pass(20_000)
    expect([view().scene, view().error?.reason]).toEqual(['trouble', reason])
    expect(heard.at(-1)).toBe('failure')
    expect(caster.session).toBeNull()
    quiet.mockRestore()
  })

  it('are tried again on a display that knows this browser, and otherwise lead back to the code', async () => {
    const { caster, client, home, view } = start('known')
    const real = client.connect.bind(client)
    const connect = vi.spyOn(client, 'connect').mockRejectedValueOnce(new ContrailError('offline'))
    void caster.pick(home())
    await pass(1000)
    expect(view().error?.reason).toBe('offline')
    connect.mockImplementation(real)
    caster.retry()
    await pass(3000)
    expect(view().scene).toBe('remote')

    const other = start('declined')
    void other.caster.type('K74M9X')
    await pass(10_000)
    other.caster.retry()
    expect(other.view().scene).toBe('pick')
  })

  it.each(['page_broken', 'browser_too_old', 'no_connection'] as const)('of a code are told to the page as well: %s', async reason => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { caster, client, heard, view } = start('first')
    vi.spyOn(client, 'pairCode').mockRejectedValue(new ContrailError(reason))
    void caster.type('K74M9X')
    await pass(100)
    expect([view().scene, view().codeError?.reason, heard, said.mock.calls.length]).toEqual(['pick', reason, ['failure'], reason === 'page_broken' ? 1 : 0])
    said.mockRestore()
  })

  it('come before the choice of a display when there is nothing to send', () => {
    const caster = new Caster(() => new MockContrail(SCENARIOS['known']), () => { throw new ContrailError('protected') })
    caster.check()
    expect([caster.view.scene, caster.view.error?.reason]).toEqual(['trouble', 'protected'])
  })
})

describe('the make-believe display', () => {
  it('takes its code as the display shows it, with the gap or a hyphen, in either case', async () => {
    const tried = async (typed: string) => {
      const answer = new MockContrail(SCENARIOS['empty']).pairCode(typed).then(device => device.id, (error: ContrailError) => error.reason)
      await pass(1000)
      return answer
    }
    for (const typed of ['K74M9X', 'K7 4M9X', 'k7-4m9x', '\uff2b\uff17\u30004M9X']) expect(await tried(typed)).toBe('mfrggzdfmztwq2lknnwg')
    expect(await tried('K7 4M9Q')).toBe('bad_code')
  })
})
