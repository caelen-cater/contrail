import './browser.ts'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { FailureReason } from '@contrail/sdk'
import { manifestFor } from '../src/manifest.mjs'
import { hostIn } from '../src/settings.ts'
import * as words from '../src/words.ts'

const JARGON = /\brelay|pairing|\bpair\b|peer|webrtc|\bsession|undefined|null|NaN|\u2014/i
const REASONS = [...readFileSync(new URL('../../../sdk/js/src/error.ts', import.meta.url), 'utf8').split('export interface')[0]!.matchAll(/^ {2}\| '(\w+)'/gm)].map(([, reason]) => reason as FailureReason)

describe('what went wrong', () => {
  it.each(REASONS)('%s', reason => {
    for (const [name, isTab, mode] of [['Kitchen TV', true, 'mirror'], [null, false, 'url']] as const) {
      const { title, body } = words.explain({ reason, details: { mode } }, name, 'http://192.168.1.5:8080', isTab)
      expect(title).toMatch(/^[A-Z0-9].*[^.]$/)
      expect(`${title} ${body}`).not.toMatch(JARGON)
      expect(`${title} ${body}`, 'there is no page to reload').not.toMatch(/reload|this page/i)
    }
  })

  it('has read the list', () => expect(REASONS.length).toBeGreaterThan(40))
})

it('says what is about to go to the display, and cuts a long name between two words', () => {
  expect(words.CODE.body('contrail.sh', 'video', 'Film')).toBe('It looks like K7\u00a04M9X. The display shows it next to contrail.sh. “Film” comes up right after.')
  expect(words.CODE.body('contrail.sh', 'link', `${'word '.repeat(20)}end`)).toMatch(/ “(word )+word…” comes up right after\.$/)
  expect(words.CODE.body('contrail.sh', 'tab', '')).toBe('It looks like K7\u00a04M9X. The display shows it next to contrail.sh.')
})

describe('the site next to a code', () => {
  it.each([
    ['contrail.sh', 'contrail.sh'], [' Contrail.SH/ ', 'contrail.sh'], ['https://cast.example.org/send#code=1', 'cast.example.org'], ['cast.example.org:8443', 'cast.example.org:8443'],
    ['http://192.168.1.5:8080/', 'http://192.168.1.5:8080'], ['localhost:8080', 'localhost:8080'], ['[::1]:8080', '[::1]:8080'],
    ['contrail', null], ['', null], ['two words', null], ['ftp://example.org', null], ['https://me@example.org', null],
  ])('%j is %j', (text, host) => expect(hostIn(text)).toBe(host))
})

describe('what the browser is told', () => {
  const about = { version: '1.2.3', description: 'x' }

  it('asks for nothing that makes a browser warn', () => {
    for (const browser of ['chrome', 'firefox'] as const) {
      const { permissions, host_permissions } = manifestFor(browser, about) as { permissions: string[]; host_permissions?: string[] }
      expect(permissions.filter(name => !['activeTab', 'contextMenus', 'scripting', 'storage', 'offscreen'].includes(name))).toEqual([])
      expect(host_permissions).toBeUndefined()
    }
  })

  it('fits in what the shops allow', () => {
    const { description } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { description: string }
    expect(description.length).toBeLessThanOrEqual(132)
  })
})
