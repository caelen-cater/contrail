import { comeBack } from '../../../web/src/format.ts'
import type { Failure, Note, Playing, Reason, Receiving, Scene, Source, View } from './bridge.ts'

/** Few things are different there, and what to do about a problem is one of them. */
const WINDOWS = navigator.userAgent.includes('Windows')

/** What a button under a message can do. */
export type Remedy = 'retry' | 'again' | 'else' | 'home' | 'address' | 'file' | 'start_over'

export interface Message {
  readonly title: string
  readonly body: string
  readonly remedies: readonly { readonly do: Remedy; readonly label: string }[]
}

export interface Around {
  /** The display's name, if it has said it. */
  readonly display: string | null
  /** The site that codes belong to. */
  readonly site: string
  readonly now: Date
}

const TYPE_CODE = { do: 'home', label: 'Type the code' } as const
const TYPE_NEW_CODE = { do: 'home', label: 'Type the new code' } as const
const RETRY = { do: 'retry', label: 'Try again' } as const
const AGAIN = { do: 'again', label: 'Try again' } as const
const OTHER_LINK = { do: 'address', label: 'Try another link' } as const
const ELSE = { do: 'else', label: 'Show something else' } as const
const PLAY_LINK = { do: 'address', label: 'Play a link instead' } as const
const CALLED_UP = 'While something is on, a key on the remote brings it up.'

