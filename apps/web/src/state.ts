import type { Approval, Caps, ContrailError, Device, Media, Mine, Status } from './contrail/api.ts'
import type { Capture, CaptureSupport } from './contrail/capture.ts'

export type Source = 'screen' | 'camera' | 'file' | 'link'

/** Something ready to be shown. */
export type Content =
  | { readonly source: 'screen' | 'camera'; readonly capture: Capture }
  | { readonly source: 'file'; readonly file: File }
  | { readonly source: 'link'; readonly media: Media }

/** What the person asked to show, from the tap until it is on the display. */
export interface Wish {
  readonly source: Source
  /** `null` while the browser's picker is open. */
  readonly content: Content | null
}

export interface State {
  readonly place: 'start' | 'display'
  /** The site that typed codes belong to. */
  readonly relay: string
  /** What displays call this browser, and its ID. */
  readonly me: string
  readonly myId: string | null
  readonly can: CaptureSupport
  readonly known: readonly Device[]
  readonly codeLength: number | null

  /** A typed code is being tried. */
  readonly checkingCode: boolean
  readonly codeTrouble: ContrailError | null
  /** A code that came with the address. The box for codes takes it as if it had been typed. */
  readonly givenCode: string | null

  readonly device: Device | null
  /** The typed code that led here, as the display shows it. */
  readonly code: string | null
  /** The link that led here, for the installed app. */
  readonly link: string | null
  /** The display has answered. One that knows this browser has also said what is on it. */
  readonly found: boolean
  /** It has been looked for, or asked, for longer than it usually takes. */
  readonly slow: boolean
  readonly approval: Approval | null
  /** It is asking about someone else, and not just about to ask. */
  readonly queued: boolean
  readonly caps: Caps | null
  readonly status: Status | null
  readonly connection: 'up' | 'down'
  /** Why the display is no longer waited for, though it is still being tried: it is not online, or was switched off. */
  readonly gone: ContrailError | null
  readonly mine: Mine | null

  readonly wish: Wish | null
  /** What this page has put on the display. */
  readonly showing: Content | null
  /** Someone else's cast that the person has to decide about. */
  readonly replace: { readonly owner: string; readonly sid: string } | null
  readonly checkingNumber: boolean
  readonly numberWrong: boolean
  /** The form for an address is open. */
  readonly addressing: boolean
  readonly addressWrong: boolean
  readonly trouble: ContrailError | null
  /** One line about what just happened. */
  readonly note: string | null
}

export type Scene =
  | 'code'      // type a code, or pick a known display
  | 'ready'     // pick what to show
  | 'choosing'  // the browser's own picker is open
  | 'address'   // type an address to play
  | 'queue'     // the display is asking about someone else
  | 'approve'   // someone at the display has to say yes
  | 'number'    // the display shows a number to type here
  | 'replace'   // someone else is showing something
  | 'sending'
  | 'away'      // the connection dropped, and is being made again
  | 'mirror'    // our screen or camera is up
  | 'remote'    // something with a play button is up, ours or not
  | 'trouble'

/** What to show for a state. The order is what matters: the first that fits wins. */
export function sceneOf(state: State): Scene {
  if (state.place === 'start') return 'code'
  if (troubleOf(state)) return 'trouble'
  if (state.replace) return 'replace'

  const { approval, wish } = state
  // Nobody can answer a question on a display that is not there.
  if (state.connection === 'down' && approval && approval.state !== 'accepted') return 'away'
  if (approval?.state === 'asking') return approval.method === 'number' ? 'number' : 'approve'
  if (wish && !wish.content) return 'choosing'
  if (state.queued) return 'queue'
  if (wish) return 'sending'
  if (state.addressing) return 'address'
  if (state.mine?.mode === 'mirror') return 'mirror'
  if (state.connection === 'down') return 'away'
  if (state.mine || (state.status?.session && !['idle', 'error'].includes(state.status.state))) return 'remote'
  return 'ready'
}

/**
 * What is in the way. A display that has gone is no trouble to a picture of ours that is still up or on its way:
 * that has a connection of its own, and says so itself when it breaks.
 */
export const troubleOf = ({ trouble, gone, wish, mine }: State): ContrailError | null =>
  trouble ?? (wish || mine?.mode === 'mirror' ? null : gone)

/** Whether what is on the display was put there by this browser, from this page or another one. */
export const isOurs = (state: State): boolean =>
  state.mine !== null || (state.status?.session !== undefined && state.status.session.owner.id === state.myId)

/** A still picture: nothing to pause, to seek in or to hear. */
export const isPicture = (status: Status | null): boolean => status?.media?.mime?.startsWith('image/') ?? false

/** Someone else's running cast, as the person sees it on this page. */
export function theirs(state: State): { owner: string; sid: string } | null {
  const session = state.status?.session
  if (!session || isOurs(state) || ['idle', 'ended', 'error'].includes(state.status!.state)) return null
  return { owner: session.owner.name, sid: session.sid }
}

/** Ways to show something that work in this browser and on this display, the best one first. */
export function sourcesOf({ can, caps }: Pick<State, 'can' | 'caps'>): Source[] {
  const takes = (mode: string) => caps === null || caps.modes.includes(mode)
  const all: [Source, boolean][] = [
    ['screen', can.screen && takes('mirror')],
    ['file', takes('file')],
    ['camera', can.camera && takes('mirror')],
    ['link', takes('url')],
  ]
  return all.filter(([, works]) => works).map(([source]) => source)
}

/** Whether leaving the page would take something off the display. */
export const holdsThePicture = (state: State): boolean =>
  (state.showing !== null && state.showing.source !== 'link') || (state.wish?.content != null && state.wish.source !== 'link')
