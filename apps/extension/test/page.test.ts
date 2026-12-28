import { afterEach, expect, it, vi } from 'vitest'
import { best, look, type Look } from '../src/page.ts'

const seen = (name: string, runs: boolean, size: number, title = '', aside = false): Look => ({ video: { url: `https://example.org/${name}`, title, how: 'address' }, moves: runs, aside, runs, size })
const NOTHING: Look = { video: null, moves: false, aside: false, runs: false, size: 0 }

afterEach(() => void vi.unstubAllGlobals())

it('takes the video that runs, wherever on the page it is, and otherwise the largest', () => {
  expect(best([{ frameId: 0, ...NOTHING }], 'Page')).toEqual({ video: null, moves: false })
  const [top, small, large] = [{ frameId: 0, ...seen('top', false, 60_000, 'A film') }, { frameId: 4, ...seen('small', true, 30_000) }, { frameId: 7, ...seen('large', false, 900_000) }]
  expect(best([top, small, large], 'Page')).toEqual({ moves: true, video: { ...small.video, title: 'Page', frameId: 4 } })
  expect(best([{ frameId: 0, ...NOTHING }, top, large], 'Page').video?.frameId).toBe(7)
  expect(best([top], 'Page')).toMatchObject({ moves: false, video: { title: 'A film', frameId: 0 } })
})

it('passes over what plays round and round without sound, in a page and in its frames', () => {
  const player = (title: string, width: number, height: number, state: object) =>
    ({ localName: 'video', title, currentSrc: `https://example.org/${title}.mp4`, poster: '', paused: true, ended: false, muted: false, loop: false, getBoundingClientRect: () => ({ width, height }), ...state })
  const advert = player('An advert', 300, 170, { paused: false, muted: true, loop: true })
  const found = (...players: object[]) => {
    vi.stubGlobal('document', { querySelectorAll: () => players })
    return look()
  }
  vi.stubGlobal('navigator', {})
  const film = player('The main film', 640, 360, {})
  expect(found(advert, film).video?.title).toBe('The main film')
  expect(found(advert, film, player('A clip', 200, 120, { paused: false })).video?.title).toBe('A clip')
  expect(found(advert).video?.title).toBe('An advert')
  expect(best([{ frameId: 3, ...found(advert) }, { frameId: 0, ...found(film) }], 'Page').video?.title).toBe('The main film')
})
