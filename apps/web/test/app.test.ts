import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App, type Tools } from '../src/app.ts'
import { ContrailError, type FailureReason } from '../src/contrail/api.ts'
import { cameraFailure, captureSupport, screenFailure, surfaceOf, type Capture } from '../src/contrail/capture.ts'
import { MockContrail, NUMBER, scenario, type Scenario } from '../src/contrail/mock.ts'
import { positionAt } from '../src/contrail/position.ts'
import { holdsThePicture, sceneOf, sourcesOf, troubleOf } from '../src/state.ts'
import { Store } from '../src/store.ts'
import { heading } from '../src/words.ts'

const LINK = 'https://contrail.sh/c/mfrggzdfmztwq2lknnwg?r=contrail.sh#k=3q2-7wAAAAAAAAAAAAAAAA'
const SECONDS = 1000

/** A stream that can only be stopped, which is all that the app does with one. */
class FakeTrack extends EventTarget {
  kind = 'video'
  stopped = false
  readyState = 'live'
  stop() { this.stopped = true }
  /** What the browser does when its own stop button is pressed. */
  end() {
    this.readyState = 'ended'
    this.dispatchEvent(new Event('ended'))
  }
}
class FakeStream {
  readonly track = new FakeTrack()
  getTracks() { return [this.track] }
  getVideoTracks() { return [this.track] }
  getAudioTracks() { return [] }
}

