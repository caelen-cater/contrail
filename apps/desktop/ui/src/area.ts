export interface Point { readonly x: number; readonly y: number }
export interface Area extends Point { readonly width: number; readonly height: number }

/** Smaller than this is a slip of the hand. */
export const SMALLEST = 24

export const between = (a: Point, b: Point): Area =>
  ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) })

/** From where something was drawn to the pixels of the picture under it. */
export function toPixels(area: Area, shown: { width: number; height: number }, picture: { width: number; height: number }): Area {
  const [across, down] = [picture.width / shown.width, picture.height / shown.height]
  const x = Math.round(area.x * across)
  const y = Math.round(area.y * down)
  return {
    x, y,
    width: Math.min(picture.width - x, Math.round(area.width * across)),
    height: Math.min(picture.height - y, Math.round(area.height * down)),
  }
}

/** Where the buttons go: under the rectangle, or inside it when there is no room. */
export function placeFor(area: Area, size: { width: number; height: number }, screen: { width: number; height: number }): Point {
  const gap = 12
  const below = area.y + area.height + gap
  const y = below + size.height + gap <= screen.height ? below : area.y + area.height - size.height - gap
  const x = area.x + area.width - size.width
  return { x: Math.min(Math.max(gap, x), screen.width - size.width - gap), y: Math.max(gap, y) }
}
