// The displays this browser has been let in by. The page that sends keeps their names (sdk/js/src/storage.ts), and
// this page is on the same site, so whoever comes back finds them under the code and is one tap away.
const KEPT = 'contrail.displays'
const ARROW = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="m9 5 7 7-7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'

export interface Known { id: string; name: string }

/** What is kept, read with care: it was written by another page, and names come from other people's devices. */
export function knownIn(...kept: (string | null)[]): Known[] {
  const found = new Map<string, Known>()
  for (const text of kept) {
    let list: unknown
    try { list = JSON.parse(text ?? '[]') } catch { continue }
    if (!Array.isArray(list)) continue
    for (const entry of list as { id?: unknown; name?: unknown }[]) {
      if (typeof entry?.id !== 'string' || !/^[a-z2-7]{20}$/.test(entry.id) || found.has(entry.id)) continue
      const name = typeof entry.name === 'string' ? entry.name.replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '').trim().slice(0, 80) : ''
      found.set(entry.id, { id: entry.id, name: name || 'A display without a name' })
    }
  }
  return [...found.values()]
}

export function showKnown(): void {
  const place = document.querySelector<HTMLElement>('.plate-now .known')
  const list = place?.querySelector('ul')
  if (!place || !list) return
  let known: Known[] = []
  try { known = knownIn(sessionStorage.getItem(KEPT), localStorage.getItem(KEPT)) } catch { /* a browser that keeps nothing */ }
  for (const { id, name } of known) {
    const link = document.createElement('a')
    link.href = `/c/${id}`
    link.append(Object.assign(document.createElement('span'), { textContent: name }))
    link.insertAdjacentHTML('beforeend', ARROW)
    list.append(Object.assign(document.createElement('li'), {}))
    list.lastElementChild!.append(link)
  }
  place.hidden = known.length === 0
}
