import type { ContrailError, FailureReason } from './contrail/api.ts'
import { comeBack } from './format.ts'
import { isOurs, isPicture, sourcesOf, type Scene, type Source, type State } from './state.ts'

/** What a button under a message can do. */
export type Remedy =
  | 'retry'        // reach the display again
  | 'share_again'  // the same kind of thing as last time
  | 'share_other'  // back to the choice of what to share
  | 'type_code'
  | 'type_address'
  | 'pick_file'
  | 'start_over'   // forget the display, then type its code
  | 'open_app'
  | 'reload'
  | 'home'

export interface Message {
  readonly title: string
  readonly body: string
  readonly remedies: readonly { readonly do: Remedy; readonly label: string }[]
}

export interface Around {
  /** The display's name, if it has said it. */
  readonly display: string | null
  /** The site that codes belong to. */
  readonly relay: string
  /** Whether this device has a network at all. */
  readonly online: boolean
  readonly mac: boolean
  readonly now: Date
}

const TYPE_CODE = { do: 'type_code', label: 'Type the code' } as const
const TYPE_NEW_CODE = { do: 'type_code', label: 'Type the new code' } as const
const RETRY = { do: 'retry', label: 'Try again' } as const
const SHARE_AGAIN = { do: 'share_again', label: 'Try again' } as const
const SHARE_OTHER = { do: 'share_other', label: 'Show something else' } as const
const PLAY_LINK = { do: 'type_address', label: 'Play a link instead' } as const
const RELOAD = { do: 'reload', label: 'Reload the page' } as const
export const ANOTHER = { do: 'home', label: 'Use another display' } as const
/** About the code: nobody wants it over a film all the time. */
const CALLED_UP = 'While something is on, a key on the remote brings it up.'

