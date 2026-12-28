import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { Bridge, Receiving, Settings, SettingsAnswer, Surroundings, View } from './bridge.ts'

/** The program behind the window: `src/bridge.rs`. */
export function tauriBridge(): Bridge {
  /** What there is now, and then every change. */
  function follow<T>(name: string, tell: (value: T) => void): void {
    let told = false
    void listen<T>(name, ({ payload }) => {
      told = true
      tell(payload)
    }).then(() => invoke<T>(name)).then(now => {
      if (!told) tell(now)
    })
  }
  return {
    version: __APP_VERSION__,
    ask: ask => void invoke('ask', { ask }),
    onView: tell => follow<View>('view', tell),
    onReceiving: tell => follow<Receiving>('receiving', tell),
    onPicture: tell => follow<string | null>('picture', address => tell(address && `data:image/jpeg;base64,${address}`)),
    receive: on => void invoke('receive', { on }),
    openDisplaySettings: () => void invoke('open_display_settings'),
    settings: () => invoke<Settings>('settings'),
    surroundings: () => invoke<Surroundings>('surroundings'),
    changeSettings: change => invoke<SettingsAnswer>('change_settings', { change }),
  }
}
