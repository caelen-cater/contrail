// A folder as a zip file, byte for byte the same each time, so that anybody can check what the shops have.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'

/** The first of January 1980, which is where the clock of this format starts. */
const DATE = 0x21

export function zip(folder) {
  const names = readdirSync(folder, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name).slice(folder.length).replace(/^\/|\\/g, match => (match === '\\' ? '/' : ''))).sort()
  const files = []
  const directory = []
  let at = 0
  for (const path of names) {
    const name = Buffer.from(path)
    const plain = readFileSync(join(folder, path))
    const small = deflateRawSync(plain, { level: 9 })
    const [method, body] = small.length < plain.length ? [8, small] : [0, plain]
    const shared = Buffer.alloc(26)
    ;[20, 0x800, method, 0, DATE].forEach((value, i) => shared.writeUInt16LE(value, i * 2))
    ;[crc32(plain), body.length, plain.length].forEach((value, i) => shared.writeUInt32LE(value, 10 + i * 4))
    shared.writeUInt16LE(name.length, 22)
    files.push(Buffer.from('PK\x03\x04', 'latin1'), shared, name, body)
    const place = Buffer.alloc(14)
    place.writeUInt32LE(at, 10)
    directory.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), shared, place, name)
    at += 30 + name.length + body.length
  }
  const list = Buffer.concat(directory)
  const end = Buffer.alloc(18)
  end.writeUInt16LE(names.length, 4)
  end.writeUInt16LE(names.length, 6)
  end.writeUInt32LE(list.length, 8)
  end.writeUInt32LE(at, 12)
  return Buffer.concat([...files, list, Buffer.from('PK\x05\x06', 'latin1'), end])
}