/** What went wrong and what to do next. Every reason has its own words. */
export function explain(failure: Failure, around: Around): Message {
  const tv = around.display ?? 'the display'
  const Tv = around.display ?? 'The display'
  const site = failure.site ?? around.site

  const messages: Record<Reason, () => Message> = {
    bad_link: () => ({
      title: 'This link is not complete',
      body: 'Part of it is missing. Copy the whole link, or type the code that the display shows.',
      remedies: [TYPE_CODE],
    }),
    link_changed: () => ({
      title: `The code on ${tv} has changed`,
      body: 'It changes after each use, and every hour. Type the one it shows now.',
      remedies: [TYPE_NEW_CODE],
    }),
    bad_code: () => ({
      title: 'That code did not work',
      body: 'Look at the display again. The code may have changed since you read it.',
      remedies: [TYPE_CODE],
    }),
    code_unknown: () => ({
      title: `${site} does not know this code`,
      body: `It changes after each use, and every hour. Look again, and check that the display says ${site} next to it. If it says something else, change the site in the settings.`,
      remedies: [TYPE_CODE],
    }),
    too_many_codes: () => ({
      title: 'Too many wrong codes',
      body: `${Tv} takes typed codes again ${failure.retryAfter ? comeBack(failure.retryAfter, around.now) : 'in about 15 minutes'}. Its QR code still works.`,
      remedies: [TYPE_CODE],
    }),
    offline: () => ({
      title: `${Tv} is not online`,
      body: 'Check that it is switched on and has a network connection.',
      remedies: [RETRY],
    }),
    no_connection: () => ({
      title: `No connection to ${site}`,
      body: 'Check your internet connection. Some work and guest networks block sites like this one.',
      remedies: [RETRY],
    }),
    relay_down: () => ({
      title: `${site} is out of order`,
      body: 'That is not on your side. Try again in a while.',
      remedies: [RETRY],
    }),
    relay_busy: () => ({
      title: `${site} is busy`,
      body: `Too many people on your network are connecting at once. Try again ${comeBack(failure.retryAfter ?? 30, around.now)}.`,
      remedies: [RETRY],
    }),
    timeout: () => ({
      title: `${Tv} did not answer`,
      body: 'It may be starting up or have a slow connection. Give it a moment.',
      remedies: [RETRY],
    }),
    forgotten: () => ({
      title: `${Tv} does not know this computer`,
      body: 'It was removed there, or the display was reset. Type its code to get back in.',
      remedies: [TYPE_CODE],
    }),
    wrong_device: () => ({
      title: 'This is not the display you used before',
      body: `Something else answers in place of ${tv}, so nothing was shared. If the display was reset, start over with its new code.`,
      remedies: [{ do: 'start_over', label: 'Start over' }],
    }),
    crowded: () => ({
      title: `Too many people are using ${tv}`,
      body: 'Someone has to leave before you can join. Try again in a minute.',
      remedies: [RETRY],
    }),
    out_of_date: () => ({
      title: `This app and ${tv} do not match`,
      body: 'One of them is out of date. Update both, then try again.',
      remedies: [RETRY],
    }),

    declined: () => ({
      title: `Someone said no on ${tv}`,
      body: `If that was a mistake, type the new code. ${CALLED_UP}`,
      remedies: [TYPE_NEW_CODE],
    }),
    no_answer: () => ({
      title: `Nobody answered on ${tv}`,
      body: `The question goes away after a minute. Go to the display first, then type the new code. ${CALLED_UP}`,
      remedies: [TYPE_NEW_CODE],
    }),
    not_allowed: () => ({
      title: `${Tv} does not take new visitors`,
      body: 'Ask whoever looks after it to let this computer in.',
      remedies: [{ do: 'home', label: 'Use another display' }],
    }),
    too_many_numbers: () => ({
      title: 'Three wrong numbers',
      body: `Type the new code to try again. ${CALLED_UP}`,
      remedies: [TYPE_NEW_CODE],
    }),
    code_replaced: () => ({
      title: `The code on ${tv} has changed`,
      body: 'It changes after each use, and every hour. Type the new one.',
      remedies: [TYPE_NEW_CODE],
    }),
    visit_over: () => ({
      title: `Your visit to ${tv} is over`,
      body: 'It forgets visitors ten minutes after they last showed something. Type the code to go on.',
      remedies: [TYPE_CODE],
    }),
    switched_off: () => ({
      title: `${Tv} was switched off`,
      body: 'Switch it on, then try again.',
      remedies: [RETRY],
    }),

    busy: () => ({
      title: `Someone is showing something on ${tv}`,
      body: 'Yours can replace it.',
      remedies: [AGAIN],
    }),
    not_supported: () => failure.mode === 'url'
      ? { title: `${Tv} cannot play links`, body: 'It can show something else from here.', remedies: [ELSE] }
      : failure.mode === 'file'
        ? { title: `${Tv} cannot play files from here`, body: 'A link to a video or picture may work.', remedies: [PLAY_LINK] }
        : { title: `${Tv} cannot show a live picture`, body: 'It can play videos and pictures from a link.', remedies: [{ do: 'address', label: 'Play a link' }] },
    nothing_on: () => ({
      title: `Nothing is on ${tv} any more`,
      body: 'It ended just before you pressed.',
      remedies: [ELSE],
    }),
    load_failed: () => ({
      title: `${Tv} could not open that`,
      body: 'The address may be wrong, or only work where you are signed in. Use one that leads straight to a video, a picture or music.',
      remedies: [OTHER_LINK, ELSE],
    }),
    format: () => ({
      title: `${Tv} cannot play this format`,
      body: 'MP4 videos, MP3 music and JPEG or PNG pictures nearly always work.',
      remedies: failure.mode === 'url' ? [OTHER_LINK, ELSE] : [ELSE],
    }),
    protected: () => ({
      title: 'This video is protected',
      body: 'Its makers do not let it leave their own apps, so it cannot be shown this way. Try their app on the TV itself.',
      remedies: [ELSE],
    }),
    file_gone: () => ({
      title: 'The file could not be read any more',
      body: 'It may have been moved, renamed or deleted.',
      remedies: [{ do: 'file', label: 'Choose a file' }],
    }),
    no_path: () => ({
      title: `This network keeps you and ${tv} apart`,
      body: 'Guest and office networks often do. Put both on the same home Wi-Fi or on a phone’s hotspot. Links play even so, because the display opens them itself.',
      remedies: [AGAIN, PLAY_LINK],
    }),
    connection_lost: () => ({
      title: `The connection to ${tv} broke`,
      body: 'Nothing is being shared now. If it happens often, move closer to the Wi-Fi.',
      remedies: [{ do: 'again', label: 'Share again' }],
    }),

    cancelled: () => ({
      title: 'Nothing was shared',
      body: 'You closed the window before choosing.',
      remedies: [AGAIN],
    }),
    no_screen_capture: () => ({
      title: WINDOWS ? 'This computer cannot share its screen' : 'This desktop does not let apps see the screen',
      body: WINDOWS
        ? 'A part of Contrail is missing. Install it again. Files and links work without it.'
        : 'It is missing the part that asks what to share. Install xdg-desktop-portal for your desktop, sign out and in again. Files and links work without it.',
      remedies: [{ do: 'else', label: 'Show a file or a link' }],
    }),
    screen_failed: () => ({
      title: 'The screen could not be shared',
      body: 'Try once more, or choose another screen or window.',
      remedies: [AGAIN, ELSE],
    }),
    window_closed: () => ({
      title: 'That window is closed',
      body: 'Open it again, or share something else.',
      remedies: [AGAIN, ELSE],
    }),
    no_encoder: () => ({
      title: 'This computer cannot make the video',
      body: `It has nothing to turn the screen into H.264. ${WINDOWS ? 'Install Contrail again' : 'Install the OpenH264 plugin for GStreamer'}. Files and links work without it.`,
      remedies: [{ do: 'else', label: 'Show a file or a link' }],
    }),
    unexpected: () => ({
      title: `Something went wrong with ${tv}`,
      body: 'Try again. If it keeps happening, switch the display off and on.',
      remedies: [RETRY],
    }),
  }
  return messages[failure.reason]()
}