function start(name: string | Scenario, { picks = () => Promise.resolve() as Promise<void>, address = LINK, kept = new Map<string, string | null>() } = {}) {
  const client = new MockContrail(typeof name === 'string' ? scenario(name) : name)
  const streams: FakeStream[] = []
  const visits: string[] = []
  const capture = async (surface: Capture['surface']): Promise<Capture> => {
    await picks()
    const stream = new FakeStream()
    streams.push(stream)
    return { stream: stream as unknown as MediaStream, surface }
  }
  const tools: Tools = {
    can: { secure: true, screen: true, tab: true, camera: true },
    captureScreen: () => capture('window'),
    captureCamera: () => capture('camera'),
    visit: path => visits.push(path),
    ways: { get: id => kept.get(id), set: (id, way) => void (way === undefined ? kept.delete(id) : kept.set(id, way)) },
  }
  const app = new App(() => Promise.resolve(client), tools, 'contrail.sh')
  app.open(new URL(address))
  /** Every scene there was, each once in a row. */
  const scenes: string[] = []
  app.store.watch(state => scenes.at(-1) !== sceneOf(state) && scenes.push(sceneOf(state)))
  return { app, client, streams, visits, kept, scenes, scene: () => sceneOf(app.store.value), state: () => app.store.value }
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('from a scanned link to a shared screen', () => {
  it('connects in the background, and asks the display nothing before the tap', async () => {
    const { client, scene, state } = start('first')
    const connect = vi.spyOn(client, 'connect')
    await pass(30 * SECONDS)
    expect(scene()).toBe('ready')
    expect(state().found).toBe(true)
    expect(connect).not.toHaveBeenCalled()
  })

  it('needs one tap: the approval and the picture follow by themselves', async () => {
    const { app, scene, state, streams, visits } = start('first')
    void app.shareScreen()
    await pass(0)
    expect(scene()).toBe('sending')
    await pass(2 * SECONDS)
    expect(scene()).toBe('approve')
    expect(state().device?.name).toBe('Kitchen TV')
    expect(streams[0]!.track.stopped).toBe(false)
    await pass(10 * SECONDS)
    expect(scene()).toBe('mirror')
    expect(state().approval).toEqual({ state: 'accepted', remembered: true })
    // The secret in the link is gone from the address bar.
    expect(visits.at(-1)).toBe('/c/mfrggzdfmztwq2lknnwg')
  })

  it('takes the link out of the address before anything else, and keeps it with the tab until the display knows the browser', async () => {
    const { app, kept, visits, state } = start('first')
    expect(visits).toEqual(['/c/mfrggzdfmztwq2lknnwg'])
    expect(kept.get('mfrggzdfmztwq2lknnwg')).toBe(LINK)
    expect(state().link).toBe(LINK)
    void app.shareScreen()
    await pass(12 * SECONDS)
    expect(state().approval).toEqual({ state: 'accepted', remembered: true })
    expect(kept.size).toBe(0)
  })

  it('finds the display again after a reload, though the address has no link any more', async () => {
    const { kept } = start('open')
    const again = start('open', { address: 'https://contrail.sh/c/mfrggzdfmztwq2lknnwg', kept })
    await pass(30 * SECONDS)
    expect([again.scene(), again.state().found, again.state().link]).toEqual(['ready', true, LINK])
    expect(again.visits).toEqual([])
  })

  it('goes back to the box for codes when a typed one is reloaded before the display said yes', async () => {
    const first = start('first', { address: 'https://contrail.sh/' })
    await pass(1 * SECONDS)
    void first.app.submitCode('K74M9X')
    await pass(2 * SECONDS)
    expect(first.scene()).toBe('ready')
    const again = start('first', { address: `https://contrail.sh${first.visits.at(-1)}`, kept: first.kept })
    await pass(5 * SECONDS)
    expect([again.scene(), again.state().trouble, again.visits]).toEqual(['code', null, ['/']])
    expect(first.kept.size).toBe(0)
  })

  it('takes the number, after a wrong one too', async () => {
    const { app, scene, state } = start('number')
    void app.shareScreen()
    await pass(2 * SECONDS)
    expect(scene()).toBe('number')
    void app.answer('12')
    await pass(1 * SECONDS)
    expect([scene(), state().numberWrong]).toEqual(['number', true])
    void app.answer(NUMBER)
    await pass(3 * SECONDS)
    expect(scene()).toBe('mirror')
  })

  it('waits for its turn when the display asks about someone else', async () => {
    const { app, scene } = start('queue')
    void app.shareScreen()
    await pass(2 * SECONDS)
    expect(scene()).toBe('queue')
    await pass(3 * SECONDS)
    expect(scene()).toBe('approve')
  })

  it('is not a failure when the picker is closed', async () => {
    const { app, scene, state } = start('open', { picks: () => Promise.reject(new ContrailError('cancelled')) })
    void app.shareScreen()
    await pass(5 * SECONDS)
    expect([scene(), state().trouble]).toEqual(['ready', null])
  })

  it('asks the display only once something has been chosen, and not at all when nothing is', async () => {
    let choose = (_: 'something' | 'nothing') => {}
    const { app, client, scene, state } = start('first', {
      picks: () => new Promise((resolve, reject) => (choose = what => what === 'something' ? resolve() : reject(new ContrailError('cancelled')))),
    })
    const connect = vi.spyOn(client, 'connect')
    await pass(1 * SECONDS)
    void app.shareScreen()
    await pass(20 * SECONDS)
    expect([scene(), connect.mock.calls.length]).toEqual(['choosing', 0])
    choose('nothing')
    await pass(20 * SECONDS)
    expect([scene(), state().approval, connect.mock.calls.length]).toEqual(['ready', null, 0])
    void app.shareScreen()
    await pass(1 * SECONDS)
    choose('something')
    await pass(1 * SECONDS)
    expect([scene(), connect.mock.calls.length]).toEqual(['approve', 1])
  })

  it('keeps a typed code good while nothing has been chosen', async () => {
    let close = () => {}
    const { app, scene, state } = start('first', { address: 'https://contrail.sh/', picks: () => new Promise((_, reject) => (close = () => reject(new ContrailError('cancelled')))) })
    void app.submitCode('K74M9X')
    await pass(2 * SECONDS)
    void app.shareScreen()
    await pass(1 * SECONDS)
    app.cancel()
    await pass(1 * SECONDS)
    expect([scene(), state().code]).toEqual(['ready', 'K74M9X'])
    void app.shareScreen()
    await pass(1 * SECONDS)
    close()
    await pass(1 * SECONDS)
    expect([scene(), state().code]).toEqual(['ready', 'K74M9X'])
  })

  it('takes a question back that was on the display before the picker was closed', async () => {
    let close = () => {}
    const { app, client, scene } = start({ known: true }, { picks: () => new Promise((_, reject) => (close = () => reject(new ContrailError('cancelled')))) })
    await pass(2 * SECONDS)
    // As when the display has forgotten this browser meanwhile, and asks about it like about anybody else.
    const session = app.session!
    const end = vi.spyOn(session, 'end')
    void app.shareScreen()
    ;(session as unknown as { emit(event: 'approval', value: object): void }).emit('approval', { state: 'asking', method: 'screen', until: 60_000 })
    await pass(100)
    expect(scene()).toBe('approve')
    close()
    await pass(100)
    expect(end).toHaveBeenCalled()
    expect(scene()).toBe('ready')
    expect(client.devices).toHaveLength(1)
  })

  it('speaks of choosing only while the browser asks, and of a queue only when there is one', async () => {
    const link = start('first')
    await pass(1 * SECONDS)
    void link.app.playAddress('https://example.org/two.mp4')
    await pass(2 * SECONDS)
    expect(link.scenes).toEqual(['ready', 'sending', 'approve'])

    const file = start('number')
    await pass(1 * SECONDS)
    void file.app.shareFile(new File(['x'], 'Harbour.mp4', { type: 'video/mp4' }))
    await pass(2 * SECONDS)
    expect(file.scenes).toEqual(['ready', 'sending', 'number'])
  })

  it('lets go of the screen when the display says no', async () => {
    const { app, scene, state, streams } = start('declined')
    void app.shareScreen()
    await pass(10 * SECONDS)
    expect([scene(), state().trouble?.reason]).toEqual(['trouble', 'declined'])
    expect(streams[0]!.track.stopped).toBe(true)
  })

  it('withdraws the question and lets go of the screen on cancel', async () => {
    const { app, scene, streams } = start('first')
    void app.shareScreen()
    await pass(2 * SECONDS)
    app.cancel()
    await pass(10 * SECONDS)
    expect(scene()).toBe('ready')
    expect(streams[0]!.track.stopped).toBe(true)
  })

  it('cancels before the display has answered at all', async () => {
    const { app, client, scene } = start('first')
    const connect = vi.spyOn(client, 'connect')
    await pass(1 * SECONDS)
    void app.shareScreen()
    await pass(50)
    app.cancel()
    await pass(10 * SECONDS)
    expect(scene()).toBe('ready')
    expect(connect.mock.calls[0]![1]!.signal!.aborted).toBe(true)
    // And the link is still good for another try.
    void app.shareScreen()
    await pass(2 * SECONDS)
    expect(scene()).toBe('approve')
  })

  it('cancels while the picture is on its way', async () => {
    const { app, scene, state, streams } = start({ ask: 'nobody' })
    void app.shareScreen()
    await pass(1400)
    expect(scene()).toBe('sending')
    app.cancel()
    await pass(10 * SECONDS)
    expect(scene()).toBe('ready')
    expect(state().mine).toBe(null)
    expect(state().status?.state).toBe('idle')
    expect(streams[0]!.track.stopped).toBe(true)
  })

  it('takes the browser’s own stop button for a cancel while the display is asking', async () => {
    const { app, scene, streams } = start('first')
    void app.shareScreen()
    await pass(2 * SECONDS)
    expect(scene()).toBe('approve')
    streams[0]!.track.end()
    await pass(10 * SECONDS)
    expect(scene()).toBe('ready')
  })

  it('stops a capture that arrives after the person went elsewhere', async () => {
    const { app, scene, streams } = start('open', { picks: () => new Promise(resolve => setTimeout(resolve, 5000)) })
    void app.shareScreen()
    await pass(1 * SECONDS)
    app.goHome()
    await pass(10 * SECONDS)
    expect(scene()).toBe('code')
    expect(streams[0]!.track.stopped).toBe(true)
  })
})

describe('someone else is showing something', () => {
  it('asks once it turns out, and keeps the screen ready meanwhile', async () => {
    const { app, scene, state, streams } = start('busy-late')
    void app.shareScreen()
    await pass(3 * SECONDS)
    expect(scene()).toBe('replace')
    expect(state().replace?.owner).toBe('Sam')
    expect(streams[0]!.track.stopped).toBe(false)
    void app.takeOver()
    await pass(3 * SECONDS)
    expect(scene()).toBe('mirror')
  })

  it('leaves it on when the person says so', async () => {
    const { app, scene, state, streams } = start('busy-late')
    void app.shareScreen()
    await pass(3 * SECONDS)
    app.cancel()
    await pass(1 * SECONDS)
    expect(scene()).toBe('remote')
    expect(state().status?.session?.owner.name).toBe('Sam')
    expect(streams[0]!.track.stopped).toBe(true)
  })

  it('does not ask again when the page already said whose it is', async () => {
    const { app, scene } = start('busy')
    await pass(3 * SECONDS)
    expect(scene()).toBe('remote')
    void app.shareScreen()
    await pass(3 * SECONDS)
    expect(scene()).toBe('mirror')
  })

  it('asks when the cast began after the person had last looked', async () => {
    const { app, client, scene, state } = start({ known: true })
    await pass(3 * SECONDS)
    app.openAddressForm()
    client.sam('screen')
    await pass(1 * SECONDS)
    expect(scene()).toBe('address')
    void app.playAddress('https://example.org/two.mp4')
    await pass(1 * SECONDS)
    expect(scene()).toBe('replace')
    expect(state().replace?.owner).toBe('Sam')
  })

  it('is a remote control for both, and follows what the other one does', async () => {
    const { app, state } = start('busy')
    await pass(2 * SECONDS)
    expect(state().status?.state).toBe('playing')
    await pass(8 * SECONDS)
    expect(state().status?.state).toBe('paused')
    app.play()
    app.seek(300_000)
    app.volume({ level: 70 })
    await pass(1 * SECONDS)
    expect(state().status).toMatchObject({ state: 'playing', volume: { level: 70 } })
    expect(app.session!.position).toBeGreaterThanOrEqual(300_000)
  })
})

describe('a line about what is on', () => {
  it('goes when something else is on, or nothing any more', async () => {
    const { app, client, state } = start('busy-screen')
    await pass(2 * SECONDS)
    app.pause()
    await pass(1 * SECONDS)
    expect(state().note).toBe('Kitchen TV cannot do that with what is on now.')
    app.stop()
    await pass(1 * SECONDS)
    expect(state().note).toBe(null)

    client.sam('screen')
    await pass(1 * SECONDS)
    app.pause()
    await pass(1 * SECONDS)
    client.sam('film')
    await pass(1 * SECONDS)
    expect(state().note).toBe(null)
  })

  it('goes when the next thing that was asked for has worked', async () => {
    const { app, state } = start('busy')
    await pass(2 * SECONDS)
    vi.spyOn(app.session!, 'pause').mockRejectedValueOnce(new ContrailError('timeout'))
    app.pause()
    await pass(1 * SECONDS)
    expect(state().note).toBe('Kitchen TV did not react. Try again.')
    app.pause()
    await pass(1 * SECONDS)
    expect(state().note).toBe(null)
  })

  it('does not outlive what it is about when somebody else goes on', async () => {
    const { app, client, scene, state } = start('stopped')
    void app.shareScreen()
    await pass(10 * SECONDS)
    expect([scene(), state().note]).toEqual(['ready', 'Someone else stopped it.'])
    client.sam('film')
    await pass(1 * SECONDS)
    expect([scene(), state().note]).toEqual(['remote', null])
  })
})

describe('when the connection to the display drops', () => {
  const said = (state: ReturnType<typeof start>['state']) => Object.values(heading(sceneOf(state()), state())).join('. ')

  it('claims nothing any more, and picks up where it was', async () => {
    const { app, scene, state } = start('drop')
    void app.playAddress('https://example.org/two.mp4')
    await pass(4 * SECONDS)
    expect(said(state)).toBe('Playing on Kitchen TV. You can close this page. It goes on without it.')
    await pass(3 * SECONDS)
    expect(scene()).toBe('away')
    expect(said(state)).toBe('The connection to Kitchen TV dropped. Getting it back. This takes a moment.')
    await pass(4 * SECONDS)
    expect([scene(), said(state)]).toEqual(['remote', 'Playing on Kitchen TV. You can close this page. It goes on without it.'])
  })

  it('keeps the button that stops sharing', async () => {
    const { app, scene, state, streams } = start('drop')
    void app.shareScreen()
    await pass(7 * SECONDS)
    expect([scene(), said(state)]).toEqual(['mirror', 'The connection to Kitchen TV dropped. Getting it back. This takes a moment.'])
    app.stop()
    expect(streams[0]!.track.stopped).toBe(true)
  })

  it('says nothing about a break that is over in a moment', async () => {
    const { app, scenes } = start('known')
    await pass(2 * SECONDS)
    const session = app.session as unknown as { emit(event: 'connection', value: 'up' | 'down'): void }
    session.emit('connection', 'down')
    await pass(600)
    session.emit('connection', 'up')
    await pass(90 * SECONDS)
    expect(scenes).toEqual(['ready'])
  })

  it('gives up after a minute, offers another try, and still takes the display when it comes back', async () => {
    const { app, scene, state } = start({ known: true, then: 'gone' })
    void app.playAddress('https://example.org/two.mp4')
    await pass(60 * SECONDS)
    expect(scene()).toBe('away')
    await pass(10 * SECONDS)
    expect([scene(), troubleOf(state())?.reason]).toEqual(['trouble', 'offline'])
    ;(app.session as unknown as { emit(event: 'connection', value: 'up' | 'down'): void }).emit('connection', 'up')
    await pass(100)
    expect(scene()).toBe('remote')
    ;(app.session as unknown as { emit(event: 'connection', value: 'up' | 'down'): void }).emit('connection', 'down')
    await pass(70 * SECONDS)
    expect(scene()).toBe('trouble')
    const before = app.session
    app.retry()
    await pass(2 * SECONDS)
    expect(scene()).toBe('remote')
    expect(app.session).not.toBe(before)
  })
})

describe('when the display is gone while it asks', () => {
  type Heard = { emit(event: 'connection', value: 'up' | 'down'): void }

  it('says so, asks on when it is back, and ends the question with its time', async () => {
    const { app, scene, state, streams } = start('number')
    void app.shareScreen()
    await pass(2 * SECONDS)
    expect(scene()).toBe('number')
    const session = app.session as unknown as Heard
    session.emit('connection', 'down')
    await pass(2 * SECONDS)
    expect(heading(scene(), state()).title).toBe('The connection to Kitchen TV dropped')
    session.emit('connection', 'up')
    await pass(100)
    expect(scene()).toBe('number')
    session.emit('connection', 'down')
    await pass(57 * SECONDS)
    expect([scene(), state().trouble?.reason]).toEqual(['trouble', 'offline'])
    expect(streams[0]!.track.stopped).toBe(true)
  })

  it('leaves it to the display to say that the time is over while that is there', async () => {
    const { app, scene } = start('number')
    void app.shareScreen()
    await pass(70 * SECONDS)
    expect(scene()).toBe('number')
  })
})

describe('when the display is switched off', () => {
  it('says so at once, lets go of the screen, and is there again when the display is', async () => {
    const { app, scene, state, streams } = start('off')
    void app.shareScreen()
    await pass(8 * SECONDS)
    expect([scene(), troubleOf(state())?.reason]).toEqual(['trouble', 'switched_off'])
    expect(streams[0]!.track.stopped).toBe(true)
    expect(holdsThePicture(state())).toBe(false)
    const session = app.session as unknown as { off: boolean; emit(event: 'connection', value: 'up' | 'down'): void }
    session.off = false
    session.emit('connection', 'up')
    await pass(100)
    expect([scene(), state().note]).toEqual(['ready', null])
  })
})

describe('while something of ours is up', () => {
  it('stops the capture at once on stop', async () => {
    const { app, scene, streams } = start('open')
    void app.shareScreen()
    await pass(3 * SECONDS)
    app.stop()
    expect(streams[0]!.track.stopped).toBe(true)
    await pass(1 * SECONDS)
    expect(scene()).toBe('ready')
  })

  it('pauses a mirror here, without the display changing anything', async () => {
    const { app, state } = start('open')
    void app.shareScreen()
    await pass(3 * SECONDS)
    app.pause()
    expect(state().mine?.held).toBe(true)
    expect(state().status?.state).toBe('playing')
    app.play()
    expect(state().mine?.held).toBe(false)
  })

  it('goes back when the browser’s own stop button ends the capture', async () => {
    const { app, scene, streams } = start('open')
    void app.shareScreen()
    await pass(3 * SECONDS)
    streams[0]!.track.dispatchEvent(new Event('ended'))
    await pass(1 * SECONDS)
    expect(scene()).toBe('ready')
  })

  for (const [name, note] of [['stopped', /Someone else/], ['receiver', /on Kitchen TV/], ['unchanged', /hour/]] as const) {
    it(`says why it is gone: ${name}`, async () => {
      const { app, scene, state, streams } = start(name)
      void app.shareScreen()
      await pass(10 * SECONDS)
      expect(scene()).toBe('ready')
      expect(state().status?.session).toBeUndefined()
      expect(state().note).toMatch(note)
      expect(streams[0]!.track.stopped).toBe(true)
    })
  }

  it('is over when what should take its place is refused, and nothing is said to be loading', async () => {
    const { app, scene, scenes, state } = start('open')
    void app.shareFile(new File(['x'], 'Harbour.mp4', { type: 'video/mp4' }))
    await pass(4 * SECONDS)
    expect(scene()).toBe('remote')
    void app.shareFile(new File(['x'], 'notes.txt', { type: 'text/plain' }))
    await pass(4 * SECONDS)
    expect([scene(), state().trouble?.reason, state().mine, state().showing]).toEqual(['trouble', 'format', null, null])
    app.shareOther()
    await pass(1 * SECONDS)
    expect([scene(), state().note]).toEqual(['ready', null])
    expect(scenes).toEqual(['ready', 'sending', 'remote', 'sending', 'trouble', 'ready'])
  })

  it('says nothing about its end when this page puts something else in its place', async () => {
    const { app, scene, state, streams } = start('open')
    const notes: (string | null)[] = []
    app.store.watch(({ note }) => notes.push(note))
    void app.shareScreen()
    await pass(3 * SECONDS)
    void app.playAddress('https://example.org/two.mp4')
    await pass(3 * SECONDS)
    expect([scene(), state().showing?.source]).toEqual(['remote', 'link'])
    expect(streams[0]!.track.stopped).toBe(true)
    expect(notes.every(note => note === null)).toBe(true)
  })

  it('turns into a remote for whoever replaced it', async () => {
    const { app, scene, state } = start('replaced')
    void app.shareScreen()
    await pass(10 * SECONDS)
    expect(scene()).toBe('remote')
    expect(state().note).toMatch(/replaced/)
  })

  it('only holds on to the page for what cannot go on without it', async () => {
    const { app, state } = start('open')
    void app.shareScreen()
    await pass(3 * SECONDS)
    expect(holdsThePicture(state())).toBe(true)
    void app.playAddress('example.org/film.mp4')
    await pass(3 * SECONDS)
    expect(state().showing?.source).toBe('link')
    expect(holdsThePicture(state())).toBe(false)
  })
})

describe('typed codes', () => {
  const home = { address: 'https://contrail.sh/' }

  it('lead to the display', async () => {
    const { app, scene, state, visits } = start('first', home)
    await pass(1 * SECONDS)
    expect(state().codeLength).toBe(6)
    void app.submitCode('K74M9X')
    await pass(2 * SECONDS)
    expect([scene(), state().code]).toEqual(['ready', 'K74M9X'])
    expect(visits.at(-1)).toMatch(/^\/c\/[a-z2-7]{20}$/)
  })

  it('come out of the address at once, and to the box for codes once', async () => {
    const { app, scene, state, visits } = start('first', { address: 'https://contrail.sh/send#code=k7%204m9x' })
    expect(visits).toEqual(['/send'])
    expect([scene(), state().givenCode]).toEqual(['code', 'k7 4m9x'])
    expect([app.takeGivenCode(), app.takeGivenCode()]).toEqual(['k7 4m9x', null])
  })

  it('are not looked for in an address without one', async () => {
    for (const address of ['https://contrail.sh/send', 'https://contrail.sh/send#', 'https://contrail.sh/send#code=', 'https://contrail.sh/#about']) {
      const { scene, state, visits } = start('first', { address })
      expect([scene(), state().givenCode, visits], address).toEqual(['code', null, []])
    }
  })

  it('get a word when the display takes long to answer', async () => {
    const { app, client, scene, state } = start('empty', home)
    vi.spyOn(client, 'pairCode').mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 15 * SECONDS))
      throw new ContrailError('offline')
    })
    void app.submitCode('K74M9X')
    await pass(4 * SECONDS)
    expect(heading(scene(), state())).toEqual({ title: 'Finding the display', body: 'This takes a moment.' })
    await pass(2 * SECONDS)
    expect(heading(scene(), state())).toEqual({ title: 'Finding the display', body: 'It does not answer yet. Check that it is switched on.' })
    await pass(10 * SECONDS)
    expect([state().codeTrouble?.reason, state().slow]).toEqual(['offline', false])
  })

  it('are tried once per typing, whatever happens after', async () => {
    const { app, client, scene } = start('timeout', home)
    const tried = vi.spyOn(client, 'pairCode')
    vi.spyOn(client, 'connect').mockRejectedValue(new ContrailError('timeout'))
    void app.submitCode('K74M9X')
    void app.submitCode('K74M9X')
    await pass(2 * SECONDS)
    void app.shareScreen()
    await pass(3 * SECONDS)
    expect(scene()).toBe('trouble')
    app.retry()
    await pass(3 * SECONDS)
    expect(tried).toHaveBeenCalledTimes(1)
  })

  for (const [code, reason] of [['K74M9Q', 'bad_code'], ['RR4M9Q', 'code_unknown']] as const) {
    it(`stay on the page with ${reason}`, async () => {
      const { app, scene, state } = start('empty', home)
      void app.submitCode(code)
      await pass(2 * SECONDS)
      expect([scene(), state().codeTrouble?.reason]).toEqual(['code', reason])
    })
  }

  it('go back to the field after cancel, because they cannot be used twice', async () => {
    const { app, scene } = start('first', home)
    void app.submitCode('K74M9X')
    await pass(2 * SECONDS)
    void app.shareScreen()
    await pass(2 * SECONDS)
    app.cancel()
    await pass(1 * SECONDS)
    expect(scene()).toBe('code')
  })
})

