import { expect, it } from 'vitest'
import { best, type Look } from '../src/page.ts'

const look = (name: string, runs: boolean, size: number, title = ''): Look => ({ video: { url: `https://example.org/${name}`, title, how: 'address' }, moves: runs, runs, size })
const NOTHING: Look = { video: null, moves: false, runs: false, size: 0 }

it('takes the video that runs, wherever on the page it is, and otherwise the largest', () => {
  expect(best([{ frameId: 0, ...NOTHING }], 'Page')).toEqual({ video: null, moves: false })
  const [top, small, large] = [{ frameId: 0, ...look('top', false, 60_000, 'A film') }, { frameId: 4, ...look('small', true, 30_000) }, { frameId: 7, ...look('large', false, 900_000) }]
  expect(best([top, small, large], 'Page')).toEqual({ moves: true, video: { ...small.video, title: 'Page', frameId: 4 } })
  expect(best([{ frameId: 0, ...NOTHING }, top, large], 'Page').video?.frameId).toBe(7)
  expect(best([top], 'Page')).toMatchObject({ moves: false, video: { title: 'A film', frameId: 0 } })
})
