/** The browser as the stage sees it, from whatever document it is in. */
import { ContrailError } from '@contrail/sdk'
import type { Ask } from './background.ts'
import { storage, visits } from './settings.ts'
import type { Host } from './stage.ts'

export async function ask<T>(message: Ask): Promise<T> {
  const { value, error } = await chrome.runtime.sendMessage<Ask, { value?: T; error?: string }>(message)
  if (error !== undefined) throw new Error(error)
  return value as T
}

const BIGGEST = { maxWidth: 1920, maxHeight: 1080, maxFrameRate: 60 }

async function tab(tabId: number): Promise<MediaStream> {
  try {
    const mandatory = { chromeMediaSource: 'tab', chromeMediaSourceId: await ask<string>({ to: 'background', do: 'tab', tabId }) }
    // Chrome's own way of writing it, which TypeScript does not know.
    return await navigator.mediaDevices.getUserMedia({ audio: { mandatory }, video: { mandatory: { ...mandatory, ...BIGGEST } } } as unknown as MediaStreamConstraints)
  } catch (cause) {
    throw new ContrailError('screen_blocked', { message: String((cause as Error)?.message ?? cause), cause })
  }
}

export const hostOf = (needsClick: boolean): Host => ({
  storage,
  visits,
  needsClick,
  tab,
  mark: name => void ask({ to: 'background', do: 'mark', name }).catch(() => {}),
  place: what => ask<number | null>({ to: 'background', do: 'place', what }).catch(() => null),
  player: (what, position) => void ask({ to: 'background', do: 'player', what, position }).catch(() => {}),
})
