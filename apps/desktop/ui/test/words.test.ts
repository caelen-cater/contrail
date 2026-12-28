import { describe, expect, test } from 'vitest'
import type { Failure, Reason, Scene, View } from '../src/bridge.ts'
import { mockBridge } from '../src/mock.ts'
import { coveredBy, explain, heading, mirrorHints, receivingHeading } from '../src/words.ts'

const NEVER = /\b(relay|peer|pairing|session|webrtc|receiver)\b|\u2014/i
const REASONS: readonly Reason[] = [
  'bad_link', 'link_changed', 'bad_code', 'code_unknown', 'too_many_codes', 'offline', 'no_connection', 'relay_down', 'relay_busy', 'timeout', 'forgotten', 'wrong_device',
  'crowded', 'out_of_date', 'declined', 'no_answer', 'not_allowed', 'too_many_numbers', 'code_replaced', 'visit_over', 'switched_off', 'busy', 'not_supported',
  'nothing_on', 'load_failed', 'format', 'protected', 'file_gone', 'no_path', 'connection_lost', 'cancelled', 'no_screen_capture', 'screen_failed',
  'window_closed', 'no_encoder', 'unexpected',
]

function viewOf(show: string): View {
  let seen: View | undefined
  mockBridge(new URLSearchParams({ show })).onView(view => (seen = view))
  return seen!
}

describe('words', () => {
  test('every reason has a title, a sentence and something to do, in plain words', () => {
    for (const reason of REASONS) {
      const kinds: Failure[] = reason === 'not_supported' ? [{ reason, mode: 'url' }, { reason, mode: 'file' }, { reason, mode: 'mirror' }] : [{ reason }]
      for (const failure of kinds) for (const display of ['Kitchen TV', null]) {
        const said = explain(failure, { display, site: 'contrail.sh', now: new Date(2026, 0, 1, 12) })
        expect(said.title, reason).toMatch(/^[A-Zc]/)
        expect(said.body, reason).toMatch(/[.]$/)
        expect(said.remedies.length, reason).toBeGreaterThan(0)
        expect(`${said.title} ${said.body} ${said.remedies.map(({ label }) => label).join(' ')}`, reason).not.toMatch(NEVER)
      }
    }
  })

  test('a link that cannot be played can be corrected, and a file cannot', () => {
    const around = { display: 'Kitchen TV', site: 'contrail.sh', now: new Date() }
    const labels = (failure: Failure) => explain(failure, around).remedies.map(({ label }) => label)
    expect(labels({ reason: 'format', mode: 'url' })).toEqual(['Try another link', 'Show something else'])
    expect(labels({ reason: 'format' })).toEqual(['Show something else'])
  })

  test('every scene says where it is', () => {
    const scenes: Record<string, Scene> = {
      home: 'home', first: 'home', waiting: 'home', several: 'several', ready: 'ready', finding: 'ready', picking: 'picking', approve: 'approve', number: 'number',
      replace: 'replace', sending: 'sending', mirror: 'mirror', window: 'mirror', held: 'mirror', remote: 'remote', theirs: 'remote',
    }
    for (const [show, scene] of Object.entries(scenes)) {
      const view = viewOf(show)
      expect(view.scene).toBe(scene)
      const { title, body } = heading(scene, view)
      expect(title, show).not.toBe('')
      expect(`${title} ${body}`, show).not.toMatch(NEVER)
    }
    expect(heading('mirror', viewOf('window')).title).toBe('Your window is on Kitchen TV')
    expect(heading('home', viewOf('waiting')).title).toBe('Where should Harbour.mp4 go?')
  })

  test('nothing is said to be playing while nobody knows', () => {
    const remote = { ...viewOf('remote'), connected: false }
    expect(heading('remote', remote).title).toBe('The connection to Kitchen TV dropped')
    expect(coveredBy(remote)).toBeNull()
    // A screen goes to the display by a way of its own, and may well be there.
    const mirror = { ...viewOf('mirror'), connected: false }
    expect(heading('mirror', mirror).title).toBe('Your screen is on Kitchen TV')
    expect(coveredBy(mirror)).toMatch(/dropped/)
  })

  test('says that sound goes along only when it does', () => {
    expect(mirrorHints(viewOf('mirror')).join()).toMatch(/sound/)
    expect(mirrorHints(viewOf('window')).join()).not.toMatch(/sound/)
  })

  test('being a display is in plain words too', () => {
    const off = { state: 'off', missing: false, failed: false, code: null, site: null, showing: null, by: null } as const
    for (const receiving of [off, { ...off, failed: true }, { ...off, state: 'on' as const }, { ...off, state: 'starting' as const }, { ...off, state: 'on' as const, by: 'Ana’s phone', showing: 'cast' as const }]) {
      const { title, body } = receivingHeading(receiving)
      // The name of the program is the one exception.
      expect(`${title} ${body.replace('contrail-receiver', '')}`).not.toMatch(NEVER)
    }
  })
})
