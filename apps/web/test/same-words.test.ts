import { expect, it, vi } from 'vitest'
import { ContrailError, type FailureReason } from '@contrail/sdk/src/error.ts'
import type { View as Button } from '@contrail/sdk/src/button/caster.ts'
import { explain as inButton } from '@contrail/sdk/src/button/troubles.ts'
import * as button from '@contrail/sdk/src/button/words.ts'
import type { Reason, View as Desktop } from '../../desktop/ui/src/bridge.ts'
import * as desktop from '../../desktop/ui/src/words.ts'
import type { Shown } from '../../extension/src/shown.ts'
import * as extension from '../../extension/src/words.ts'
import type { State } from '../src/state.ts'
import * as web from '../src/words.ts'

const TV = 'Kitchen TV'
const SITE = 'contrail.sh'
const ME = 'Chrome on Mac'
const device = { id: 'tv', name: TV, known: true }
vi.stubGlobal('navigator', { onLine: true, userAgent: '' })

/** One scene in the words of the page, the button, the extension and the desktop app. */
function said(scene: 'code' | 'queue' | 'approve' | 'number' | 'replace') {
  const replace = { owner: 'Sam', sid: 'x' }
  const around = { me: ME, device, replace, wish: null, checkingCode: false, relay: SITE }
  const at = scene === 'code' ? 'pick' : scene
  return [
    web.heading(scene, around as unknown as State),
    button.heading({ scene: at, device, replace } as Button, { me: ME, site: SITE, known: false, title: '' }),
    scene === 'code' ? { title: extension.CODE.title, body: extension.CODE.body(SITE, 'tab', '') } : extension.heading({ scene: at, ...around } as unknown as Shown),
    desktop.heading(scene === 'code' ? 'home' : scene, { display: device, displays: [], site: SITE, me: ME, replace: 'Sam', wish: null } as unknown as Desktop),
  ]
}

it.each(['code', 'queue', 'approve', 'number', 'replace'] as const)('says the same everywhere when it is about: %s', scene => {
  const [first, ...others] = said(scene)
  expect(first!.title).not.toBe('')
  for (const other of others) expect(other).toEqual(first)
})

/** The titles of what can go wrong in all four, and the sentences that name nothing which only one of them has. */
const TITLES = [
  'bad_link', 'link_changed', 'bad_code', 'code_unknown', 'too_many_codes', 'offline', 'no_connection', 'relay_down', 'relay_busy', 'timeout', 'wrong_device', 'crowded', 'declined',
  'no_answer', 'not_allowed', 'too_many_numbers', 'code_replaced', 'visit_over', 'switched_off', 'nothing_on', 'load_failed', 'format', 'protected', 'unexpected',
] as const
const SENTENCES = ['bad_code', 'offline', 'no_connection', 'relay_down', 'timeout', 'crowded', 'switched_off', 'format', 'unexpected'] as const

it.each(TITLES)('says the same everywhere when it is about: %s', (reason: FailureReason & Reason) => {
  const error = new ContrailError(reason)
  const all = [
    web.explain(error, { display: TV, relay: SITE, online: true, mac: false, now: new Date() }),
    inButton(error, TV, SITE),
    extension.explain({ reason, details: {} }, TV, SITE, false),
    desktop.explain({ reason }, { display: TV, site: SITE, now: new Date() }),
  ]
  expect(new Set(all.map(({ title }) => title)), all.map(({ title }) => title).join(' | ')).toHaveLength(1)
  if ((SENTENCES as readonly string[]).includes(reason)) expect(new Set(all.map(({ body }) => body)), all.map(({ body }) => body).join(' | ')).toHaveLength(1)
})