/** What a code looks like, and where on the display it is. */
const whereCode = (site: string): string => `It looks like K7\u00a04M9X. The display shows it next to ${site}.`

/** What is on its way, where a sentence starts with it. */
const YOURS: Readonly<Record<Source, string>> = {
  screen: 'Your screen', window: 'Your window', region: 'Part of your screen', file: 'Your file', link: 'Your link',
}

/** The heading of a page and the sentence under it. */
export function heading(scene: Scene, view: View): { title: string; body: string } {
  const tv = view.display?.name ?? 'the display'
  const wish = view.wish
  switch (scene) {
    case 'home':
      if (wish) return { title: `Where should ${wish.name ?? YOURS[wish.source].toLowerCase()} go?`, body: view.displays.length ? '' : `Enter the code on your display. ${whereCode(view.site)}` }
      return view.displays.length
        ? { title: view.displays.some(({ known }) => known) ? 'Your displays' : 'Displays on this network', body: '' }
        : { title: 'Enter the code on your display', body: whereCode(view.site) }
    case 'several':
      return { title: 'Which one is it?', body: 'More than one display shows a code like that.' }
    case 'ready':
      return {
        title: `Share to ${view.display?.name ?? 'this display'}`,
        body: view.found ? 'Nothing is shown until you choose something.' : 'Connecting.',
      }
    case 'choosing':
      return { title: 'Choose what to share', body: 'Your desktop is asking.' }
    case 'picking':
      return view.choices.some(({ surface }) => surface === 'window')
        ? { title: 'Which window?', body: 'The display shows it and nothing around it.' }
        : { title: 'Which screen?', body: view.choices.length ? '' : 'None was found.' }
    case 'region':
      return { title: 'Draw a rectangle', body: 'Only what is inside it goes to the display.' }
    case 'queue':
      return { title: `Waiting for ${tv}`, body: 'It asks about one person at a time. Yours comes up by itself.' }
    case 'approve':
      return { title: `Say yes on ${tv}`, body: `It is asking about ${view.me}. Use its remote or touch the screen.${meanwhile(view)}` }
    case 'number':
      return { title: `Type the number ${tv} shows`, body: `Two digits, for ${view.me}.${meanwhile(view)}` }
    case 'replace':
      return { title: `${view.replace || 'Someone'} is showing something on ${tv}. Replace it?`, body: '' }
    case 'sending':
      return { title: view.found ? `Putting it on ${tv}` : `Finding ${tv}`, body: 'This takes a moment.' }
    case 'mirror':
      return mirrorHeading(view, tv)
    case 'remote':
      return view.connected ? remoteHeading(view, tv) : { title: `The connection to ${tv} dropped`, body: 'Getting it back. This takes a moment.' }
    case 'trouble':
      return { title: '', body: '' }
  }
}

const meanwhile = ({ wish }: View): string => (wish ? ` ${YOURS[wish.source]} comes up right after.` : '')

