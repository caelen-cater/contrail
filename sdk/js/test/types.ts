/** Never run: `bun run check` reads it, as the editor of somebody who uses the button would. */
import type { CastEnd } from '../src/api.ts'
import type { ContrailButton } from '../src/button/element.ts'

export function follow(button: ContrailButton): () => void {
  const over = ({ detail }: CustomEvent<CastEnd>) => console.log(detail.reason)
  button.addEventListener('end', over)
  button.src = undefined
  button.poster = null
  return () => button.removeEventListener('end', over)
}
