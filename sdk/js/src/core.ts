/**
 * The protocol engine: the Rust core as WebAssembly, and the shapes that go in and
 * out of it. `core/build-wasm.sh` makes the package.
 */
import init, * as core from '../../../core/contrail-wasm/pkg/contrail_wasm.js'

import type { ContrailOptions } from './api.ts'
import { ContrailError } from './error.ts'

export { core }

let loading: Promise<unknown> | undefined

/** The package knows its own WebAssembly file by `new URL(…, import.meta.url)`, which browsers and bundlers both follow. */
export function loadCore(file?: ContrailOptions['wasm']): Promise<unknown> {
  loading ??= init(file === undefined ? undefined : { module_or_path: file }).catch(thrown => {
    throw mayRun() ? thrown : new ContrailError('page_broken', { byPolicy: true, cause: thrown, message: "the Content Security Policy of this page needs 'wasm-unsafe-eval' in script-src" })
  })
  // A network that was down for a moment is no reason to fail for good.
  loading.catch(() => (loading = undefined))
  return loading
}

/** Every browser words its complaint about a policy differently. A program of no lines at all brings it out as well. */
function mayRun(): boolean {
  try {
    return Boolean(new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)))
  } catch {
    return false
  }
}

export type Body = Readonly<Record<string, unknown>>

export interface IceServers {
  servers: RTCIceServer[]
  /** Seconds. */
  ttl: number
  /** When they came, on the clock of `performance.now()`. */
  at: number
}

export type EndReason =
  | 'bad-code' | 'rate-limited' | 'unpaired' | 'denied' | 'offline' | 'relay' | 'timeout' | 'busy' | 'unsupported' | 'identity' | 'closed'

export type LinkEvent =
  | { event: 'phase'; phase: 'connecting' | 'reached' | 'waiting' | 'ready' | 'reconnecting' | 'ended' }
  | { event: 'presence'; online: boolean }
  | { event: 'switched-off' }
  | { event: 'path'; path: 'direct' | 'relay' }
  | { event: 'hello' | 'approval' | 'caps' | 'status' | 'session-closed' | 'rtc-ice'; body: Body }
  | { event: 'answer'; id: number; type?: string; body?: Body; error?: 'refused' | 'no-answer' | 'too-long' | 'ended' }
  | { event: 'token'; token: string; expiresAt: number }
  | ({ event: 'ice-servers' } & IceServers)
  | { event: 'ended'; reason: EndReason; why?: string; retryAfter?: number }

export type Output =
  | { do: 'open'; socket: number; url: string }
  | { do: 'send'; socket: number; data: Uint8Array<ArrayBuffer> | string }
  | { do: 'close'; socket: number; code: number }
  | { do: 'http'; id: number; method: string; url: string; bearer?: string; body?: string }
  | { do: 'save'; pairing: Uint8Array; receiver: string; name: string; guest: boolean }
  | { do: 'forget'; receiver: string }
  | ({ do: 'event' } & LinkEvent)

export type Target = { link: string } | { code: string; receiver: string; relay: string } | { pairing: Uint8Array }