describe('known displays', () => {
  it('are one tap from the start, and forgotten on request', async () => {
    const { app, client, scene, state } = start('start', { address: 'https://contrail.sh/' })
    await pass(1 * SECONDS)
    expect(state().known.map(({ name }) => name)).toEqual(['Kitchen TV', 'Meeting room 2', 'Door display'])
    app.openDevice(state().known[1]!)
    await pass(2 * SECONDS)
    expect([scene(), state().device?.name, state().status?.state]).toEqual(['ready', 'Meeting room 2', 'idle'])
    await app.forgetDevice()
    expect(client.devices.map(({ name }) => name)).toEqual(['Kitchen TV', 'Door display'])
    expect(scene()).toBe('code')
  })

  it('are ready once they have answered, and never before', async () => {
    const { app, scene, scenes, state } = start('start', { address: 'https://contrail.sh/' })
    await pass(1 * SECONDS)
    app.openDevice(state().known[0]!)
    await pass(200)
    expect([scene(), state().found, heading('ready', state()).title]).toEqual(['ready', false, 'Finding Kitchen TV'])
    await pass(2 * SECONDS)
    expect([scene(), state().found]).toEqual(['ready', true])

    const busy = start('busy', { address: 'https://contrail.sh/c/mfrggzdfmztwq2lknnwg' })
    const seen: boolean[] = []
    busy.app.store.watch(state => sceneOf(state) === 'ready' && seen.push(state.found))
    await pass(2 * SECONDS)
    expect(busy.scene()).toBe('remote')
    expect(seen).not.toContain(true)
    expect(scenes).toEqual(['code', 'ready'])
  })

  it('have their name on the page before the client is there', () => {
    const known = [{ id: 'mfrggzdfmztwq2lknnwg', name: 'Kitchen TV', known: true }]
    const app = new App(() => new Promise(() => {}), { can: { secure: true, screen: true, tab: true, camera: true }, visit() {} } as unknown as Tools, 'contrail.sh', known)
    app.open(new URL('https://contrail.sh/c/mfrggzdfmztwq2lknnwg'))
    expect(heading('ready', app.store.value).title).toBe('Finding Kitchen TV')
  })

  it('that are off are looked for by name, with a word after a while, and can then be forgotten', async () => {
    const { app, client, scene, state } = start('known-off', { address: 'https://contrail.sh/' })
    await pass(1 * SECONDS)
    app.openDevice(state().known[0]!)
    await pass(1 * SECONDS)
    expect(heading(scene(), state())).toEqual({ title: 'Finding Kitchen TV', body: 'This takes a moment.' })
    await pass(5 * SECONDS)
    expect(heading(scene(), state())).toEqual({ title: 'Finding Kitchen TV', body: 'It does not answer yet. Check that it is switched on.' })
    expect(state().found).toBe(false)
    await pass(5 * SECONDS)
    expect([scene(), state().trouble?.reason]).toEqual(['trouble', 'offline'])
    app.retry()
    await pass(1 * SECONDS)
    expect(heading(scene(), state())).toEqual({ title: 'Finding Kitchen TV', body: 'This takes a moment.' })
    await pass(10 * SECONDS)
    await app.forgetDevice()
    expect(client.devices).toEqual([])
    expect(scene()).toBe('code')
  })

  it('that have forgotten this browser ask about it only after a choice, like about anybody', async () => {
    const link = start('known-once')
    const connect = vi.spyOn(link.client, 'connect')
    await pass(20 * SECONDS)
    expect([link.scene(), link.state().found, link.state().approval, link.state().device?.name]).toEqual(['ready', true, null, 'Kitchen TV'])
    expect(connect).toHaveBeenCalledTimes(1)
    void link.app.shareScreen()
    await pass(1 * SECONDS)
    expect(link.scene()).toBe('approve')

    const code = start('known-once', { address: 'https://contrail.sh/' })
    void code.app.submitCode('K74M9X')
    await pass(20 * SECONDS)
    expect([code.scene(), code.state().found, code.state().approval]).toEqual(['ready', true, null])
    expect(code.scenes).toEqual(['code', 'ready'])
    void code.app.shareScreen()
    await pass(1 * SECONDS)
    expect(code.scene()).toBe('approve')

    // Without a link or a code there is no way to ask.
    const list = start('known-once', { address: 'https://contrail.sh/' })
    await pass(1 * SECONDS)
    list.app.openDevice(list.state().known[0]!)
    await pass(2 * SECONDS)
    expect([list.scene(), list.state().trouble?.reason]).toEqual(['trouble', 'forgotten'])
  })

  it('open from their address without the secret, others do not', async () => {
    const address = 'https://contrail.sh/c/mfrggzdfmztwq2lknnwg'
    const known = start('known', { address })
    const stranger = start('first', { address })
    await pass(2 * SECONDS)
    expect(known.scene()).toBe('ready')
    expect(stranger.state().trouble?.reason).toBe('forgotten')
  })
})

