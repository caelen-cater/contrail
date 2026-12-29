/**
 * What went wrong and what to do next, in the words of the web sender. A file of its own, because it is
 * a third of all words, and nobody needs them before the panel has been opened.
 */
import { plainSite, type ContrailError, type FailureReason } from '../error.ts'
import type { Message } from './words.ts'

const ofSeconds = (seconds: number): string => {
  const [n, one] = seconds < 60 ? [Math.max(1, Math.ceil(seconds)), 'second'] : [Math.ceil(seconds / 60), 'minute']
  return `${n} ${one}${n === 1 ? '' : 's'}`
}

const RETRY = 'Try again'
const CODE = 'Type the new code'
const CALLED_UP = 'While something is on, a key on the remote brings it up.'

/** `tv` is the name of the display, if it has said it, and `site` where its codes are looked up. */
export function explain({ reason, details }: ContrailError, name: string | null, site: string): Message {
  const tv = name ?? 'the display'
  const Tv = name ?? 'The display'
  const host = plainSite(details.relay ?? site)
  const say = (title: string, body: string, again?: string): Message => ({ title, body, ...(again && { again }) })
  const notSetUp = () => say('This page is not set up to send anything', 'That is not on your side, and trying again does not help. Tell whoever looks after the page.')
  const reasons: Partial<Record<FailureReason, () => Message>> = {
    bad_link: () => say('This link is not complete', 'Part of it is missing. Type the code next to it instead.', 'Type the code'),
    link_changed: () => say(`The code on ${tv} has changed`, 'It changes after each use, and every hour. Type the new one.', CODE),
    bad_code: () => say('That code did not work', 'Look at the display again. The code may have changed since you read it.', CODE),
    code_unknown: () => say(`${host} does not know this code`, `It changes after each use, and every hour. Look again, and check that the display says ${host} next to it.`, CODE),
    too_many_codes: () => say('Too many wrong codes', `${Tv} takes typed codes again in ${details.retryAfter ? ofSeconds(details.retryAfter) : 'about 15 minutes'}.`, RETRY),
    offline: () => say(`${Tv} is not online`, 'Check that it is switched on and has a network connection.', RETRY),
    no_connection: () => navigator.onLine
      ? say(`No connection to ${host}`, 'Check your internet connection. Some work and guest networks block sites like this one.', RETRY)
      : say('You are offline', 'Connect to the internet, then try again.', RETRY),
    relay_down: () => say(`${host} is out of order`, 'That is not on your side. Try again in a while.', RETRY),
    relay_busy: () => say(`${host} is busy`, `Too many people on your network are connecting at once. Try again in ${ofSeconds(details.retryAfter ?? 30)}.`, RETRY),
    relay_refused: () => say(`${host} turned this page away`, 'Reloading usually helps. If it does not, tell whoever runs the site.'),
    timeout: () => say(`${Tv} did not answer`, 'It may be starting up or have a slow connection. Give it a moment.', RETRY),
    forgotten: () => say(`${Tv} does not know this browser`, name ? 'It was removed there, or the display was reset. Type the code to get back in.' : 'Type the code that it shows.', 'Type the code'),
    wrong_device: () => say('This is not the display you used before', `Something else answers in place of ${tv}, so nothing was sent. If the display was reset, type its new code.`, CODE),
    crowded: () => say(`Too many people are using ${tv}`, 'Someone has to leave before you can join. Try again in a minute.', RETRY),
    out_of_date: () => say(`This page and ${tv} do not match`, 'One of them is out of date. Reload the page first. If that does not help, the display needs an update.'),
    declined: () => say(`Someone said no on ${tv}`, `If that was a mistake, type the new code. ${CALLED_UP}`, CODE),
    no_answer: () => say(`Nobody answered on ${tv}`, `The question goes away after a minute. Go to the display first, then type the new code. ${CALLED_UP}`, CODE),
    not_allowed: () => say(`${Tv} does not take new visitors`, 'Ask whoever looks after it to let this browser in.', 'Use another display'),
    too_many_numbers: () => say('Three wrong numbers', `Type the new code to try again. ${CALLED_UP}`, CODE),
    code_replaced: () => say(`The code on ${tv} has changed`, 'It changes after each use, and every hour. Type the new one.', CODE),
    visit_over: () => say(`Your visit to ${tv} is over`, 'It forgets visitors ten minutes after they last showed something. Type the code to go on.', 'Type the code'),
    switched_off: () => say(`${Tv} was switched off`, 'Switch it on, then try again.', RETRY),
    not_supported: () => say(`${Tv} cannot play videos from a page`, 'Another display may be able to.', 'Use another display'),
    nothing_on: () => say(`Nothing is on ${tv} any more`, 'It ended just before you pressed.', RETRY),
    bad_address: () => say('There is nothing to send here', 'This page does not say where its video is, so a display cannot open it.'),
    load_failed: () => say(`${Tv} could not open that`, 'The address may only work on this computer, or where you are signed in.', RETRY),
    format: () => say(`${Tv} cannot play this format`, 'MP4 videos, MP3 music and JPEG or PNG pictures nearly always work.'),
    protected: () => say('This video is protected', 'Its makers do not let it leave their own apps, so it cannot be shown this way. Try their app on the TV itself.'),
    network_blocked: () => say(`This browser may not reach ${tv}`, 'Allow this page to use devices on your network. The setting is next to the address at the top of the browser.', RETRY),
    browser_too_old: () => say('This browser cannot do that', 'It is too old, or one of its privacy settings is in the way. Update it, or open this page in another browser.'),
    page_broken: () => details.byPolicy ? notSetUp() : say('Part of this page did not load', 'Check your internet connection, then try again.', RETRY),
    // With a relay in it, that is what the page has got wrong.
    unexpected: () => details.relay !== undefined ? notSetUp() : say(`Something went wrong with ${tv}`, 'Try again. If it keeps happening, switch the display off and on.', RETRY),
  }
  return (reasons[reason] ?? reasons.unexpected!)()
}