/** What went wrong and what to do next. Every reason has its own words. */
export function explain(error: ContrailError, around: Around): Message {
  const tv = around.display ?? 'the display'
  const Tv = around.display ?? 'The display'
  const { details } = error
  const site = details.relay ?? around.relay

  const messages: Record<FailureReason, () => Message> = {
    bad_link: () => ({
      title: 'This link is not complete',
      body: 'Part of it is missing. Scan the QR code on the display again, or type the code next to it.',
      remedies: [TYPE_CODE],
    }),
    link_changed: () => ({
      title: `The code on ${tv} has changed`,
      body: 'It changes after each use, and every hour. Scan the new QR code, or type the new code.',
      remedies: [TYPE_NEW_CODE],
    }),
    bad_code: () => ({
      title: 'That code did not work',
      body: 'Look at the display again. The code may have changed since you read it.',
      remedies: [TYPE_CODE],
    }),
    code_unknown: () => ({
      title: `${site} does not know this code`,
      body: `It changes after each use, and every hour. Look again, and check that the display says ${site} next to it.`,
      remedies: [TYPE_CODE],
    }),
    too_many_codes: () => ({
      title: 'Too many wrong codes',
      body: `${Tv} takes typed codes again ${details.retryAfter ? comeBack(details.retryAfter, around.now) : 'in about 15 minutes'}. Scanning its QR code still works.`,
      remedies: [TYPE_CODE],
    }),
    needs_app: () => ({
      title: 'This display needs the Contrail app',
      body: 'It only talks to devices on its own network, and a web page cannot do that. Join the same Wi-Fi and open this link in the app.',
      remedies: [{ do: 'open_app', label: 'Open in the app' }],
    }),
    offline: () => ({
      title: `${Tv} is not online`,
      body: 'Check that it is switched on and has a network connection.',
      remedies: [RETRY, ANOTHER],
    }),
    no_connection: () => around.online
      ? {
          title: `No connection to ${site}`,
          body: 'Check your internet connection. Some work and guest networks block sites like this one.',
          remedies: [RETRY],
        }
      : {
          title: 'You are offline',
          body: 'Connect to the internet, then try again.',
          remedies: [RETRY],
        },
    relay_down: () => ({
      title: `${site} is out of order`,
      body: 'That is not on your side. Try again in a while.',
      remedies: [RETRY],
    }),
    relay_busy: () => ({
      title: `${site} is busy`,
      body: `Too many people on your network are connecting at once. Try again ${comeBack(details.retryAfter ?? 30, around.now)}.`,
      remedies: [RETRY],
    }),
    relay_refused: () => ({
      title: `${site} turned this page away`,
      body: 'Reloading usually helps. If it does not, tell whoever runs the site.',
      remedies: [RELOAD],
    }),
    timeout: () => ({
      title: `${Tv} did not answer`,
      body: 'It may be starting up or have a slow connection. Give it a moment.',
      remedies: [RETRY, ANOTHER],
    }),
    forgotten: () => ({
      title: `${Tv} does not know this browser`,
      body: around.display
        ? 'It was removed there, or the display was reset. Scan the QR code or type the code to get back in.'
        : 'Scan its QR code, or type the code next to it.',
      remedies: [TYPE_CODE],
    }),
    wrong_device: () => ({
      title: `This is not the display you used before`,
      body: `Something else answers in place of ${tv}, so nothing was shared. If the display was reset, start over with its new code.`,
      remedies: [{ do: 'start_over', label: 'Start over' }],
    }),
    crowded: () => ({
      title: `Too many people are using ${tv}`,
      body: 'Someone has to leave before you can join. Try again in a minute.',
      remedies: [RETRY],
    }),
    out_of_date: () => ({
      title: `This page and ${tv} do not match`,
      body: 'One of them is out of date. Reload the page first. If that does not help, the display needs an update.',
      remedies: [RELOAD],
    }),

    declined: () => ({
      title: `Someone said no on ${tv}`,
      body: `If that was a mistake, scan the new QR code. ${CALLED_UP}`,
      remedies: [TYPE_NEW_CODE],
    }),
    no_answer: () => ({
      title: `Nobody answered on ${tv}`,
      body: `The question goes away after a minute. Go to the display first, then scan the new QR code. ${CALLED_UP}`,
      remedies: [TYPE_NEW_CODE],
    }),
    not_allowed: () => ({
      title: `${Tv} does not take new visitors`,
      body: 'Ask whoever looks after it to let this browser in.',
      remedies: [ANOTHER],
    }),
    wrong_number: () => ({
      title: 'That is not the number',
      body: `Look at ${tv} again.`,
      remedies: [],
    }),
    too_many_numbers: () => ({
      title: 'Three wrong numbers',
      body: `Scan or type the new code to try again. ${CALLED_UP}`,
      remedies: [TYPE_NEW_CODE],
    }),
    code_replaced: () => ({
      title: `The code on ${tv} has changed`,
      body: 'It changes after each use, and every hour. Scan or type the new one.',
      remedies: [TYPE_NEW_CODE],
    }),
    visit_over: () => ({
      title: `Your visit to ${tv} is over`,
      body: 'It forgets visitors ten minutes after they last showed something. Scan the QR code or type the code to go on.',
      remedies: [TYPE_CODE],
    }),
    switched_off: () => ({
      title: `${Tv} was switched off`,
      body: 'Switch it on, then try again.',
      remedies: [RETRY, ANOTHER],
    }),

    busy: () => ({
      title: `${details.owner ?? 'Someone'} is showing something on ${tv}`,
      body: 'Yours can replace it.',
      remedies: [SHARE_AGAIN],
    }),
    not_supported: () => details.mode === 'url'
      ? { title: `${Tv} cannot play links`, body: 'It can show something else from here.', remedies: [SHARE_OTHER] }
      : details.mode === 'file'
        ? { title: `${Tv} cannot play files from a browser`, body: 'A link to a video or picture may work.', remedies: [PLAY_LINK] }
        : { title: `${Tv} cannot show a live picture`, body: 'It can play videos and pictures from a link.', remedies: [{ do: 'type_address', label: 'Play a link' }] },
    nothing_on: () => ({
      title: `Nothing is on ${tv} any more`,
      body: 'It ended just before you pressed.',
      remedies: [SHARE_OTHER],
    }),
    bad_address: () => ({
      title: 'That is not a web address',
      body: 'It has to look like https://example.org/film.mp4.',
      remedies: [{ do: 'type_address', label: 'Correct it' }],
    }),
    load_failed: () => ({
      title: `${Tv} could not open that`,
      body: 'The address may be wrong, or only work where you are signed in. Use one that leads straight to a video, a picture or music.',
      remedies: [{ do: 'type_address', label: 'Try another link' }, SHARE_OTHER],
    }),
    format: () => ({
      title: `${Tv} cannot play this format`,
      body: 'MP4 videos, MP3 music and JPEG or PNG pictures nearly always work.',
      remedies: [SHARE_OTHER],
    }),
    protected: () => ({
      title: 'This video is protected',
      body: 'Its makers do not let it leave their own apps, so it cannot be shown this way. Try their app on the TV itself.',
      remedies: [SHARE_OTHER],
    }),
    file_gone: () => ({
      title: 'The file could not be read any more',
      body: 'It may have been moved, renamed or deleted.',
      remedies: [{ do: 'pick_file', label: 'Choose a file' }],
    }),
    no_path: () => ({
      title: `This network keeps you and ${tv} apart`,
      body: 'Guest and office networks often do. Put both on the same home Wi-Fi or on a phone’s hotspot. Links play even so, because the display opens them itself.',
      remedies: [SHARE_AGAIN, PLAY_LINK],
    }),
    connection_lost: () => ({
      title: `The connection to ${tv} broke`,
      body: 'Nothing is being shared now. If it happens often, move closer to the Wi-Fi.',
      remedies: [{ do: 'share_again', label: 'Share again' }],
    }),

    insecure_page: () => ({
      title: 'This page cannot share your screen',
      body: 'Its address starts with http, and browsers only share a screen or camera from https pages. Files and links work.',
      remedies: [{ do: 'share_other', label: 'Show a file or a link' }],
    }),
    no_screen_capture: () => ({
      title: 'This browser cannot share the screen',
      body: 'It can show a photo, a video, the camera or a link instead.',
      remedies: [{ do: 'share_other', label: 'Choose one of those' }],
    }),
    cancelled: () => ({
      title: 'Nothing was shared',
      body: 'You closed the window before choosing.',
      remedies: [SHARE_AGAIN],
    }),
    screen_blocked_by_system: () => around.mac
      ? {
          title: 'Your Mac is blocking screen sharing',
          body: 'Open System Settings, then Privacy & Security, then Screen & System Audio Recording. Switch on this browser, quit it and open it again.',
          remedies: [SHARE_AGAIN],
        }
      : {
          title: 'Your computer is blocking screen sharing',
          body: 'Look for screen recording in its privacy settings and allow this browser. Then open the browser again.',
          remedies: [SHARE_AGAIN],
        },
    screen_blocked: () => details.remembered ? {
      title: 'Your browser remembers that you said no',
      // Firefox forgets it when a person reloads, and not when the page does.
      body: 'It does not ask again on this page. Reload the page with the browser’s own button, or press the crossed-out sign next to the address.',
      remedies: [SHARE_AGAIN, SHARE_OTHER],
    } : {
      title: 'This browser may not share the screen',
      body: 'It is switched off in the browser’s settings, or by your organisation. Another browser may work.',
      remedies: [SHARE_AGAIN, SHARE_OTHER],
    },
    screen_failed: () => ({
      title: 'The browser could not start sharing',
      body: 'Try once more, or choose another window or tab.',
      remedies: [SHARE_AGAIN, SHARE_OTHER],
    }),
    camera_blocked: () => ({
      title: 'The camera is blocked',
      body: 'Allow it for this page. The setting is next to the address at the top or bottom of the browser.',
      remedies: [SHARE_AGAIN, SHARE_OTHER],
    }),
    camera_missing: () => ({
      title: 'There is no camera here',
      body: 'Connect one and try again, or show something else.',
      remedies: [SHARE_OTHER],
    }),
    camera_in_use: () => ({
      title: 'Another app is using the camera',
      body: 'Close that app, then try again.',
      remedies: [SHARE_AGAIN, SHARE_OTHER],
    }),
    network_blocked: () => ({
      title: `This browser may not reach ${tv}`,
      body: 'Allow this page to use devices on your network. The setting is next to the address at the top of the browser.',
      remedies: [SHARE_AGAIN],
    }),
    browser_too_old: () => ({
      title: 'This browser cannot reach a display',
      body: 'It is out of date, or live connections are switched off in it, as some privacy settings and add-ons do. Update it or switch them back on, or open this page in another browser.',
      remedies: [RELOAD],
    }),
    page_broken: () => ({
      title: 'Part of this page did not load',
      body: 'Check your internet connection and reload it.',
      remedies: [RELOAD],
    }),
    unexpected: () => ({
      title: `Something went wrong with ${tv}`,
      body: 'Try again. If it keeps happening, switch the display off and on.',
      remedies: [RETRY],
    }),
  }
  return messages[error.reason]()
}

