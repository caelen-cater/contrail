/**
 * Why something did not work. The set is closed: anything a program can meet is
 * mapped to one of these, and `unexpected` is the last resort.
 *
 * In brackets, where it comes from: a `bye` (PROTOCOL.md section 9.6), a denied
 * `pair.state` (10.3), an error code (15), or a socket close code (5.2).
 */
export type FailureReason =
  // Getting to the display
  /** The link is damaged or is not a Contrail link. */
  | 'bad_link'
  /** The link was right once. The display has a new code now (bye `bad_code`). */
  | 'link_changed'
  /** The typed code is wrong or has changed (bye `bad_code`). */
  | 'bad_code'
  /** The relay knows no display with the first part of this code (`not_found`). */
  | 'code_unknown'
  /** Too many wrong codes on this display. `retryAfter` says how long (bye `rate_limited`). */
  | 'too_many_codes'
  /** The display has no relay, so a browser cannot reach it (link with an empty `r`). */
  | 'needs_app'
  /** The display is not connected to its relay (`peer_offline`, `relay.ready` with `online` false). */
  | 'offline'
  /** The relay cannot be reached: no network, or the relay is gone. */
  | 'no_connection'
  /** The relay answers that it is out of order, or somebody has switched it off (500 and above). */
  | 'relay_down'
  /** The relay has too many requests from here (429, close 4008, `rate_limited`). */
  | 'relay_busy'
  /** The relay refused this sender (close 4000 or 4003, `not_allowed`, `unauthorized`). */
  | 'relay_refused'
  /** The display is there but did not answer in time. */
  | 'timeout'
  /** The display does not know this sender any more (bye `unpaired`, message `bye` `forgotten`). */
  | 'forgotten'
  /** The display has other keys than last time. It may be someone else's. */
  | 'wrong_device'
  /** Too many senders are connected to the display (bye `busy`). */
  | 'crowded'
  /** The two have no protocol version in common (bye `unsupported`, `unsupported`). */
  | 'out_of_date'

  // Being let in
  /** Someone at the display said no (denied `declined`). */
  | 'declined'
  /** Nobody answered the question on the display (denied `timeout`). */
  | 'no_answer'
  /** The display only lets in senders it knows (denied `policy`). */
  | 'not_allowed'
  /** The number was wrong, and there is another try (`wrong_number`). */
  | 'wrong_number'
  /** The number was wrong too often (denied `wrong_number`). */
  | 'too_many_numbers'
  /** The code changed while this sender was waiting: someone else was turned down, or it was too old (denied `expired`). */
  | 'code_replaced'
  /** The visit of a guest is over (message `bye` `expired`). */
  | 'visit_over'
  /** The display shut down (message `bye` `shutdown`). */
  | 'switched_off'

  // Showing something
  /** Someone else is showing something. `owner` and `sid` say who and what (`busy`). */
  | 'busy'
  /** The display cannot do this. `mode` says what was asked (`not_supported`). */
  | 'not_supported'
  /** There is nothing to control any more (`no_session`). */
  | 'nothing_on'
  /** Not an `http` or `https` address, or too long (`bad_request`). */
  | 'bad_address'
  /** The display could not fetch the media (`load_failed`). */
  | 'load_failed'
  /** The display cannot play this format (`format`). */
  | 'format'
  /** The media is protected (`drm`). */
  | 'protected'
  /** The file on this device could not be read any more. */
  | 'file_gone'
  /** No direct or relayed path for video was found (`rtc_failed` before the picture was up). */
  | 'no_path'
  /** The video connection was up and broke (`rtc_failed` after it was up). */
  | 'connection_lost'

  // The browser this runs in
  /** The page came over plain HTTP, so the browser offers no screen or camera. */
  | 'insecure_page'
  /** This browser has no way to share the screen. */
  | 'no_screen_capture'
  /** The person closed the browser's picker, or the program called `end`. Not an error. */
  | 'cancelled'
  /** The operating system does not let the browser record the screen. */
  | 'screen_blocked_by_system'
  /** The browser, or whoever manages it, does not let this page share the screen. */
  | 'screen_blocked'
  /** Sharing the screen failed for another reason. */
  | 'screen_failed'
  /** This page may not use the camera. */
  | 'camera_blocked'
  /** There is no camera. */
  | 'camera_missing'
  /** Another program has the camera. */
  | 'camera_in_use'
  /** This page may not reach devices on the local network, which some browsers ask about. */
  | 'network_blocked'
  /** The browser lacks WebAssembly or, for anything but an address, WebRTC. It is old, or somebody has switched them off. */
  | 'browser_too_old'
  /** Part of the program did not load. */
  | 'page_broken'

  /** Anything else (`internal`, `bad_request`, an unknown code). */
  | 'unexpected'

/** Facts that go with a reason, for the text shown to people. */
export interface FailureDetails {
  /** Plain English for logs. Never needed to understand the reason. */
  message?: string
  /** Seconds until it is worth trying again. */
  retryAfter?: number
  /** With `busy`: the name of whoever is showing something. */
  owner?: string
  /** With `busy`: the cast to name in `ShowOptions.takeover`. */
  sid?: string
  /** With reasons about a relay: its address, as it was given. */
  relay?: string
  /** With `page_broken`: the page's own Content Security Policy is in the way, and trying again is no use. */
  byPolicy?: boolean
  /** With `screen_blocked`: this page has had a no before, and the browser goes by that without asking anybody again. */
  remembered?: boolean
  /** With `not_supported`: what was asked. */
  mode?: 'url' | 'mirror' | 'file'
  /** What caused it, if that was an exception. */
  cause?: unknown
}

/** The address of a relay as the display writes it next to its code. */
export const plainSite = (site: string): string => site.replace(/^https?:\/\//, '')

/** The one kind of error this library throws. */
export class ContrailError extends Error {
  override readonly name = 'ContrailError'
  readonly reason: FailureReason
  readonly details: FailureDetails

  constructor(reason: FailureReason, details: FailureDetails = {}) {
    super(details.message ?? reason, details.cause === undefined ? undefined : { cause: details.cause })
    this.reason = reason
    this.details = details
  }

  /** Wraps whatever was thrown, so that a caller always has a reason. */
  static from(thrown: unknown): ContrailError {
    if (thrown instanceof ContrailError) return thrown
    return new ContrailError('unexpected', { message: thrown instanceof Error ? thrown.message : String(thrown), cause: thrown })
  }
}