function mirrorHeading({ showing, wish }: View, tv: string): { title: string; body: string } {
  if (showing?.held) return { title: `Paused on ${tv}`, body: 'It keeps the last picture. Nobody sees what you do now.' }
  const what = YOURS[showing?.source ?? wish?.source ?? 'screen']
  return { title: `${what} is on ${tv}`, body: 'You can close this window. It goes on until you stop it.' }
}

function remoteHeading({ playing }: View, tv: string): { title: string; body: string } {
  if (!playing?.ours) {
    return {
      title: `${playing?.owner ?? 'Someone'} is showing something on ${tv}`,
      body: playing?.mode === 'mirror' ? '' : 'You can control it from here too.',
    }
  }
  const title: Partial<Record<Playing['state'], string>> = {
    playing: isPicture(playing) ? `Showing on ${tv}` : `Playing on ${tv}`,
    paused: `Paused on ${tv}`,
    ended: `Finished on ${tv}`,
    error: `Stopped on ${tv}`,
  }
  return { title: title[playing.state] ?? `Loading on ${tv}`, body: '' }
}

/** A still picture: nothing to pause, to seek in or to hear. */
export const isPicture = (playing: Playing | null): boolean => playing?.mime?.startsWith('image/') ?? false

/** Where a file or a link comes from while it plays, since that says what has to stay on. */
export function origin({ playing, showing }: View): string {
  if (!playing?.ours) return ''
  return showing?.source === 'file' ? 'The file comes from here, so this computer has to stay on.' : 'It goes on without this computer.'
}

/** Short facts for while a mirror runs, before anybody wonders. */
export function mirrorHints({ showing }: View): string[] {
  if (!showing) return []
  const hints = ['Netflix, Disney+ and other protected video stays black.']
  if (showing.sound) hints.unshift('The sound of this computer plays there too.')
  return hints
}

/** What covers the cast, when something does. */
export function coveredBy({ display, connected, playing, scene }: View): string | null {
  const tv = display?.name ?? 'The display'
  // The heading of the remote control says so itself. A screen that is shared has a connection of its own.
  if (!connected) return scene === 'remote' ? null : `The connection to ${tv} dropped. Getting it back.`
  if (!playing?.hidden) return null
  if (playing.hidden === 'display_off') return `${tv} seems to be switched off.`
  return `${tv} is showing something else for a moment. This comes back by itself.`
}

export function noteFor(note: Note, tv: string | null): string {
  const Tv = tv ?? 'The display'
  const notes: Record<Note, string> = {
    replaced: 'Something else took the place of what you were showing.',
    stopped: 'Someone else stopped it.',
    stopped_there: `Someone stopped it on ${tv ?? 'the display'}.`,
    timed_out: `${Tv} stopped it after an hour without a change.`,
    not_possible: `${Tv} cannot do that with what is on now.`,
    no_reaction: `${Tv} did not react. Try again.`,
  }
  return notes[note]
}

export const SOURCES: Readonly<Record<Source, { big: string; small: string }>> = {
  screen: { big: 'Share this screen', small: 'Screen' },
  window: { big: 'Share a window', small: 'Window' },
  region: { big: 'Share part of the screen', small: 'Part' },
  file: { big: 'Show a file', small: 'File' },
  link: { big: 'Play a link', small: 'Link' },
}

export function receivingHeading({ state, missing, failed, by, showing }: Receiving): { title: string; body: string } {
  if (missing) return { title: 'This computer cannot be a display', body: `The part that does it is not installed. ${WINDOWS ? 'Install Contrail again.' : 'It is in the package contrail-receiver.'}` }
  if (state === 'on' && by && showing === 'cast') return { title: `${by} is showing something here`, body: '' }
  if (state === 'on') return { title: 'This computer is a display', body: 'It takes what others share until you stop it. F11 gives you the rest of your screen back.' }
  if (state === 'starting') return { title: 'Opening the home screen', body: 'This takes a moment.' }
  if (failed) return { title: 'The home screen did not open', body: `Something it needs is missing on this computer. Start contrail-receiver in a terminal${WINDOWS ? ', from the folder of Contrail,' : ''} to see what it is.` }
  return { title: 'Use this computer as a display', body: 'It fills the screen with a sky and a code. Anyone who types the code can ask to share something here.' }
}
