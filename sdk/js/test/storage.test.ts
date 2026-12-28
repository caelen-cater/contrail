import { describe, expect, it, vi } from 'vitest'
import type { ContrailStorage } from '../src/api.ts'
import { guessName, Kept, toText } from '../src/storage.ts'

const engine = {
  newIdentity: () => crypto.getRandomValues(new Uint8Array(4)),
  deviceId: (bytes: Uint8Array) => {
    if (bytes.length !== 4) throw new Error('no keys')
    return toText(bytes)
  },
}
const display = (id: string, usedAt = 1) => ({ id, name: `Display ${id}`, pairing: 'AAAA', usedAt })

/** The storage of an extension: every answer comes later, and other parts of it write to it too. */
function slowStorage() {
  const kept = new Map<string, string>()
  const watchers: ((key: string) => void)[] = []
  const storage: ContrailStorage = {
    get: key => Promise.resolve(kept.get(key)),
    set: async (key, value) => {
      await Promise.resolve()
      kept.set(key, value)
    },
    watch: changed => watchers.push(changed),
  }
  const elsewhere = (key: string, value: string) => {
    kept.set(key, value)
    for (const tell of watchers) tell(key)
  }
  return { storage, kept, elsewhere }
}

const settle = () => new Promise(resolve => setTimeout(resolve))

describe('what a sender keeps in storage of another kind', () => {
  it('is there after another start: keys, name and displays', async () => {
    const { storage } = slowStorage()
    const first = new Kept({ storage })
    await first.load()
    const keys = await first.identity(engine)
    first.name = '  Slides  '
    first.save(display('a'), false)
    await settle()

    const second = new Kept({ storage })
    expect(second.all()).toEqual([])
    await second.load()
    expect(await second.identity(engine)).toEqual(keys)
    expect(second.name).toBe('Slides')
    expect(second.all().map(({ id }) => id)).toEqual(['a'])
  })

  it('leaves visits out of it, and keeps them for as long as the program runs', async () => {
    const { storage, kept } = slowStorage()
    const store = new Kept({ storage })
    await store.load()
    store.save(display('guest', 2), true)
    store.save(display('home'), false)
    await settle()
    expect(store.all().map(({ id }) => id)).toEqual(['guest', 'home'])
    expect(kept.get('contrail.displays')).not.toContain('guest')
    store.save(display('guest', 3), false)
    expect(store.all().map(({ id }) => id)).toEqual(['guest', 'home'])
    store.remove('guest')
    expect(store.get('guest')).toBeUndefined()
  })

  it('follows what another part of the program writes', async () => {
    const { storage, elsewhere } = slowStorage()
    const store = new Kept({ storage })
    await store.load()
    const changed = vi.fn()
    store.watch(changed)
    elsewhere('contrail.displays', JSON.stringify([display('b')]))
    await settle()
    expect(changed).toHaveBeenCalledOnce()
    expect(store.all().map(({ id }) => id)).toEqual(['b'])
    elsewhere('something.else', '1')
    await settle()
    expect(changed).toHaveBeenCalledOnce()
  })

  it('uses the keys that somebody else has made at the same moment', async () => {
    const theirs = toText(new Uint8Array([1, 2, 3, 4]))
    let stored: string | undefined
    const store = new Kept({ storage: { get: async () => stored, set: async () => void (stored = theirs) } })
    await store.load()
    expect(toText(await store.identity(engine))).toBe(theirs)
  })

  it('survives storage that is broken or full of nonsense', async () => {
    const broken = new Kept({ storage: { get: async () => 'not json', set: () => Promise.reject(new Error('full')) } })
    await broken.load()
    expect((await broken.identity(engine)).length).toBe(4)
    expect(broken.all()).toEqual([])
    broken.save(display('a'), false)
    broken.name = 'Slides'
    await settle()
  })
})

describe('what a sender keeps in a page', () => {
  it('works where the page may not keep anything', async () => {
    const store = new Kept()
    await store.load()
    expect((await store.identity(engine)).length).toBe(4)
    store.name = 'Slides'
    expect(store.name).toBe('Slides')
    store.save(display('a'), false)
    expect(store.all()).toEqual([])
  })
})

it('guesses a name that people recognise', () => {
  const agent = (rest: string) => `Mozilla/5.0 (${rest}`
  expect(guessName({ userAgent: agent('Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36') })).toBe('Chrome on Mac')
  expect(guessName({ userAgent: agent('Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15'), maxTouchPoints: 5 })).toBe('Safari on iPad')
  expect(guessName({ userAgent: '' })).toBe('A browser')
})
