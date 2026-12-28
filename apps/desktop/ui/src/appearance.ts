/** A web view is not a web page: nothing here is to be reloaded, dragged about or saved. */
export function appearance(): void {
  addEventListener('contextmenu', event => {
    if (!(event.target instanceof HTMLInputElement)) event.preventDefault()
  })
  addEventListener('dragstart', event => event.preventDefault())
}
