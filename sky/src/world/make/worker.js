import { find, keep, pressed } from './keep.js'
import { makeWorld, VERSION } from './make.js'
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

if (typeof document === 'undefined' && typeof postMessage === 'function') onmessage = async ({ data: { seed, n } }) => {
  const name = `${VERSION} ${seed} ${n}`, small = n <= 512, kept = small ? await find(name) : null, world = kept ?? prepared(seed, n), copy = small && !kept ? pressed(structuredClone(world)) : null
  const buffers = new Set(); JSON.stringify(world, (key, v) => ArrayBuffer.isView(v) ? void buffers.add(v.buffer) : v); postMessage(world, [...buffers])
  if (copy) await keep(name, copy)
  close()
}
