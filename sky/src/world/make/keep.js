// Keeps the land that was made in the browser's own store (IndexedDB), so that a second visit need not wait for it. It is
// never needed, only faster: where there is no store, no room or an older land, it is simply made. Some 6 MB.
const NAME = 'contrail.sky', STORE = 'land'

const open = () => new Promise((yes, no) => {
  const ask = indexedDB.open(NAME, 1)
  ask.onupgradeneeded = () => ask.result.createObjectStore(STORE); ask.onsuccess = () => yes(ask.result); ask.onerror = ask.onblocked = () => no(ask.error)
})
const done = (store, what) => new Promise((yes, no) => { const ask = what(store); ask.onsuccess = () => yes(ask.result); ask.onerror = () => no(ask.error) })
/** Puts pieces through a (de)compressor, letting go of each. Without a Blob, whose reading is a request of its own that WebKit reports as failed when the page goes. */
export async function through(pieces, by) {
  const way = by.writable.getWriter(), put = async () => { while (pieces.length) await way.write(pieces.shift()); await way.close() }
  return (await Promise.all([new Response(by.readable).arrayBuffer(), put()]))[0]
}
const KINDS = { Float32Array, Uint32Array, Uint16Array, Uint8Array }

/** Copies of all typed arrays, which are handed to the page meanwhile, to stand behind each other, and a note of where each of them stands. */
export function pressed(land) {
  const pieces = []; let at = 0
  const note = JSON.stringify(land, (key, v) => {
    if (!ArrayBuffer.isView(v)) return v
    const spot = { kind_: v.constructor.name, at, length: v.length }; pieces.push(new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice()); at += v.byteLength
    if (at % 8) { pieces.push(new Uint8Array(8 - at % 8)); at += 8 - at % 8 }
    return spot
  })
  return { note, pieces }
}
export const opened = (note, buffer) => JSON.parse(note, (key, v) => v?.kind_ ? new KINDS[v.kind_](buffer, v.at, v.length) : v)

export async function find(name) {
  try {
    const store = await open(), found = await done(store.transaction(STORE).objectStore(STORE), it => it.get(name)); store.close()
    return found ? opened(found.note, await through([new Uint8Array(found.body)], new DecompressionStream('gzip'))) : null
  } catch { return null }
}
export async function keep(name, { note, pieces }) {
  try {
    const body = await through(pieces, new CompressionStream('gzip')), store = await open(), all = store.transaction(STORE, 'readwrite').objectStore(STORE)
    await done(all, it => it.clear()); await done(all, it => it.put({ note, body }, name)); store.close()
  } catch { /* then it is made again the next time */ }
}
