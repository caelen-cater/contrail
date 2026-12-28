/** What the program behind the window says, and what it can be asked. Both are made in `src/bridge.rs`. */

export type Reason =
  | 'bad_link' | 'link_changed' | 'bad_code' | 'code_unknown' | 'too_many_codes' | 'offline' | 'no_connection' | 'relay_down' | 'relay_busy'
  | 'timeout' | 'forgotten' | 'wrong_device' | 'crowded' | 'out_of_date'
  | 'declined' | 'no_answer' | 'not_allowed' | 'too_many_numbers' | 'code_replaced' | 'visit_over' | 'switched_off'
  | 'busy' | 'not_supported' | 'nothing_on' | 'load_failed' | 'format' | 'protected' | 'file_gone' | 'no_path' | 'connection_lost'
  | 'cancelled' | 'no_screen_capture' | 'screen_failed' | 'window_closed' | 'no_encoder' | 'unexpected'

export interface Failure {
  readonly reason: Reason
  readonly site?: string
  /** Seconds. */
  readonly retryAfter?: number
  readonly mode?: 'url' | 'mirror' | 'file'
}

export type Scene =
  | 'home' | 'several' | 'ready' | 'choosing' | 'picking' | 'region' | 'queue' | 'approve' | 'number' | 'replace' | 'sending'
  | 'mirror' | 'remote' | 'trouble'

export type Source = 'screen' | 'window' | 'region' | 'file' | 'link'
export type Surface = 'screen' | 'window' | 'region'

export interface Display {
  readonly id: string
  readonly name: string | null
  readonly known: boolean
  readonly nearby: boolean
  /** The first half of its code. */
  readonly half?: string
}

export interface Playing {
  readonly state: 'idle' | 'connecting' | 'loading' | 'playing' | 'paused' | 'buffering' | 'ended' | 'error'
  readonly mode: string | null
  readonly ours: boolean
  readonly owner: string | null
  readonly title: string | null
  readonly mime: string | null
  readonly duration: number | null
  /** Milliseconds, as it was at `at`. */
  readonly position: number
  readonly at: number
  readonly live: boolean
  readonly seekable: boolean
  readonly level: number
  readonly muted: boolean
  readonly hidden: string | null
}

export interface Choice {
  readonly id: number
  readonly name: string
  readonly surface: Surface
  readonly width: number
  readonly height: number
}

export type Note = 'replaced' | 'stopped' | 'stopped_there' | 'timed_out' | 'not_possible' | 'no_reaction'

export interface View {
  readonly scene: Scene
  readonly site: string
  readonly me: string
  readonly displays: readonly Display[]
  readonly codeLength: number | null
  readonly checkingCode: boolean
  readonly codeFailure: Failure | null
  readonly several: readonly Display[]
  readonly display: Display | null
  readonly code: string | null
  readonly found: boolean
  readonly askedUntil: number | null
  readonly checkingNumber: boolean
  readonly numberWrong: boolean
  readonly modes: readonly string[]
  readonly playing: Playing | null
  readonly connected: boolean
  readonly wish: { readonly source: Source; readonly name: string | null } | null
  readonly showing: { readonly source: Source; readonly name: string | null; readonly sound: boolean; readonly held: boolean } | null
  readonly replace: string | null
  readonly choices: readonly Choice[]
  readonly chooser: 'system' | 'ours' | 'none'
  readonly failure: Failure | null
  readonly note: Note | null
}

/** This computer as a display. */
export interface Receiving {
  readonly state: 'off' | 'starting' | 'on'
  /** There is no program for it here. */
  readonly missing: boolean
  /** It ended by itself, right after its start. */
  readonly failed: boolean
  readonly code: string | null
  readonly site: string | null
  readonly showing: 'home' | 'cast' | 'show' | null
  readonly by: string | null
}

export interface Settings {
  readonly name: string
  readonly relay: string
  readonly sound: boolean
  /** As `Ctrl+Alt+S`, or empty. */
  readonly hotkey: string
  readonly autostart: boolean
}

export interface Surroundings {
  /** This desktop has a place for small icons. */
  readonly tray: boolean
  /** Programs cannot take keys here, and have to ask the desktop for them. */
  readonly keysFromDesktop: boolean
}

/** What went wrong with a setting, by its name. */
export type SettingsAnswer = { readonly settings: Settings; readonly wrong: Partial<Record<keyof Settings, string>> }

export type Ask =
  | { do: 'open'; link: string }
  | { do: 'code'; code: string; only?: string }
  | { do: 'display'; id: string }
  | { do: 'home' }
  | { do: 'share'; surface: Surface }
  | { do: 'file' }
  | { do: 'drop'; path: string }
  | { do: 'play'; address: string }
  | { do: 'pick'; id: number }
  | { do: 'region'; area: { x: number; y: number; width: number; height: number } | null }
  | { do: 'cancel' }
  | { do: 'replace' }
  | { do: 'number'; number: string }
  | { do: 'paused'; paused: boolean }
  | { do: 'seek'; position: number }
  | { do: 'volume'; level?: number; muted?: boolean }
  | { do: 'stop' }
  | { do: 'retry' }
  | { do: 'again' }
  | { do: 'else' }
  | { do: 'forget'; id: string }

export interface Bridge {
  readonly version: string
  ask(ask: Ask): void
  onView(tell: (view: View) => void): void
  onReceiving(tell: (receiving: Receiving) => void): void
  /** An address for a picture of what is shared, or `null` when there is none. */
  onPicture(tell: (url: string | null) => void): void
  receive(on: boolean): void
  /** The page with the settings of this computer as a display. */
  openDisplaySettings(): void
  settings(): Promise<Settings>
  surroundings(): Promise<Surroundings>
  changeSettings(change: Partial<Settings>): Promise<SettingsAnswer>
}
