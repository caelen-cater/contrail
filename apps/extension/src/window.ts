/** Firefox's window for sharing a window or a screen, which has to stay open. */

/** What it is asked: whether something is on a display from there, or on its way. */
export interface Asked { readonly to: 'share' }

/** The browser's number of that window, when there is one. */
export async function findWindow(): Promise<number | null> {
  const [there] = await chrome.runtime.getContexts({ contextTypes: ['TAB'] as chrome.runtime.ContextType[], documentUrls: [chrome.runtime.getURL('share.html')] })
  return there?.windowId ?? null
}

export const isSharing = async (): Promise<boolean> =>
  (await findWindow()) !== null && (await chrome.runtime.sendMessage<Asked, boolean | undefined>({ to: 'share' }).catch(() => false)) === true
