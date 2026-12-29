/** The version of this page, for the logs of whoever runs the relay. */
declare const __APP_VERSION__: string
/** Whether `core/build-wasm.sh` had run when this was built. */
declare const __CORE_BUILT__: boolean

declare module 'virtual:shared' {
  /** Where the living sky is: the scene of the display's home screen. */
  export const SCENE: string
}