describe('a display that is renamed', () => {
  it('has its new name on the page at once', async () => {
    const { app, state } = start('known')
    await pass(2 * SECONDS)
    const { device } = app.session!
    ;(app.session as unknown as { emit(event: 'device', value: object): void }).emit('device', { ...device, name: 'Attic\u202e' })
    expect(heading(sceneOf(state()), state()).title).toBe('Share to Attic')
  })
})

describe('failures', () => {
  const BEFORE_THE_TAP: FailureReason[] = ['link_changed', 'needs_app', 'offline', 'no_connection', 'relay_down', 'relay_busy', 'timeout', 'wrong_device', 'out_of_date']
  const AFTER_THE_TAP: FailureReason[] = ['forgotten', 'crowded', 'declined', 'no_answer', 'not_allowed', 'code_replaced', 'not_supported', 'no_path', 'protected', 'connection_lost', 'visit_over', 'switched_off']

  it.each(BEFORE_THE_TAP)('%s shows before anything is asked', async reason => {
    const { scene, state } = start(reason)
    await pass(2 * SECONDS)
    expect([scene(), state().trouble?.reason]).toEqual(['trouble', reason])
  })

  it.each(AFTER_THE_TAP)('%s ends the capture', async reason => {
    const { app, scene, state, streams } = start(reason)
    void app.shareScreen()
    await pass(15 * SECONDS)
    expect([scene(), state().trouble?.reason]).toEqual(['trouble', reason])
    expect(streams[0]!.track.stopped).toBe(true)
    expect(holdsThePicture(state())).toBe(false)
  })

  it('leaves the cause of an unexpected failure in the console, and of no other', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const cause = new TypeError('the browser said no')
    const { app, state } = start('open', { picks: () => Promise.reject(cause) })
    void app.shareScreen()
    await pass(2 * SECONDS)
    expect(state().trouble?.reason).toBe('unexpected')
    expect(log.mock.calls).toEqual([['Contrail:', 'the browser said no', cause]])

    const declined = start('declined')
    void declined.app.shareScreen()
    await pass(15 * SECONDS)
    expect(declined.state().trouble?.reason).toBe('declined')
    expect(log).toHaveBeenCalledTimes(1)
    log.mockRestore()
  })

  it('does not ask the display again by itself after another try, because nothing is chosen any more', async () => {
    const { app, client, scene } = start('crowded')
    const connect = vi.spyOn(client, 'connect')
    void app.shareScreen()
    await pass(3 * SECONDS)
    expect(scene()).toBe('trouble')
    app.retry()
    await pass(3 * SECONDS)
    expect([scene(), connect.mock.calls.length]).toEqual(['ready', 1])
  })

  it('goes on from a failure that the display recovered from', async () => {
    const { app, scene } = start('connection_lost')
    void app.shareScreen()
    await pass(6 * SECONDS)
    expect(scene()).toBe('trouble')
    app.shareOther()
    expect(scene()).toBe('ready')
  })

  it('reports a link that a display could not load', async () => {
    const { app, state } = start('load_failed')
    await app.playAddress('nonsense')
    expect(state().addressWrong).toBe(true)
    void app.playAddress('example.org/film.mp4')
    await pass(6 * SECONDS)
    expect(state().trouble?.reason).toBe('load_failed')
  })
})

