import { expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import data from '../../src/platforms.json'
import { address, groups, problems, render, renderKey, type Platform, type Platforms } from '../../src/platforms.ts'

const platforms = data as Platforms
const inRepository = (folder: string): boolean => existsSync(join(import.meta.dir, '../../..', folder))
const one = (over: Partial<Platform>): Platforms => ({
  ...platforms,
  platforms: [{ id: 'thing', name: 'Thing', sends: true, state: 'building', note: 'A thing.', folder: 'site', get: null, ...over }],
})

test('the file as it is can be shown', () => {
  expect(problems(platforms, inRepository)).toEqual([])
})

test('only what has been run on its own system works today', () => {
  const today = platforms.platforms.filter(item => item.state === 'today').map(item => item.id)
  expect(today).toEqual(['browser'])
})

test('everything that can be tried says how to get it', () => {
  // The landing page says that /apps has how to build each part.
  const without = platforms.platforms.filter(item => !item.builds && item.state !== 'building' && !item.how && !item.guide && !item.get)
  expect(without.map(item => item.id)).toEqual([])
})

test('the site and the folder ask for the same Xcode', () => {
  const folder = readFileSync(join(import.meta.dir, '../../../apps/apple/README.md'), 'utf8')
  const needs = platforms.platforms.flatMap(item => (item.how && item.folder === 'apps/apple' ? [item.how.needs] : []))
  expect(needs.length).toBeGreaterThan(0)
  for (const sentence of needs) expect(folder).toContain(`You need a Mac with ${sentence.match(/Xcode [\d.]+( or later)?/)![0]},`)
})

test('nothing can be downloaded yet', () => {
  expect(platforms.platforms.filter(item => item.get !== null).map(item => item.get)).toEqual(['/send'])
})

test('what is wrong with an entry is said', () => {
  expect(problems(one({}), inRepository)).toEqual([])
  expect(problems(one({ state: 'soon' as never }), inRepository).join()).toContain('no such state')
  expect(problems(one({ folder: 'apps/nothing' }), inRepository).join()).toContain('folder')
  expect(problems(one({ folder: '../elsewhere' }), inRepository).join()).toContain('folder')
  expect(problems(one({ shows: true }), inRepository).join()).toContain('exactly one list')
  expect(problems(one({ sends: false }), inRepository).join()).toContain('exactly one list')
  expect(problems(one({ note: 'No full stop' }), inRepository).join()).toContain('sentence')
  expect(problems(one({ name: 'Chromecast' }), inRepository).join()).toContain('word')
  expect(problems(one({ note: 'Needs a relay.' }), inRepository).join()).toContain('word')
  expect(problems(one({ get: 'javascript:alert(1)' }), inRepository).join()).toContain('address')
  expect(problems({ ...platforms, platforms: [...one({}).platforms, ...one({}).platforms] }, inRepository).join()).toContain('twice')
})

test('each list starts with what works', () => {
  const lists = groups(platforms)
  expect(lists.map(list => list.title)).toEqual(['Send from', 'Show on', 'Build with'])
  const rank = { today: 0, testing: 1, building: 2 }
  for (const list of lists) {
    const ranks = list.items.map(item => rank[item.state])
    expect(ranks).toEqual([...ranks].sort())
  }
  expect(lists.flatMap(list => list.items)).toHaveLength(platforms.platforms.length)
})

test('an entry leads to what one can get, and until then to its source', () => {
  expect(address(platforms, one({}).platforms[0]!)).toBe('https://github.com/caelen-cater/contrail/tree/main/site')
  expect(address(platforms, one({ get: 'https://example.org/app' }).platforms[0]!)).toBe('https://example.org/app')
})

test('only the lights that are lit are explained', () => {
  const lights = (data: Platforms): string[] => [...renderKey(data).matchAll(/data-state="(\w+)"/g)].map(match => match[1]!)
  expect(lights(one({}))).toEqual(['building'])
  expect(new Set(lights(platforms))).toEqual(new Set(platforms.platforms.filter(item => !item.builds).map(item => item.state)))
})

test('names are written into the page as text', () => {
  const html = render(one({ name: '<contrail-button> & more', code: true }))
  expect(html).toContain('<code>&lt;contrail-button&gt; &amp; more</code>')
  expect(html).toContain('data-state="building"')
  expect(html).toContain('Being built')
})

test('a change of state is a change of one word in one file', () => {
  const lifted: Platforms = { ...platforms, platforms: platforms.platforms.map(item => (item.id === 'roku' ? { ...item, state: 'today' } : item)) }
  expect(problems(lifted, inRepository)).toEqual([])
  expect(render(lifted)).toMatch(/<li data-state="today">\s*<a class="name"[^>]*>Roku<\/a>/)
})

test('the list on the landing page is a name and a state on one line, and leads to where the rest is said', () => {
  const html = render(platforms)
  expect(html.match(/<li /g)).toHaveLength(platforms.platforms.length)
  for (const item of platforms.platforms) expect(html).not.toContain(item.note)
  expect(html).toContain('<a class="name" href="/apps#roku">Roku</a><span class="state">In testing</span>')
})

test('nothing promises that a phone can send until somebody has tried it on one', () => {
  for (const item of platforms.platforms) expect(`${item.note} ${item.does ?? ''}`).not.toMatch(/on the phone sends|or a phone\b/)
  expect(platforms.platforms.find(item => item.id === 'iphone')!.note).toContain('Nobody has tried')
})

test('the tables in the README name every part, with the state that platforms.json gives it', () => {
  const rows = readFileSync(join(import.meta.dir, '../../../README.md'), 'utf8').split('\n').filter(line => line.startsWith('| '))
  const wrong = platforms.platforms.flatMap(({ name, folder, state }) => {
    const row = rows.find(line => line.includes(`[${name}](${folder})`) || line.includes(`[\`${name}\`](${folder})`))
    if (!row) return [`README.md has no row with [${name}](${folder})`]
    const said = platforms.states[state]
    return row.includes(said) ? [] : [`README.md does not say "${said}" of ${name}, and platforms.json does`]
  })
  expect(wrong).toEqual([])
})
