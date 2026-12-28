/** What runs in the page that people look at. Each function but `best` is sent there as text, so it can use nothing from outside itself. */

export interface Found {
  readonly url: string
  readonly title: string
  readonly poster?: string
  /** `address`: a display can fetch it. `pieces`: the page puts it together by itself. `protected`: nobody may. */
  readonly how: 'address' | 'pieces' | 'protected'
}

export interface Look {
  /** The video that matters most on this page. */
  readonly video: Found | null
  /** Something is moving on it. */
  readonly moves: boolean
  /**
   * For the choice between the frames of a page: what plays round and round without sound, as adverts and backgrounds do,
   * comes last. A video that runs is before one that does not, and then the larger one.
   */
  readonly aside: boolean
  readonly runs: boolean
  readonly size: number
}

export function look(): Look {
  const players = [...document.querySelectorAll<HTMLVideoElement>('video, audio')].map(player => {
    const { width, height } = player.getBoundingClientRect()
    return { player, size: width * height, runs: !player.paused && !player.ended, aside: player.muted && player.loop }
  }).filter(({ player, size, runs }) => (player.currentSrc || player.srcObject || player.mediaKeys) && (size > 20_000 || runs || player.localName === 'audio'))
  const [best] = players.sort((a, b) => Number(a.aside) - Number(b.aside) || Number(b.runs) - Number(a.runs) || b.size - a.size)
  const moves = players.some(({ runs, size }) => runs && size > 20_000)
  if (!best) return { video: null, moves, aside: false, runs: false, size: 0 }
  const { player, aside, runs, size } = best
  const now = navigator.mediaSession?.metadata
  const title = now?.title || player.title || (window === top ? document.title || location.hostname : '')
  const poster = now?.artwork.at(-1)?.src || player.poster
  return {
    moves, aside, runs, size,
    video: {
      url: player.currentSrc,
      title: title.slice(0, 200),
      ...(/^https?:/.test(poster ?? '') && { poster }),
      how: player.mediaKeys ? 'protected' : !player.srcObject && /^https?:/.test(player.currentSrc) ? 'address' : 'pieces',
    },
  }
}

/** The video that matters most in all frames of a page. One in a frame without a name of its own has that of the page. */
export function best(looks: readonly (Look & { readonly frameId: number })[], title: string): { moves: boolean; video: (Found & { readonly frameId: number }) | null } {
  const [first] = looks.filter(({ video }) => video).toSorted((a, b) => Number(a.aside) - Number(b.aside) || Number(b.runs) - Number(a.runs) || b.size - a.size)
  return { moves: looks.some(({ moves }) => moves), video: first ? { ...first.video!, title: first.video!.title || title, frameId: first.frameId } : null }
}

/** Where the player of `url` is, in milliseconds. `null` for one that is at its end, has none, or is not there. */
export function placeOf(url: string): number | null {
  const player = [...document.querySelectorAll<HTMLVideoElement>('video, audio')].find(({ currentSrc }) => currentSrc === url)
  return player && Number.isFinite(player.duration) && !player.ended ? player.currentTime * 1000 : null
}

/** Stops the player of `url`, and moves it to `position` when there is one. */
export function put(url: string, position: number | null): void {
  const player = [...document.querySelectorAll<HTMLVideoElement>('video, audio')].find(({ currentSrc }) => currentSrc === url)
  if (!player) return
  player.pause()
  if (position !== null && Number.isFinite(player.duration)) player.currentTime = Math.min(player.duration, position / 1000)
}