describe('what this browser can do', () => {
  const caps = { modes: ['url', 'mirror', 'file'] }
  const can = { secure: true, screen: true, tab: true, camera: true }
  it('decides what the big button is', () => {
    expect(sourcesOf({ can, caps: null })).toEqual(['screen', 'file', 'camera', 'link'])
    expect(sourcesOf({ can: { ...can, screen: false }, caps })).toEqual(['file', 'camera', 'link'])
    expect(sourcesOf({ can: { secure: false, screen: false, tab: false, camera: false }, caps })).toEqual(['file', 'link'])
    expect(sourcesOf({ can, caps: { modes: ['url'] } })).toEqual(['link'])
  })

  it('is found by looking for the features', () => {
    const scope = (isSecureContext: boolean, mediaDevices?: object, more = {}) => ({ isSecureContext, navigator: { mediaDevices }, ...more }) as never
    const both = { getDisplayMedia() {}, getUserMedia() {} }
    expect(captureSupport(scope(true, both, { BrowserCaptureMediaStreamTrack: class {} }))).toEqual(can)
    expect(captureSupport(scope(true, both))).toEqual({ ...can, tab: false })
    expect(captureSupport(scope(true, { getUserMedia() {} }))).toEqual({ ...can, screen: false, tab: false })
    expect(captureSupport(scope(false))).toEqual({ secure: false, screen: false, tab: false, camera: false })
  })

  it('tells a closed picker from a blocked one', () => {
    const error = (name: string, message = '') => new DOMException(message, name)
    expect(screenFailure(error('NotAllowedError', 'Permission denied'), 3000).reason).toBe('cancelled')
    expect(screenFailure(error('NotAllowedError', 'Permission denied by system'), 3000).reason).toBe('screen_blocked_by_system')
    expect(screenFailure(error('NotAllowedError', 'Permission denied'), 20)).toMatchObject({ reason: 'screen_blocked', details: { message: 'NotAllowedError: Permission denied' } })
    expect(screenFailure(error('NotReadableError'), 3000).reason).toBe('screen_blocked_by_system')
    expect(screenFailure(new TypeError('x'), 3000).reason).toBe('screen_failed')
    expect(cameraFailure(error('NotAllowedError')).reason).toBe('camera_blocked')
    expect(cameraFailure(error('NotFoundError')).reason).toBe('camera_missing')
    expect(cameraFailure(error('NotReadableError')).reason).toBe('camera_in_use')
  })

  it('knows a browser that goes by the no it had before', async () => {
    let ask: () => Promise<unknown> = () => pass(2 * SECONDS)
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: () => ask().then(() => { throw new DOMException('The request is not allowed', 'NotAllowedError') }) } })
    vi.stubGlobal('isSecureContext', true)
    const { captureScreen } = await import('../src/contrail/capture.ts')
    const failure = () => captureScreen().then(() => null, ({ reason, details }: ContrailError) => [reason, details.remembered])
    ask = () => Promise.resolve()
    expect(await failure()).toEqual(['screen_blocked', undefined])
    ask = () => pass(2 * SECONDS)
    expect(await failure()).toEqual(['cancelled', undefined])
    ask = () => Promise.resolve()
    expect(await failure()).toEqual(['screen_blocked', true])
    vi.unstubAllGlobals()
  })

  it('tells a whole screen from a window where the browser does not say', () => {
    vi.stubGlobal('screen', { width: 1920, height: 1080 })
    vi.stubGlobal('devicePixelRatio', 1.5)
    const picked = (width?: number, height?: number) => surfaceOf({ surface: 'unknown', stream: { getVideoTracks: () => [{ getSettings: () => ({ width, height }) }] } as unknown as MediaStream })
    expect([picked(2880, 1620), picked(1280, 700), picked()]).toEqual(['monitor', 'window', 'unknown'])
    vi.unstubAllGlobals()
  })
})

