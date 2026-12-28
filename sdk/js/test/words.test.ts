import { expect, it, vi } from 'vitest'
import type { View } from '../src/button/caster.ts'
import { findLink, isWhole, readCode } from '../src/button/code.ts'
import { explain } from '../src/button/troubles.ts'
import { clock, heading, onButton, spokenTime, straying } from '../src/button/words.ts'
import { ContrailError, type FailureReason } from '../src/error.ts'

const REASONS: FailureReason[] = [
  'bad_link', 'link_changed', 'bad_code', 'code_unknown', 'too_many_codes', 'needs_app', 'offline', 'no_connection', 'relay_down', 'relay_busy', 'relay_refused', 'timeout',
  'forgotten', 'wrong_device', 'crowded', 'out_of_date', 'declined', 'no_answer', 'not_allowed', 'too_many_numbers', 'code_replaced', 'visit_over', 'switched_off',
  'busy', 'not_supported', 'nothing_on', 'bad_address', 'load_failed', 'format', 'protected', 'network_blocked', 'browser_too_old', 'page_broken', 'unexpected',
]
const JARGON = /relay|pairing|\bpair\b|peer|webrtc|session|undefined|null|NaN|—|–/i

it('has words for everything that can go wrong, without any of ours', () => {
  for (const reason of REASONS) {
    for (const name of [null, 'Kitchen TV']) {
      const { title, body, again } = explain(new ContrailError(reason), name, 'contrail.sh')
      for (const text of [title, body, again ?? 'Fine']) {
        expect(text, reason).not.toMatch(JARGON)
        expect(text, reason).toMatch(/^[A-Zc]/)
      }
      expect(title, reason).not.toMatch(/[.!]$/)
      expect(body, reason).toMatch(/\.$/)
    }
  }
  const scenes: View['scene'][] = ['pick', 'connecting', 'queue', 'approve', 'number', 'replace', 'remote']
  for (const scene of scenes) {
    const view = { scene, device: { id: 'x', name: 'Kitchen TV', known: true }, approval: null, replace: { owner: 'Sam', sid: 'x' }, status: null } as View
    const { title, body } = heading(view, { me: 'Chrome on Mac', site: 'contrail.sh', known: false, title: 'Film' })
    expect(`${title} ${body} ${onButton(view, title)}`).not.toMatch(JARGON)
  }
  for (const char of '0O1ILÄ') expect(straying(char)).toMatch(/^No code|^Codes/)
})

it('writes the address of a relay as the display does', () => {
  vi.stubGlobal('navigator', { onLine: true })
  const view = { scene: 'pick', device: null } as View
  expect(heading(view, { me: '', site: 'https://192.168.1.5:8443', known: false, title: '' }).body).toBe('It looks like K7\u00a04M9X. The display shows it next to 192.168.1.5:8443.')
  expect(explain(new ContrailError('no_connection', { relay: 'http://localhost:8080' }), null, 'contrail.sh').title).toBe('No connection to localhost:8080')
  expect(explain(new ContrailError('relay_busy'), null, 'https://contrail.sh').title).toBe('contrail.sh is busy')
  vi.unstubAllGlobals()
})

it('sends nobody to their router when the page is at fault', () => {
  const { body, again } = explain(new ContrailError('page_broken', { byPolicy: true }), null, 'contrail.sh')
  expect([/internet/.test(body), again]).toEqual([false, undefined])
})

it('reads a code as people type it', () => {
  const read = (raw: string, caret = raw.length) => readCode(raw, caret)
  expect(read('k7')).toMatchObject({ chars: 'K7', shown: 'K7', caret: 2 })
  expect(read('k74')).toMatchObject({ shown: 'K7 4', caret: 4 })
  expect(read(' k7-4m9x\n')).toMatchObject({ chars: 'K74M9X', shown: 'K7 4M9X', stray: null })
  expect(read('k7q2mx9').shown).toBe('K7Q 2MX9')
  expect(read('buzs').chars).toBe('8V25')
  expect(read('kO')).toMatchObject({ chars: 'K', stray: 'O' })
  // A letter put into the middle leaves the caret behind it.
  expect(read('K79 4M9X', 3)).toMatchObject({ shown: 'K79 4M9X', caret: 3 })
  expect([isWhole(read('K74M9'), 6, false), isWhole(read('K74M9X'), 6, false), isWhole(read('K74M9X'), null, false), isWhole(read('K74M9X'), 7, true)]).toEqual(['no', 'yes', 'maybe', 'yes'])
  expect(findLink('see https://contrail.sh/c/mfrggzdfmztwq2lknnwg?r=contrail.sh#k=3q2-7wAAAAAAAAAAAAAAAA now')).toBe('https://contrail.sh/c/mfrggzdfmztwq2lknnwg?r=contrail.sh#k=3q2-7wAAAAAAAAAAAAAAAA')
  expect(findLink('https://example.org/film.mp4')).toBeNull()
})

it('writes times as the display does', () => {
  expect([clock(83_000), clock(83_000, 7_200_000), clock(3_723_000)]).toEqual(['1:23', '0:01:23', '1:02:03'])
  expect([spokenTime(0), spokenTime(3_661_000)]).toEqual(['0 seconds', '1 hour 1 minute 1 second'])
})
