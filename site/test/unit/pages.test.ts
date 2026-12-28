import { expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PAGES } from '../../src/pages.ts'
import data from '../../src/platforms.json'
import { place, problems, renderApps, type Platforms } from '../../src/platforms.ts'

const platforms = data as Platforms
const root = join(import.meta.dir, '../../..')
const exists = (folder: string): boolean => existsSync(join(root, folder))
const read = (file: string): string | null => (exists(file) ? readFileSync(join(root, file), 'utf8') : null)

test('every page has a source, a title of its own and a description that fits beside a link', () => {
  expect(PAGES.map(page => page.slug)).toEqual(['apps', 'self-host', 'developers', 'privacy', 'status'])
  expect(new Set(PAGES.map(page => page.title)).size).toBe(PAGES.length)
  for (const page of PAGES) {
    expect(existsSync(join(import.meta.dir, '../../src/pages', `${page.slug}.html`))).toBe(true)
    expect(page.description.length).toBeGreaterThan(70)
    expect(page.description.length).toBeLessThan(160)
    expect(`${page.title} ${page.description}`).not.toMatch(/\brelay|\bpeer|pairing|\bsession|\u2014/i)
  }
})

test('every command on the site stands in the file it is said to come from', () => {
  expect(problems(platforms, exists, read)).toEqual([])
  const invented: Platforms = { ...platforms, platforms: [{ ...platforms.platforms.find(item => item.how)!, id: 'thing', how: { needs: 'Luck.', from: ['README.md'], run: ['make it-work'], then: null } }] }
  expect(problems(invented, exists, read).join()).toContain('has a command that README.md does not have: make it-work')
  const nowhere: Platforms = { ...platforms, platforms: [{ ...invented.platforms[0]!, how: { needs: 'Luck.', from: ['NOTHING.md'], run: ['x'], then: null } }] }
  expect(problems(nowhere, exists, read).join()).toContain('a file that is not there')
})

test('the list on the first page leads to where each part is told about', () => {
  for (const item of platforms.platforms) expect(place(item)).toBe(item.builds ? '/developers' : `/apps#${item.id}`)
})

test('the page of apps has every part once, with its state, and no button that leads nowhere', () => {
  const code = (lines: string[]): string => `<pre>${lines.join('\n')}</pre>`
  const html = renderApps(platforms, 'sends', code) + renderApps(platforms, 'shows', code)
  for (const item of platforms.platforms.filter(found => !found.builds)) {
    expect(html.split(`id="${item.id}"`).length).toBe(2)
    if (item.guide) expect(html).toContain(`href="#${item.guide}"`)
  }
  expect(html).not.toContain('href=""')
  expect(html).not.toContain('href="null"')
  expect(html.match(/href="\/send"/g)).toHaveLength(1)
  // Until something can be downloaded, the only things to get are the page that sends and the source.
  expect([...html.matchAll(/<a href="([^"]+)"/g)].map(match => match[1]!).filter(href => !href.startsWith('#') && !href.startsWith('https://github.com/caelen-cater/contrail/tree/main/'))).toEqual(['/send'])
})
