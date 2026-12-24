type Child = Node | string | null | undefined | false

interface Props {
  class?: string
  /** Attributes. `true` sets an empty one, `false` and `undefined` leave it out. */
  [attribute: string]: string | number | boolean | undefined | ((event: never) => void)
}

/** Makes an element. A prop that starts with `on` is a listener. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(props)) {
    if (typeof value === 'function') node.addEventListener(name.slice(2), value as EventListener)
    else if (value !== undefined && value !== false) node.setAttribute(name, value === true ? '' : String(value))
  }
  node.append(...children.filter((child): child is Node | string => Boolean(child)))
  return node
}

/** Touches the text only when it differs, so that screen readers do not repeat themselves. */
export function setText(node: Element, text: string): void {
  if (node.textContent !== text) node.textContent = text
}

export function show(node: HTMLElement, visible: boolean): void {
  if (node.hidden === visible) node.hidden = !visible
}

/** A part of the page: built once, then told about every change. */
export interface Part {
  readonly el: HTMLElement
  /** Called with what the part needs to know. */
  update?(): void
  /** Where the keyboard should be when this part appears, if not at the heading. */
  focus?(): void
  remove?(): void
}

export const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches

export function fadeIn(node: Element, distance = 0): void {
  if (reducedMotion()) return
  node.animate(
    [{ opacity: 0, transform: `translateY(${distance}px)` }, { opacity: 1, transform: 'none' }],
    { duration: 260, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
  )
}
