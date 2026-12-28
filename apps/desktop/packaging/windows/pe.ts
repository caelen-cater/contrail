/** Which libraries a program or library for Windows asks for, out of its own headers. */
import { readFileSync } from 'node:fs'

/** Names in lower case, as Windows does not tell them apart. */
export function imports(path: string): string[] {
  const file = readFileSync(path)
  const header = file.readUInt32LE(0x3c)
  if (file.toString('latin1', header, header + 4) !== 'PE\0\0') throw new Error(`${path} is no program or library`)
  const optional = header + 24
  const wide = file.readUInt16LE(optional) === 0x20b
  const sections = Array.from({ length: file.readUInt16LE(header + 6) }, (_, index) => {
    const at = optional + file.readUInt16LE(header + 20) + index * 40
    return { from: file.readUInt32LE(at + 12), size: Math.max(file.readUInt32LE(at + 8), file.readUInt32LE(at + 16)), place: file.readUInt32LE(at + 20) }
  })
  /** From an address in memory to a place in the file. */
  const place = (address: number) => {
    const section = sections.find(({ from, size }) => address >= from && address < from + size)
    if (!section) throw new Error(`${path} points to nowhere`)
    return address - section.from + section.place
  }
  const name = (address: number) => {
    const start = place(address)
    return file.toString('latin1', start, file.indexOf(0, start)).toLowerCase()
  }
  /** One of the tables behind the header, with a name at `named` in every entry, up to an empty one. */
  const table = (index: number, length: number, named: number) => {
    const address = file.readUInt32LE(optional + (wide ? 112 : 96) + index * 8)
    const names: string[] = []
    if (address) for (let at = place(address); file.readUInt32LE(at + named); at += length) names.push(name(file.readUInt32LE(at + named)))
    return names
  }
  // What it needs at the start, and what it loads when it first uses it.
  return [...new Set([...table(1, 20, 12), ...table(13, 32, 4)])]
}
