/** Every sentence of the extension. What can go wrong is said in the words of the button, except where those speak of a page. */
import { ContrailError, type FailureReason } from '@contrail/sdk'
import { plainSite } from '@contrail/sdk/src/error.ts'
import { explain as elsewhere } from '@contrail/sdk/src/button/troubles.ts'
import { whereCode, type Message } from '@contrail/sdk/src/button/words.ts'
import type { Shown, Trouble, What } from './shown.ts'

export type Source = 'tab' | 'screen' | 'video' | 'link'

export const SOURCES: Readonly<Record<Source, { tab: string; title: string }>> = {
  tab: { tab: 'This tab', title: 'Send this tab to' },
  screen: { tab: 'Screen', title: 'Send your screen to' },
  video: { tab: 'Video', title: 'Send this video to' },
  link: { tab: 'Link', title: 'Send this link to' },
}

/** `title`: of the video or the link that is about to go there. */
export const CODE = {
  title: 'Enter the code on your display',
  body: (site: string, source: Source, title: string) =>
    `${whereCode(site)}${source === 'screen' ? ' You choose a window or your screen after that.' : title && ` “${short(title)}” comes up right after.`}`,
}
const short = (title: string): string => (title.length > 60 ? `${title.slice(0, 58).replace(/\s+\S*$/, '')}…` : title)

/** What stands on the picture of the display before anything is sent. */
export const COMING = { screen: 'You choose a window or your whole screen next' }

export const ALLOW: Message = {
  title: 'Your browser asks once',
  body: 'It wants to know whether Contrail may “read and change all your data on all websites”. Contrail only takes the picture and sound of a tab that you send. Allow it, then click the icon again.',
  again: 'Go on',
}

/** Why this one cannot be sent, and what can. */
export const NOT_THIS_TAB: Message = { title: 'This tab cannot be sent', body: 'The browser keeps its own pages, and those of its shop, to itself.', again: 'Send a window instead' }
export const PIECES: Message = { title: 'This video only plays here', body: 'The page puts it together by itself, so it has no address that a display could open. The whole tab can be sent instead.', again: 'Send this tab' }
export const PROTECTED: Message = { title: 'This video is protected', body: 'Its makers do not let it leave their own apps, and it stays black on any display. Try their app on the TV itself.' }
/** For whoever sends the tab anyway. */
export const STAYS_BLACK = 'The video on this page is protected and stays black on a display.'

/** What went wrong and what to do next. */
export function explain({ reason, details }: Trouble, name: string | null, site: string, isTab: boolean): Message {
  const tv = name ?? 'the display'
  const ours: Partial<Record<FailureReason, Message>> = {
    relay_refused: { title: `${plainSite(site)} turned this browser away`, body: 'Try again in a while. If it does not help, tell whoever runs the site.', again: 'Try again' },
    out_of_date: { title: `Contrail and ${tv} do not match`, body: 'One of them is out of date. Your browser updates this extension by itself. If that does not help, the display needs an update.' },
    network_blocked: { title: `This browser may not reach ${tv}`, body: 'Allow it to use devices on your network, in the settings of the browser or of your computer.', again: 'Try again' },
    not_supported: details.mode === 'mirror'
      ? { title: `${name ?? 'The display'} cannot show a live picture`, body: 'It can play videos from a link. Right-click one, and send that.' }
      : { title: `${name ?? 'The display'} cannot play links`, body: 'It can show the whole tab instead.' },
    no_path: { title: `This network keeps you and ${tv} apart`, body: 'Guest and office networks often do. Put both on the same home Wi-Fi or on a phone’s hotspot. Links play even so, because the display opens them itself.', again: 'Try again' },
    connection_lost: { title: `The connection to ${tv} broke`, body: 'Nothing is being sent now. If it happens often, move closer to the Wi-Fi.', again: 'Send it again' },
    screen_blocked: isTab
      ? { title: 'The browser did not hand over this tab', body: 'It may have gone to another page since. Open Contrail again on the tab that you want to send.' }
      : details.remembered
        ? { title: 'Your browser remembers that you said no', body: 'It does not ask again in this window. Close it, then start again.' }
        : { title: 'This browser may not share the screen', body: 'It is switched off in its settings, or by your organisation. A tab may still work.' },
    screen_blocked_by_system: { title: 'Your computer is blocking screen sharing', body: 'Look for screen recording in its privacy settings and allow this browser. Then open the browser again.' },
    screen_failed: { title: 'The browser could not start sharing', body: 'Try once more, or choose another window.', again: 'Try again' },
    browser_too_old: { title: 'This browser cannot do that', body: 'It is too old, or one of its privacy settings is in the way. A link, or a video with an address of its own, may still work.' },
    page_broken: { title: 'Part of Contrail did not start', body: 'Close your browser and open it again. If it goes on, install Contrail again.', again: 'Try again' },
    bad_address: { title: 'This is not a web address', body: 'Only links that start with http can be opened by a display.' },
    load_failed: { title: `${name ?? 'The display'} could not open that`, body: 'The address may only work on this computer, or where you are signed in. The whole tab can be sent instead.' },
    protected: PROTECTED,
  }
  return ours[reason] ?? elsewhere(new ContrailError(reason, details), name, site)
}