/** The heading of a page and the sentence under it. */
export function heading(scene: Scene, state: State): { title: string; body: string } {
  const tv = state.device?.name ?? 'the display'
  const Tv = state.device?.name ?? 'The display'
  switch (scene) {
    case 'code':
      // The landing page's own words, so that its line and this one are one line.
      return state.checkingCode
        ? { title: 'Finding the display', body: aMoment(state) }
        : { title: 'Enter the code on your display', body: `It looks like K7\u00a04M9X. The display shows it next to ${state.relay}.` }
    case 'ready':
      return state.found
        ? { title: `Share to ${state.device?.name ?? 'this display'}`, body: 'Nothing is shown until you choose something.' }
        : { title: `Finding ${tv}`, body: aMoment(state) }
    case 'choosing':
      return state.wish?.source === 'camera'
        ? { title: 'Allow the camera', body: 'Your browser is asking.' }
        : { title: 'Choose what to share', body: `${state.can.tab ? 'A screen, a window or a tab' : 'A screen or a window'}. Your browser is asking.` }
    case 'address':
      return { title: `Play a link on ${tv}`, body: 'One that leads straight to a video, a picture or music, such as an address ending in .mp4. Pages with a video in them do not work.' }
    case 'queue':
      return { title: `Waiting for ${tv}`, body: 'It asks about one person at a time. Yours comes up by itself.' }
    case 'approve':
      return { title: `Say yes on ${tv}`, body: `It is asking about ${state.me}. Use its remote or touch the screen.${meanwhile(state)}` }
    case 'number':
      return { title: `Type the number ${tv} shows`, body: `Two digits, for ${state.me}.${meanwhile(state)}` }
    case 'replace':
      return { title: `${state.replace!.owner} is showing something on ${tv}. Replace it?`, body: '' }
    case 'sending':
      return { title: state.approval?.state === 'accepted' ? `Putting it on ${tv}` : `Asking ${tv}`, body: 'This takes a moment.' }
    case 'away':
      return dropped(tv)
    case 'mirror':
      return mirrorHeading(state, tv, Tv)
    case 'remote':
      return remoteHeading(state, tv)
    case 'trouble':
      return { title: '', body: '' }
  }
}

