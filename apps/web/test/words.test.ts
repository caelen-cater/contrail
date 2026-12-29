import { describe, expect, it } from 'vitest'
import { ContrailError, type FailureDetails, type FailureReason } from '../src/contrail/api.ts'
import { explain, heading, inFull, mirrorHints, plainName, SOURCES, type Around } from '../src/words.ts'
import type { State } from '../src/state.ts'
import { clock, comeBack, spokenTime } from '../src/format.ts'
import { appLink, findLink, mediaAddress, titleFromAddress } from '../src/link.ts'

const around: Around = { display: 'Kitchen TV', relay: 'contrail.sh', online: true, mac: false, now: new Date(2026, 0, 5, 14, 20) }
const say = (reason: FailureReason, details: FailureDetails = {}, other: Partial<Around> = {}) =>
  explain(new ContrailError(reason, details), { ...around, ...other })

/** A `Record`, so that leaving out a reason does not compile. */
const EVERY: Record<FailureReason, true> = {
  bad_link: true, link_changed: true, bad_code: true, code_unknown: true, too_many_codes: true, needs_app: true, offline: true,
  no_connection: true, relay_down: true, relay_busy: true, relay_refused: true, timeout: true, forgotten: true, wrong_device: true, crowded: true,
  out_of_date: true, declined: true, no_answer: true, not_allowed: true, wrong_number: true, too_many_numbers: true, code_replaced: true,
  visit_over: true, switched_off: true, busy: true, not_supported: true, nothing_on: true, bad_address: true, load_failed: true, format: true,
  protected: true, file_gone: true, no_path: true, connection_lost: true, insecure_page: true, no_screen_capture: true, cancelled: true,
  screen_blocked_by_system: true, screen_blocked: true, screen_failed: true, camera_blocked: true, camera_missing: true, camera_in_use: true,
  network_blocked: true, browser_too_old: true, page_broken: true, unexpected: true,
}
const REASONS = Object.keys(EVERY) as FailureReason[]
const JARGON = /relay|pairing|\bpair\b|peer|webrtc|session|websocket|handshake|codec|\bICE\b|TURN\b|token|protocol|undefined|null|NaN|_/i

describe('what is said when something fails', () => {
  const variants: [string, Partial<Around>][] = [
    ['with a name', {}], ['without a name', { display: null }], ['offline', { online: false }], ['on a Mac', { mac: true }],
  ]

  for (const reason of REASONS) {
    it(`${reason} says what happened and what to do, in plain words`, () => {
      for (const [, other] of variants) {
        for (const details of [{}, { mode: 'url' as const }, { mode: 'file' as const }, { retryAfter: 900, owner: 'Sam' }]) {
          const { title, body, remedies } = say(reason, details, other)
          const all = [title, body, ...remedies.map(({ label }) => label)].join(' ')
          expect(all).not.toMatch(JARGON)
          expect(all).not.toMatch(/[\u2014\p{Extended_Pictographic}]|\s{2}/u)
          expect(title).toMatch(/^[\p{Lu}\p{Ll}]/u)
          expect(title.length).toBeLessThan(60)
          expect(title).not.toMatch(/[.!]$/)
          expect(body).toMatch(/\.$/)
          expect(body.length).toBeLessThan(200)
          // Typing the number again happens in the field that is on screen.
          if (reason !== 'wrong_number') expect(remedies.length).toBeGreaterThan(0)
        }
      }
    })
  }

  it('gives every reason its own words', () => {
    const titles = REASONS.map(reason => say(reason).title + say(reason).body)
    expect(new Set(titles).size).toBe(REASONS.length)
  })

  it('names the display when it is known, and does without when it is not', () => {
    expect(say('offline').title).toBe('Kitchen TV is not online')
    expect(say('offline', {}, { display: null }).title).toBe('The display is not online')
  })

  it('says when to come back after too many wrong codes', () => {
    expect(say('too_many_codes', { retryAfter: 840 }).body).toMatch(/in 14 minutes, at about 0?2:34\sPM|in 14 minutes, at about 14:34/)
  })

  it('names the site that was asked for a code', () => {
    expect(say('code_unknown').title).toContain('contrail.sh')
    expect(say('code_unknown', { relay: 'cast.example.org' }).body).toContain('cast.example.org')
  })

  it('says first that a code changes, which is why most of them are not known', () => {
    expect(say('code_unknown').body).toBe('It changes after each use, and every hour. Look again, and check that the display says contrail.sh next to it.')
    expect(say('code_replaced').body).toBe('It changes after each use, and every hour. Scan or type the new one.')
  })

  it('does not say that a display has forgotten a browser that may never have been there', () => {
    expect(say('forgotten').body).toMatch(/^It was removed there/)
    expect(say('forgotten', {}, { display: null })).toMatchObject({ title: 'The display does not know this browser', body: 'Scan its QR code, or type the code next to it.' })
  })

  it('tells no network at all from a site that cannot be reached', () => {
    expect(say('no_connection', {}, { online: false }).title).toBe('You are offline')
    expect(say('no_connection').title).toContain('contrail.sh')
  })

  it('points to the right place in the settings of a Mac', () => {
    expect(say('screen_blocked_by_system', {}, { mac: true }).body).toContain('Screen & System Audio Recording')
  })
})