const isPicture = ({ status }: Shown): boolean => status?.media?.mime?.startsWith('image/') ?? false

/** The heading and the sentence under it, once a display has been picked. `here`: this is the window that has to stay open. */
export function heading(shown: Shown, here = false): Message {
  const { scene, what, me, inside } = shown
  const tv = shown.device?.name ?? 'the display'
  switch (scene) {
    case 'connecting': return { title: inside ? `Putting it on ${tv}` : `Finding ${tv}`, body: 'This takes a moment.' }
    case 'queue': return { title: `Waiting for ${tv}`, body: 'It asks about one person at a time. Yours comes up by itself.' }
    case 'approve': return { title: `Say yes on ${tv}`, body: `It is asking about ${me}. Use its remote or touch the screen.` }
    case 'number': return { title: `Type the number ${tv} shows`, body: `Two digits, for ${me}.` }
    case 'choosing': return { title: 'Choose what to share', body: 'A screen or a window. Your browser is asking.' }
    case 'choose': return { title: `Now choose what goes on ${tv}`, body: 'Your browser asks which window or screen.' }
    case 'replace': return { title: `${shown.replace!.owner} is showing something on ${tv}. Replace it?`, body: '' }
    case 'trouble': return explain(shown.error!, shown.device?.name ?? null, shown.site, what?.kind === 'tab')
    case 'remote': return shown.live ? sending(shown, tv, here) : playing(shown, tv)
    case 'pick': return { title: '', body: '' }
  }
}

function sending({ live }: Shown, tv: string, here: boolean): Message {
  if (live!.held) return { title: `Paused on ${tv}`, body: 'It keeps the last picture. Nobody sees what you do now.' }
  const what = { tab: 'Your tab', window: 'Your window', monitor: 'Your screen', unknown: 'Your screen' }[live!.surface]
  return { title: `${what} is on ${tv}`, body: live!.inWindow ? `Leave ${here ? 'this window' : 'the window of Contrail'} open. You can minimise it.` : live!.surface === 'tab' ? 'It goes on while you use other tabs.' : '' }
}

function playing(shown: Shown, tv: string): Message {
  const title = { playing: isPicture(shown) ? `Showing on ${tv}` : `Playing on ${tv}`, paused: `Paused on ${tv}`, ended: `Finished on ${tv}` }[shown.status?.state as 'playing'] ?? `Loading on ${tv}`
  return { title, body: 'You can close the page, and the browser too.' }
}

/** What covers the cast, when something does, and otherwise what has just happened. */
export function covered({ connection, device, status, note }: Shown): string {
  const tv = device?.name ?? 'The display'
  if (connection === 'down') return `The connection to ${tv} dropped. Getting it back.`
  if (status?.hidden === 'display_off') return `${tv} seems to be switched off.`
  if (status?.hidden) return `${tv} is showing something else for a moment. This comes back by itself.`
  return note ?? ''
}

/** What the picture of the display says. */
export function caption({ scene, what, status, live }: Shown): string {
  if (scene === 'remote' && live) return live.surface === 'monitor' ? 'Your whole screen' : ''
  if (scene === 'remote' || scene === 'connecting') return status?.media?.title ?? titleOf(what)
  return ''
}

export const titleOf = (what: What | null): string => (what?.kind === 'media' ? what.title : '')
