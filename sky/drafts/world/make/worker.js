import { makeWorld } from './make.js'
import { grain, pack } from './pack.js'
import { homeShapes } from '../draw/home.js'

/** Everything that the page needs, ready to be handed to the card. */
export function prepared(seed, n = 1024) {
  const making = makeWorld(seed, { n })
  let made
  do made = making.next(); while (!made.done)
  const world = made.value
  return { ...world, maps: world.maps.map(pack), grain: grain(), shapes: homeShapes(world.home) }
}

if (typeof document === 'undefined' && typeof postMessage === 'function') onmessage = ({ data }) => {
  const world = prepared(data.seed, data.n), { shapes } = world
  postMessage(world, [world.grain.buffer, shapes.house.buffer, shapes.room.buffer, shapes.pane.buffer, ...world.maps.flatMap(m => [m.height.buffer, m.facts.buffer, m.tall.buffer])])
}
