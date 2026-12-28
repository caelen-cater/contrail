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

// It comes from the disk, so nobody waits for this. Without it the first words come up in another typeface.
await Promise.race([document.fonts.load('1em "Mona Sans"'), new Promise(resolve => setTimeout(resolve, 500))])
const bridge = await connect()
let store: Store | undefined
// The window opens to say it, and that is on a page of its own.
const pageFor = ({ failed }: { failed: boolean }) => (failed ? { page: 'receive' as const } : {})
const early: { receiving?: Parameters<Parameters<Bridge['onReceiving']>[0]>[0] } = {}
const OFF = { state: 'off', missing: false, failed: false, code: null, site: null, showing: null, by: null } as const

bridge.onView(view => {
  if (store) return store.set({ view })
  store = new Store(bridge, view, early.receiving ?? OFF)
  store.set(pageFor(store.value.receiving))
  mountWindow(document.getElementById('app')!, store)
})
bridge.onReceiving(receiving => {
  const failed = receiving.failed && !early.receiving?.failed
  early.receiving = receiving
  store?.set({ receiving, ...pageFor({ failed }) })
})
bridge.onPicture(picture => {
  const old = store?.value.picture
  store?.set({ picture })
  if (old) URL.revokeObjectURL(old)
})