const aMoment = ({ slow }: State): string => slow ? 'It does not answer yet. Check that it is switched on.' : 'This takes a moment.'

const dropped = (tv: string) => ({ title: `The connection to ${tv} dropped`, body: 'Getting it back. This takes a moment.' })

function meanwhile({ wish }: State): string {
  if (!wish?.content) return ''
  const what = { screen: 'Your screen', camera: 'Your camera', file: 'Your file', link: 'Your link' }[wish.source]
  return ` ${what} comes up right after.`
}

function mirrorHeading(state: State, tv: string, Tv: string): { title: string; body: string } {
  if (state.connection === 'down') return dropped(tv)
  if (state.mine?.held) return { title: `Paused on ${tv}`, body: 'It keeps the last picture. Nobody sees what you do now.' }
  const showing = state.showing
  if (showing?.source === 'camera') return { title: `${Tv} shows your camera`, body: 'Keep this page open.' }
  const surface = showing?.source === 'screen' ? showing.capture.surface : 'unknown'
  const what = { monitor: 'Your screen', window: 'Your window', browser: 'Your tab', camera: 'Your camera', unknown: 'Your screen' }[surface]
  return { title: `${what} is on ${tv}`, body: 'Keep this page open. You can use other windows.' }
}

function remoteHeading(state: State, tv: string): { title: string; body: string } {
  const { status } = state
  const owner = status?.session?.owner.name
  if (!isOurs(state)) {
    return {
      title: `${owner} is showing something on ${tv}`,
      body: status?.session?.mode === 'mirror' ? '' : 'You can control it from here too.',
    }
  }
  const title = {
    idle: `Loading on ${tv}`,
    connecting: `Loading on ${tv}`,
    loading: `Loading on ${tv}`,
    buffering: `Loading on ${tv}`,
    playing: isPicture(status) ? `Showing on ${tv}` : `Playing on ${tv}`,
    paused: `Paused on ${tv}`,
    ended: `Finished on ${tv}`,
    error: `Stopped on ${tv}`,
  }[status?.state ?? 'loading'] ?? `Loading on ${tv}`
  const fromHere = state.mine?.mode === 'file' || status?.session?.mode === 'file'
  return { title, body: fromHere ? 'Keep this page open. The file comes from here.' : 'You can close this page. It goes on without it.' }
}

