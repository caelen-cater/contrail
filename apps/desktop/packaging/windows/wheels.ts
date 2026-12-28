/**
 * GStreamer's libraries for Windows where its own project publishes them: in packages for Python, which are zip archives.
 * The installer takes the files that it needs straight out of these, so they are never ours to pass on.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'

/** The same as in `get-gstreamer.ps1`, which has what it takes to build with it. */
export const VERSION = '1.28.10'

const PLACE = 'https://files.pythonhosted.org/packages'
/** What the project's packages are called, where they are, and their hash. The addresses never get another content. */
const PACKAGES: Record<string, [place: string, hash: string]> = {
  gstreamer_libs: ['2d/11/b98aa68cfb22cb326450560c18a2c1f6883f52daac71b32f26631ae57576', 'b2de088f190f7515e5eb5e28a2575b506584dd6847b5f682673de9d1f8d318b1'],
  gstreamer_plugins: ['b9/0f/8d5ad853a26f45fd585692df01a64c5e88176a6cf5980753010cf04cbb03', 'd34bd48bbe5f944ce91cb7b228bfa500a1bb758240c45ff674a9fe0af2a4a537'],
  gstreamer_plugins_libs: ['65/02/d32af9229c39ce48a0cf0ad43bae3c68e50cb6a09775d0a43909db7a3f1f', '31bc6d9dfac88dcedb01c2de147eb26f5fd1397076b5957e1b72135e09af4791'],
  gstreamer_plugins_restricted: ['5d/c5/775f03b322b5941a718aa904953ce957118b0b5250fa2a70aa07c4dfc96b', '8f8d68eb2f326a8a9bef429f38055750b0be4353032d3a35fda2bb37ae94c967'],
}

export interface Packed {
  url: string
  /** Where it is in the archive, and how long it is there. */
  offset: number
  packed: number
  bytes: Buffer
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

/** Every file of the packages, by the place that it has in a folder of GStreamer: `bin/glib-2.0-0.dll`. */
export async function gstreamer(cache: string): Promise<(name: string) => Packed | undefined> {
  mkdirSync(cache, { recursive: true })
  const all = new Map<string, () => Packed>()
  for (const [name, [place, hash]] of Object.entries(PACKAGES)) {
    const file = `${name}-${VERSION}-cp39-abi3-win_amd64.whl`
    const [url, kept] = [`${PLACE}/${place}/${file}`, join(cache, file)]
    if (!existsSync(kept)) writeFileSync(kept, Buffer.from(await (await fetch(url)).arrayBuffer()))
    const archive = readFileSync(kept)
    if (sha256(archive) !== hash) throw new Error(`${kept} is not the package that we know`)
    for (const { name, offset, packed } of entries(archive)) {
      const inside = /^[^/]+\.data\/purelib\/[^/]+\/(.+)$/.exec(name)?.[1]
      if (inside) all.set(inside.toLowerCase(), () => ({ url, offset, packed, bytes: inflateRawSync(archive.subarray(offset, offset + packed)) }))
    }
  }
  return name => all.get(name.toLowerCase())?.()
}

/** https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT, sections 4.3.7, 4.3.12 and 4.3.16 */
function* entries(archive: Buffer): Generator<{ name: string; offset: number; packed: number }> {
  const end = archive.lastIndexOf('PK\x05\x06', undefined, 'latin1')
  let at = archive.readUInt32LE(end + 16)
  for (let count = archive.readUInt16LE(end + 10); count > 0; count--) {
    if (archive.readUInt32LE(at) !== 0x02014b50) throw new Error('this is no zip archive')
    const [name, extra, comment] = [28, 30, 32].map(place => archive.readUInt16LE(at + place)) as [number, number, number]
    const local = archive.readUInt32LE(at + 42)
    // The lengths in front of the file itself may be others than those in the list.
    const offset = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28)
    const deflated = archive.readUInt16LE(at + 10) === 8
    if (deflated) yield { name: archive.toString('utf8', at + 46, at + 46 + name), offset, packed: archive.readUInt32LE(at + 20) }
    at += 46 + name + extra + comment
  }
}

/** A line of the list for `crates/fetch`. */
export const line = ({ offset, packed, bytes }: Packed, to: string) => `${offset} ${packed} ${bytes.length} ${sha256(bytes)} ${to}`
