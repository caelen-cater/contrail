import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { around, Port, storage, type Around } from './browser.ts'
import { MockContrail, scenario, type Scenario } from '@contrail/sdk/src/mock.ts'
import { serve } from '../src/line.ts'
import type { Order, Scene, What } from '../src/shown.ts'
import { Stage } from '../src/stage.ts'

const TAB: What = { kind: 'tab', tabId: 7, title: 'Spring programme', moves: false }
const FILM: What = { kind: 'media', from: 'page', url: 'https://example.org/film.mp4', title: 'Film', player: { tabId: 7, frameId: 0 } }

async function start(name: string | Scenario, { host, ...rest }: Around = around()) {
  const client = new MockContrail(typeof name === 'string' ? scenario(name) : name)
  const stage = await Stage.with(host, client)
  const scenes: Scene[] = []
  stage.on('news', news => 'shown' in news && scenes.at(-1) !== news.shown.scene && scenes.push(news.shown.scene))
  const pick = (what: What): Order => ({ do: 'pick', id: client.devices[0]!.id, what })
  return { client, stage, scenes, pick, ...rest }
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('a tab', () => {
  it('is only looked at once the display has said yes', async () => {
    const { stage, scenes, streams, marks } = await start('first')
    stage.obey({ do: 'type', code: 'K74M9X', what: TAB })
    await pass(2000)
    expect([stage.shown.scene, streams.length]).toEqual(['approve', 0])
    await pass(6000)
    expect(streams).toHaveLength(1)
    expect(stage.shown).toMatchObject({ scene: 'remote', live: { surface: 'tab', held: false, sound: false } })
    expect(scenes).toEqual(['pick', 'connecting', 'approve', 'connecting', 'remote'])
    expect(marks.at(-1)).toBe('Kitchen TV')
  })

  it('is let go of when it is stopped, and the icon says so', async () => {
    const { stage, streams, marks, pick } = await start('known')
    stage.obey(pick(TAB))
    await pass(3000)
    expect(stage.isBusy).toBe(true)
    stage.obey({ do: 'stop' })
    await pass(500)
    expect([streams[0]!.isOver, stage.shown.scene, stage.shown.live, marks.at(-1), stage.isBusy]).toEqual([true, 'pick', null, null, false])
  })

  it('can be paused, which no display tells of', async () => {
    const { stage, pick } = await start('known')
    stage.obey(pick(TAB))
    await pass(3000)
    let held: boolean | undefined
    stage.on('news', news => 'shown' in news && (held = news.shown.live?.held))
    stage.obey({ do: 'pause' })
    await pass(200)
    expect(held).toBe(true)
  })

  it('waits for an answer when somebody else is showing something, before anything is captured', async () => {
    const { stage, streams, pick } = await start('busy')
    stage.obey(pick(TAB))
    await pass(3000)
    expect([stage.shown.scene, stage.shown.replace?.owner, streams.length]).toEqual(['replace', 'Sam', 0])
    stage.obey({ do: 'take over' })
    await pass(3000)
    expect([stage.shown.scene, streams.length]).toEqual(['remote', 1])
  })

  it('makes room for another one', async () => {
    const { stage, streams, pick } = await start('known')
    stage.obey(pick(TAB))
    await pass(3000)
    stage.obey({ do: 'change', what: { ...TAB, tabId: 8, title: 'Other' } })
    await pass(3000)
    expect([stage.shown.scene, streams.map(({ isOver }) => isOver)]).toEqual(['remote', [true, false]])
  })

  it('says why when the browser does not hand it over', async () => {
    const { stage, pick } = await start('known', around(undefined, { tab: async () => { throw new Error('Extension has not been invoked for the current page') } }))
    stage.obey(pick(TAB))
    await pass(3000)
    expect([stage.shown.scene, stage.shown.error?.reason, stage.isBusy]).toEqual(['trouble', 'unexpected', false])
  })
})

describe('a film', () => {
  it('starts where the page was, and gives its place back', async () => {
    const { stage, players, pick } = await start('known')
    stage.obey(pick(FILM))
    await pass(3000)
    expect(stage.shown).toMatchObject({ scene: 'remote', live: null, status: { state: 'playing', media: { title: 'Film' } } })
    expect(players).toEqual([null])
    await pass(10_000)
    stage.obey({ do: 'stop' })
    await pass(500)
    expect(players).toHaveLength(2)
    expect(players[1]! / 1000).toBeCloseTo(94, -1)
  })

  it('is found again by a browser that was closed, and forgotten once it is over', async () => {
    const kept = storage()
    const first = await start('known', around(kept))
    first.stage.obey(first.pick(FILM))
    await pass(3000)
    const [sid] = JSON.parse(kept.kept['contrail.cast']!) as string[]
    expect(sid).toBe(first.stage.shown.status?.session?.sid)

    // What the same display says to the browser that comes back: it is still on.
    kept.kept['contrail.cast'] = JSON.stringify(['already-on-1', first.client.devices[0]!.id])
    const back = await start('playing', around(kept))
    expect(back.stage.shown.scene).toBe('connecting')
    await pass(2000)
    expect(back.stage.shown).toMatchObject({ scene: 'remote', status: { media: { title: 'Big Buck Bunny' } } })

    kept.kept['contrail.cast'] = JSON.stringify(['long-over', first.client.devices[0]!.id])
    const late = await start('known', around(kept))
    await pass(2000)
    expect([late.stage.shown.scene, late.stage.shown.error, kept.kept['contrail.cast'], late.stage.isBusy]).toEqual(['pick', null, '[]', false])
  })

  it('gives its place back to the page after this document has come back', async () => {
    const [kept, visits] = [storage(), storage()]
    const first = await start('known', around(kept, { visits }))
    first.stage.obey(first.pick(FILM))
    await pass(3000)
    expect(JSON.parse(visits.kept['contrail.lent']!)).toEqual([first.stage.shown.status?.session?.sid, FILM])

    // The same display says to whoever comes back that this is still on.
    const { id } = first.client.devices[0]!
    kept.kept['contrail.cast'] = JSON.stringify(['already-on-1', id])
    visits.kept['contrail.lent'] = JSON.stringify(['already-on-1', FILM])
    const back = await start('playing', around(kept, { visits }))
    await pass(12_000)
    back.stage.obey({ do: 'stop' })
    await pass(500)
    expect(back.players).toHaveLength(1)
    expect(back.players[0]! / 1000).toBeCloseTo(95, -1)
    expect(visits.kept['contrail.lent']).toBe('[]')

    // Nobody knows the tabs from before the browser was closed.
    kept.kept['contrail.cast'] = JSON.stringify(['already-on-1', id])
    const late = await start('playing', around(kept))
    await pass(2000)
    late.stage.obey({ do: 'stop' })
    await pass(500)
    expect(late.players).toEqual([])
  })

  it('gives its place back when a tab takes over, and not when that ends', async () => {
    const { stage, players, pick } = await start('known')
    stage.obey(pick(FILM))
    await pass(8000)
    stage.obey({ do: 'change', what: TAB })
    await pass(3000)
    expect([stage.shown.scene, stage.shown.live?.surface, players.length]).toEqual(['remote', 'tab', 2])
    expect(players[1]! / 1000).toBeCloseTo(92, -1)
    await pass(60_000)
    stage.obey({ do: 'stop' })
    await pass(500)
    expect(players).toHaveLength(2)
  })

  it('takes the place of a tab, which is let go of', async () => {
    const { stage, streams, pick } = await start('known')
    stage.obey(pick(TAB))
    await pass(3000)
    stage.obey({ do: 'change', what: { kind: 'media', from: 'link', url: 'https://example.org/other.mp4', title: 'Other' } })
    await pass(3000)
    expect([stage.shown.scene, stage.shown.live, streams[0]!.isOver, stage.shown.status?.media?.title]).toEqual(['remote', null, true, 'Other'])
  })

  it('does not keep anybody waiting for a display that is off', async () => {
    const { client } = await start('known')
    const kept = storage({ 'contrail.cast': JSON.stringify(['x', client.devices[0]!.id]) })
    const slow = new MockContrail(scenario('known'), 100)
    const stage = await Stage.with(around(kept).host, slow)
    expect(stage.shown.scene).toBe('connecting')
    await pass(6100)
    expect(stage.shown.scene).toBe('pick')
  })
})

describe('a window or a screen', () => {
  it('waits for a click where the browser wants one, and Cancel is a way out', async () => {
    const { stage, pick } = await start('known', around(undefined, { needsClick: true }))
    stage.obey(pick({ kind: 'screen' }))
    await pass(3000)
    expect(stage.shown.scene).toBe('choose')
    stage.obey({ do: 'cancel' })
    await pass(100)
    expect([stage.shown.scene, stage.isBusy]).toEqual(['pick', false])
  })
})

it('gives a message up when nobody looks at it any more', async () => {
  const { stage } = await start('offline')
  const leave = stage.watch()
  stage.obey({ do: 'type', code: 'K74M9X', what: TAB })
  await pass(3000)
  expect(stage.shown.scene).toBe('trouble')
  leave()
  expect(stage.shown.scene).toBe('pick')
})

describe('a popup that is closed', () => {
  it.each([['offline', 'trouble'], ['load_failed', 'trouble'], ['receiver', 'pick']])('after %s leaves everything ready for the next one', async (name, scene) => {
    const { stage } = await start(name)
    const left = vi.fn()
    serve(() => stage, 'offscreen', left)
    const open = async () => {
      const popup = new Port('offscreen')
      await pass(0)
      popup.tell({ do: 'type', code: 'K74M9X', what: FILM })
      return popup
    }
    const popup = await open()
    await pass(8000)
    expect([stage.shown.scene, Boolean(stage.shown.error ?? stage.shown.note)]).toEqual([scene, true])
    popup.close()
    expect([left.mock.calls.length, stage.shown.scene, stage.shown.note]).toEqual([1, 'pick', null])

    const next = await open()
    await pass(8000)
    const scenes = next.heard.flatMap(news => 'shown' in news ? news.shown.scene : [])
    expect([scenes.includes('connecting') || scenes.includes('trouble'), scenes.at(-1)]).toEqual([true, scene])
  })
})
