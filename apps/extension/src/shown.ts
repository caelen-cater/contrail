/** What goes between the part that holds the cast and the parts that show it. All of it is plain data, because it goes over a port. */
import type { Device, FailureDetails, FailureReason, Status } from '@contrail/sdk'
import type { Scene as Step } from '@contrail/sdk/src/button/caster.ts'

/** Something to put on a display. */
export type What =
  | { readonly kind: 'tab'; readonly tabId: number; readonly title: string; /** Smooth is better than sharp. */ readonly moves: boolean }
  /** The browser's own picker says which: a window, a whole screen or, in Chrome, another tab. */
  | { readonly kind: 'screen' }
  | {
      readonly kind: 'media'
      readonly from: 'page' | 'link'
      readonly url: string
      readonly title: string
      readonly poster?: string
      /** Where the player is that this comes from. It stops there, and gets the position back. */
      readonly player?: { readonly tabId: number; readonly frameId: number }
    }

export type Scene = Step
  /** The browser's picker is open. */
  | 'choosing'
  /** The browser opens its picker only for a click, and here is the button for it. */
  | 'choose'

export interface Trouble {
  readonly reason: FailureReason
  readonly details: Omit<FailureDetails, 'cause'>
}

export interface Shown {
  readonly scene: Scene
  readonly what: What | null
  readonly device: Device | null
  readonly checking: boolean
  readonly codeError: Trouble | null
  /** Until when the display asks, on the clock of `Date.now()`. Every document has a `performance.now()` of its own. */
  readonly until: number | null
  /** The display has let this browser in. */
  readonly inside: boolean
  readonly numberWrong: boolean
  readonly replace: { readonly owner: string; readonly sid: string } | null
  readonly status: Status | null
  /** Where the media was, and when that was. */
  readonly position: number
  readonly at: number
  readonly hasVolume: boolean
  readonly connection: 'up' | 'down'
  readonly error: Trouble | null
  readonly note: string | null
  /** For a live picture. */
  readonly live: {
    readonly surface: 'tab' | 'window' | 'monitor' | 'unknown'
    readonly held: boolean
    /** Whether its sound is sent, and whether this computer plays it too. `null` where the browser plays it whatever we do. */
    readonly sound: boolean
    readonly here: boolean | null
    /** The window that people have to leave open. */
    readonly inWindow: boolean
  } | null
  readonly known: readonly Device[]
  readonly me: string
  /** Where typed codes are looked up. */
  readonly site: string
  readonly codeLength: number | null
}

export type Order =
  | { readonly do: 'type'; readonly code: string; readonly what: What }
  | { readonly do: 'open'; readonly link: string; readonly what: What }
  | { readonly do: 'pick'; readonly id: string; readonly what: What }
  /** Something else on the display that this browser is on already. */
  | { readonly do: 'change'; readonly what: What }
  | { readonly do: 'answer'; readonly number: string }
  | { readonly do: 'seek'; readonly position: number }
  | { readonly do: 'volume'; readonly level?: number; readonly muted?: boolean }
  /** Whether this computer plays the sound of the tab as well. */
  | { readonly do: 'here'; readonly on: boolean }
  | { readonly do: 'forget'; readonly id: string }
  | { readonly do: 'rename'; readonly name: string }
  | { readonly do: 'site'; readonly host: string }
  | { readonly do: 'take over' | 'cancel' | 'retry' | 'play' | 'pause' | 'stop' | 'choose' }

/** What comes from the part that holds the cast. A picture is a small JPEG of what is being sent, as a `data:` address. */
export type News = { readonly shown: Shown } | { readonly picture: string }
