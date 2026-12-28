// Runs the channel's BrightScript in Node, in brs-engine's interpreter (MIT), and calls its functions.
import { createRequire } from 'node:module'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
export const brs = require('brs-node')
export const root = join(dirname(fileURLToPath(import.meta.url)), '..')
/** CHANNEL names another copy, such as the package after it was unpacked. */
export const channelFolder = resolve(process.env.CHANNEL ?? join(root, 'channel'))
const source = join(channelFolder, 'source')

const { Int32, Int64, Double, BrsString, BrsBoolean, BrsInvalid, RoArray, RoAssociativeArray, RoByteArray } = brs

export const files = (folder) =>
  readdirSync(folder, { recursive: true })
    .filter((f) => f.endsWith('.brs'))
    .sort()
    .map((f) => join(folder, f))

/** A JavaScript value as a BrightScript one. Uint8Array is a roByteArray, bigint a LongInteger. */
export function toBrs(x) {
  if (x === null || x === undefined) return BrsInvalid.Instance
  if (typeof x === 'string') return new BrsString(x)
  if (typeof x === 'boolean') return BrsBoolean.from(x)
  if (typeof x === 'bigint') return Int64.fromString(x.toString())
  if (typeof x === 'number') return Number.isInteger(x) ? (Math.abs(x) < 2 ** 31 ? new Int32(x) : new Int64(x)) : new Double(x)
  if (x instanceof Uint8Array) return new RoByteArray(new Uint8Array(x))
  if (Array.isArray(x)) return new RoArray(x.map(toBrs))
  if (x.constructor !== Object) return x
  return new RoAssociativeArray(Object.entries(x).map(([name, value]) => ({ name: new BrsString(name), value: toBrs(value) })))
}

/** And back. Byte arrays come as Buffer. */
export function fromBrs(x) {
  if (x === undefined) return null
  if (brs.isUnboxable(x)) x = x.unbox()
  if (x instanceof RoByteArray) return Buffer.from(x.elements)
  if (x instanceof RoArray) return x.elements.map(fromBrs)
  if (x instanceof RoAssociativeArray) return Object.fromEntries([...x.elements].map(([k, v]) => [k, fromBrs(v)]))
  if (x instanceof BrsString) return x.value
  if (x instanceof BrsBoolean) return x.toBoolean()
  if (x instanceof BrsInvalid) return null
  if (x instanceof Int64) return x.getValue().toNumber()
  return x.getValue()
}

// The interpreter cuts a LongInteger to 32 bits before it shifts it. Roku documents its shifts for 32 bits only,
// and nobody has said what a device does, so nothing in the channel may shift one. Here that is an error.
for (const shift of ['leftShift', 'rightShift']) {
  Int64.prototype[shift] = () => {
    throw new Error('A LongInteger was shifted. What a Roku does then is not documented')
  }
}

/** Makes a sum, difference or product that leaves 32 bits an error. Only ChaCha20 may count on it wrapping. */
export function forbidOverflow() {
  for (const [name, exact] of [['add', (a, b) => a + b], ['subtract', (a, b) => a - b], ['multiply', (a, b) => a * b]]) {
    const plain = Int32.prototype[name]
    Int32.prototype[name] = function (other) {
      if (other instanceof Int32 && Math.abs(exact(this.getValue(), other.getValue())) > 2 ** 31) {
        throw new Error(`${this.getValue()} ${name} ${other.getValue()} does not fit in an Integer`)
      }
      return plain.call(this, other)
    }
  }
}

export const defaults = {
  ...brs.DefaultDeviceInfo,
  developerId: 'dev',
  deviceModel: '4800X',
  assets: new ArrayBuffer(0),
}

export class Channel {
  constructor(folder = source) {
    const problems = []
    brs.registerCallback((message) => {
      if (typeof message === 'string' && /^(error|warning)/.test(message)) problems.push(message)
      if (typeof message === 'string' && message.startsWith('print,')) process.stderr.write(message.slice(6))
    })
    this.interpreter = brs.getReplInterpreter({ device: { ...defaults, assets: readFileSync(require.resolve('brs-node/assets/common.zip')).buffer } })
    if (!this.interpreter) throw new Error(`The interpreter did not start: ${problems.join('\n')}`)
    for (const file of files(folder)) this.load(readFileSync(file, 'utf8'), file.slice(folder.length + 1))
  }

  load(text, name) {
    const lexer = new brs.Lexer()
    const parser = new brs.Parser()
    const errors = []
    lexer.onError((e) => errors.push(e))
    parser.onError((e) => errors.push(e))
    const scanned = lexer.scan(text, name)
    const parsed = parser.parse(scanned.tokens)
    if (errors.length) throw new Error(errors.map((e) => e.message ?? String(e)).join('\n'))
    this.interpreter.exec(parsed.statements)
  }

  /** Calls a function by its name, with JavaScript values in and out. */
  call(name, ...args) {
    return fromBrs(this.callRaw(name, ...args))
  }

  callRaw(name, ...args) {
    const fn = this.interpreter.getCallableFunction(name)
    if (!fn) throw new Error(`No function ${name}`)
    try {
      return fn.call(this.interpreter, ...args.map(toBrs))
    } catch (e) {
      if (!e.backTrace) throw e
      const trace = e.backTrace.map((at) => `  ${at.functionName} ${at.functionLocation?.file}:${at.errorLocation?.start?.line}`)
      throw new Error([`BrightScript: ${e.message}`, ...trace.reverse()].join('\n'))
    }
  }
}
