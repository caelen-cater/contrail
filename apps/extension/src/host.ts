/** The browser as the stage sees it, from whatever document it is in. */
import { ContrailError } from '@contrail/sdk'
import type { Ask } from './asks.ts'
import { storage, visits } from './settings.ts'
import type { Host } from './stage.ts'

async function ask(message: Ask): Promise<unknown> {
  const { value, error } = await chrome.runtime.sendMessage<Ask, { value?: unknown; error?: string }>(message)
  if (error !== undefined) throw new Error(error)
  return value
}

const BIGGEST = { maxWidth: 1920, maxHeight: 1080, maxFrameRate: 60 }

async function tab(tabId: number): Promise<MediaStream> {
  try {
    const mandatory = { chromeMediaSource: 'tab', chromeMediaSourceId: await ask({ to: 'background', do: 'tab', tabId }) }
    // Chrome's own way of writing it, which TypeScript does not know.
    return await navigator.mediaDevices.getUserMedia({ audio: { mandatory }, video: { mandatory: { ...mandatory, ...BIGGEST } } } as unknown as MediaStreamConstraints)
  } catch (cause) {
    throw new ContrailError('screen_blocked', { message: String((cause as Error)?.message ?? cause), cause })
  }
}

/** `how` is for a stage in the background itself, which cannot send itself a message. */
export const hostOf = (needsClick: boolean, how: (message: Ask) => Promise<unknown> = ask): Host => ({
  storage,
  visits,
  needsClick,
  tab,
  mark: name => void how({ to: 'background', do: 'mark', name }).catch(() => {}),
  place: what => how({ to: 'background', do: 'place', what }).then(at => at as number | null, () => null),
  player: (what, position) => void how({ to: 'background', do: 'player', what, position }).catch(() => {}),
})