describe('the store', () => {
  it('tells listeners once about several changes, and not at all about none', async () => {
    const store = new Store({ a: 1, b: 1 })
    const seen: object[] = []
    const stop = store.watch(value => seen.push(value))
    store.set({ a: 2 })
    store.set({ b: 2 })
    expect(store.value).toEqual({ a: 2, b: 2 })
    await Promise.resolve()
    store.set({ a: 2 })
    await Promise.resolve()
    expect(seen).toEqual([{ a: 1, b: 1 }, { a: 2, b: 2 }])
    stop()
    store.set({ a: 3 })
    await Promise.resolve()
    expect(seen).toHaveLength(2)
  })

  it('keeps a change that a listener makes', async () => {
    const store = new Store({ n: 0 })
    store.watch(({ n }) => n > 0 && n < 3 && store.set({ n: n + 1 }))
    store.set({ n: 1 })
    await new Promise(resolve => queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => resolve(null)))))
    expect(store.value.n).toBe(3)
  })
})

describe('the position', () => {
  const status = { rev: 1, state: 'playing', volume: { level: 1, muted: false }, media: { position: 10_000, duration: 12_000, live: false, seekable: true } } as const
  it('goes on while playing, and stops at the end', () => {
    expect(positionAt(status, 0, 1500)).toBe(11_500)
    expect(positionAt(status, 0, 60_000)).toBe(12_000)
    expect(positionAt({ ...status, state: 'paused' }, 0, 1500)).toBe(10_000)
    expect(positionAt(null, 0, 1500)).toBe(0)
  })
})