describe('what is said when the browser may not share the screen', () => {
  it('names the way out where it only remembers a no', () => {
    expect(say('screen_blocked').body).toContain('organisation')
    expect(say('screen_blocked', { remembered: true }).title).toBe('Your browser remembers that you said no')
    expect(say('screen_blocked', { remembered: true }).body).toContain('Reload the page')
  })
})

describe('what a browser that cannot share a tab is told', () => {
  const stream = { getAudioTracks: () => [] } as unknown as MediaStream
  const sharing = (tab: boolean) => ({
    device: null, wish: { source: 'screen', content: null }, showing: { source: 'screen', capture: { stream, surface: 'window' } }, can: { secure: true, screen: true, tab, camera: true },
  }) as unknown as State

  it('has no tab in it to choose or to take the sound from', () => {
    expect(heading('choosing', sharing(true)).body).toBe('A screen, a window or a tab. Your browser is asking.')
    expect(heading('choosing', sharing(false)).body).toBe('A screen or a window. Your browser is asking.')
    expect(mirrorHints(sharing(true)).at(-1)).toMatch(/share a tab and switch on its sound/)
    expect(mirrorHints(sharing(false)).at(-1)).toBe('Sound stays on this computer. A file or a link brings its own, and so does a tab from Chrome or Edge.')
  })
})

describe('the small buttons', () => {
  it('begin with the word that is seen when they are read out', () => {
    for (const source of Object.keys(SOURCES) as (keyof typeof SOURCES)[]) expect(inFull(source).startsWith(`${SOURCES[source].small}: `)).toBe(true)
    expect(inFull('file')).toBe('File: show a photo or video')
  })
})

describe('names from other devices', () => {
  it('lose the characters that would change the text around them', () => {
    expect(plainName('Sam\u202e VT\u0007\n')).toBe('Sam VT')
    expect(plainName('Zoë’s 📺')).toBe('Zoë’s 📺')
  })
})

describe('times', () => {
  it('are written like on a player', () => {
    expect([clock(0), clock(83_999), clock(3_600_000), clock(83_000, 7_200_000)]).toEqual(['0:00', '1:23', '1:00:00', '0:01:23'])
  })
  it('are said in full to a screen reader', () => {
    expect([spokenTime(0), spokenTime(61_000), spokenTime(3_602_000)]).toEqual(['0 seconds', '1 minute 1 second', '1 hour 2 seconds'])
  })
  it('say how long to wait', () => {
    const now = new Date(2026, 0, 5, 14, 20)
    expect(comeBack(30, now)).toBe('in 30 seconds')
    expect(comeBack(840, now, 'en-GB')).toBe('in 14 minutes, at about 14:34')
    expect(comeBack(4 * 3600, now, 'en-GB')).toBe('in 4 hours, at about 18:20')
  })
})

describe('links', () => {
  const link = 'https://contrail.sh/c/mfrggzdfmztwq2lknnwg?r=contrail.sh#k=3q2-7wAAAAAAAAAAAAAAAA'
  it('are found in what was pasted', () => {
    expect(findLink(link)).toBe(link)
    expect(findLink(`Look: ${link} here`)).toBe(link)
    expect(findLink('contrail://c/mfrggzdfmztwq2lknnwg?r=contrail.sh#k=3q2-7wAAAAAAAAAAAAAAAA')).toMatch(/^contrail:/)
    for (const text of ['K7 4M9X', 'https://example.org/c/short', 'https://example.org/film.mp4']) expect(findLink(text)).toBeNull()
  })
  it('open in the app, with the relay always there', () => {
    expect(appLink(link, 'contrail.sh')).toBe('contrail://c/mfrggzdfmztwq2lknnwg?r=contrail.sh#k=3q2-7wAAAAAAAAAAAAAAAA')
    expect(appLink(link.replace('?r=contrail.sh', ''), 'tv.example.org')).toContain('?r=tv.example.org#')
    expect(appLink('https://contrail.sh/', 'contrail.sh')).toBeNull()
  })
  it('to media are completed, or refused when a display could not open them', () => {
    expect(mediaAddress(' example.org/film.mp4 ')).toBe('https://example.org/film.mp4')
    expect(mediaAddress('http://192.168.1.5:8080/a.mp4')).toBe('http://192.168.1.5:8080/a.mp4')
    expect(mediaAddress('nas.local:8080/a.mp4')).toBe('https://nas.local:8080/a.mp4')
    for (const text of ['', 'film', 'ftp://example.org/a.mp4', 'file:///a.mp4', 'javascript:alert(1)', 'data:text/html,x']) expect(mediaAddress(text)).toBeNull()
  })
  it('get a title from their last part', () => {
    expect(titleFromAddress('https://example.org/a/Big%20Buck_Bunny.mp4?x=1')).toBe('Big Buck Bunny')
    expect(titleFromAddress('https://example.org/')).toBe('example.org')
    expect(titleFromAddress('https://example.org/100%.mp4')).toBe('100%')
  })
})
