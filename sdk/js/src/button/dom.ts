type Child = Node | string | null | false | undefined
type Props = Readonly<Record<string, string | number | boolean | undefined | ((event: never) => void)>>

/** Makes an element. A prop that starts with `on` is a listener, `true` sets an empty attribute and `false` none. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  return fill(document.createElement(tag), props, children)
}

function fill<E extends Element>(node: E, props: Props, children: Child[]): E {
  for (const [name, value] of Object.entries(props)) {
    if (typeof value === 'function') node.addEventListener(name.slice(2), value as EventListener)
    else if (value !== undefined && value !== false) node.setAttribute(name, value === true ? '' : String(value))
  }
  node.append(...children.filter((child): child is Node | string => Boolean(child)))
  return node
}

/** A drawing as lists of its elements. Not as text, because pages with Trusted Types do not take that. */
export type Drawing = readonly [tag: string, props: Props, ...children: Drawing[]]

const drawn = ([tag, props, ...children]: Drawing): SVGElement =>
  fill(document.createElementNS('http://www.w3.org/2000/svg', tag), props, children.map(drawn))

/** An icon says nothing to a screen reader. The words next to it do. */
export function icon(drawing: Drawing): SVGElement {
  const svg = drawn(drawing)
  svg.setAttribute('aria-hidden', 'true')
  return svg
}

export const setText = (node: Element, text: string): void => {
  if (node.textContent !== text) node.textContent = text
}

export const show = (node: Element, visible: boolean): void => void node.toggleAttribute('hidden', !visible)