/** Why the big button is not "Share this screen", or `null` when it is. */
export function whyNoScreen(state: State): string | null {
  if (sourcesOf(state).includes('screen')) return null
  if (state.caps && !state.caps.modes.includes('mirror')) return `${state.device?.name ?? 'This display'} cannot show a live screen, only videos, pictures and music.`
  if (!state.can.secure) return 'Browsers only share a screen or camera from https pages, and the address of this one starts with http.'
  return 'This browser does not let a page share the screen. No phone browser does.'
}

/** Short facts for while a mirror runs, before anybody wonders. */
export function mirrorHints(state: State): string[] {
  if (state.showing?.source !== 'screen') return []
  const hints = ['Netflix, Disney+ and other protected video stays black.']
  if (!state.showing.capture.stream.getAudioTracks().length) {
    hints.push(state.can.tab
      ? 'Sound stays on this computer. To send it too, share a tab and switch on its sound.'
      : 'Sound stays on this computer. A file or a link brings its own, and so does a tab from Chrome or Edge.')
  }
  return hints
}

/** What covers the cast, when something does. */
export function coveredBy(state: State): string | null {
  const tv = state.device?.name ?? 'The display'
  // While the connection is down nobody knows, and the heading says that it is.
  if (!state.status?.hidden || state.connection === 'down') return null
  if (state.status.hidden === 'display_off') return `${tv} seems to be switched off.`
  return `${tv} is showing something else for a moment. This comes back by itself.`
}

export const SOURCES: Readonly<Record<Source, { big: string; small: string }>> = {
  screen: { big: 'Share this screen', small: 'Screen' },
  file: { big: 'Show a photo or video', small: 'File' },
  camera: { big: 'Show the camera', small: 'Camera' },
  link: { big: 'Play a link', small: 'Link' },
}

/** A small button in full, to a screen reader. It begins with the word that is seen, which is what people say to press it. */
export const inFull = (source: Source): string => `${SOURCES[source].small}: ${SOURCES[source].big.replace(/^./, first => first.toLowerCase())}`

/** Names come from other people's devices: plain text, without characters that change the text around them. */
export const plainName = (name: string): string => name.replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '').trim()
