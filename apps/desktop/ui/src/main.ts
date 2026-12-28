import './style.css'
import type { Bridge } from './bridge.ts'
import { Store } from './state.ts'
import { mountWindow } from './view.ts'

const inside = '__TAURI_INTERNALS__' in window

/** Outside of the app there is nothing behind the window, so a browser gets a make-believe one, to work on the looks. */
async function connect(): Promise<Bridge> {
  if (inside) return (await import('./tauri.ts')).tauriBridge()
  if (import.meta.env.DEV || import.meta.env.MODE === 'mock') return (await import('./mock.ts')).mockBridge(new URLSearchParams(location.search))
  throw new Error('This page only works inside the Contrail app.')
}

const bridge = await connect()
let store: Store | undefined
const early: { receiving?: Parameters<Parameters<Bridge['onReceiving']>[0]>[0] } = {}
const OFF = { state: 'off', missing: false, failed: false, code: null, site: null, showing: null, by: null } as const

bridge.onView(view => {
  if (store) return store.set({ view })
  store = new Store(bridge, view, early.receiving ?? OFF)
  mountWindow(document.getElementById('app')!, store)
})
bridge.onReceiving(receiving => {
  early.receiving = receiving
  store?.set({ receiving })
})
bridge.onPicture(picture => {
  const old = store?.value.picture
  store?.set({ picture })
  if (old) URL.revokeObjectURL(old)
})
