import type { Bridge, Display, Receiving, Scene, View } from './bridge.ts'

/** Pages of our own, which the program behind the window knows nothing about. */
export type Page = 'main' | 'settings' | 'receive'

export interface State {
  readonly view: View
  readonly receiving: Receiving
  /** Address of a small picture of what is shared. */
  readonly picture: string | null
  readonly page: Page
  /** The form for an address is open. */
  readonly addressing: boolean
  /** The display whose code is being typed, when the person has pressed one. */
  readonly only: Display | null
}

/** What the window shows: the scene, or something of our own that lies over it. */
export type Shown = Scene | 'address' | 'settings' | 'receive'

export function shownOf({ view, page, addressing }: State): Shown {
  if (page !== 'main') return page
  if (addressing && ['ready', 'remote', 'trouble'].includes(view.scene)) return 'address'
  return view.scene
}

type Watcher = (state: State) => void

/** Holds the state and tells whoever draws it. */
export class Store {
  #state: State
  readonly #watchers: Watcher[] = []
  readonly bridge: Bridge

  constructor(bridge: Bridge, view: View, receiving: Receiving) {
    this.bridge = bridge
    this.#state = { view, receiving, picture: null, page: 'main', addressing: false, only: null }
  }

  get value(): State {
    return this.#state
  }

  set(change: Partial<State>): void {
    this.#state = { ...this.#state, ...change }
    for (const tell of this.#watchers) tell(this.#state)
  }

  watch(tell: Watcher): void {
    this.#watchers.push(tell)
    tell(this.#state)
  }
}

/** Milliseconds into what is playing, right now. */
export function positionOf({ playing }: View, now = Date.now()): number {
  if (!playing) return 0
  const gone = playing.state === 'playing' && !playing.mime?.startsWith('image/') ? Math.max(0, now - playing.at) : 0
  return Math.min(playing.position + gone, playing.duration ?? Infinity)
}
