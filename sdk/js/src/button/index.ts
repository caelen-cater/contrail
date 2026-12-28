/** `<contrail-button>`: importing this file is all it takes. */
import { ContrailButton } from './element.ts'

export { ContrailButton, type ContrailButtonEventMap, type ContrailButtonState } from './element.ts'

if (globalThis.customElements && !customElements.get('contrail-button')) customElements.define('contrail-button', ContrailButton)
