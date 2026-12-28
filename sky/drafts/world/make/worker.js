import { makeWorld } from './make.js'

onmessage = ({ data }) => {
  const making = makeWorld(data.seed, data)
  let made
  do made = making.next(); while (!made.done)
  const world = made.value, hand = world.maps.flatMap(m => [m.height.buffer, m.water.buffer, m.paved.buffer, m.lived.buffer, m.lit.buffer, m.tall.buffer])
  postMessage(world, hand)
}
