// Counts what the cryptography costs, and turns the counts into times for a Roku. The counts are exact. The
// times are an estimate, because nobody has run this on a device yet: the "Check this Roku" screen in the
// channel's settings gives the real ones.
//
// The unit is one step of the interpreter: reading a variable or a constant, an operation, an assignment.
// brs-engine's project measured a Roku Ultra 4850CA on OS 16.0.4 (test/simulator/probes/interpreter-perf-probe):
// 100,000 times "total = total + i * 2", which is six steps, took 17 ms more than the empty loop, a call 47 ms
// and a read of two fields 44 ms. A Roku Express 4K+ took 1.4 times as long for calls of built-in functions.
import { Channel, brs } from './host.mjs'

const STEP = 0.17 / 6
const CALL = 0.47
// Not measured by anyone we know of. The documentation says that a LongInteger is an object behind the scenes,
// so an operation with one makes an object: somewhere between nothing extra and the price of a field read.
const LONG = [0, 0.2]
const DEVICES = { 'Roku Ultra 4850': 1, 'Roku Express 4K+': 1.4, 'five times slower than that': 5 }

const counts = { steps: 0, long: 0, calls: 0, products: 0 }
const proto = brs.Interpreter.prototype
for (const visit of ['visitVariable', 'visitLiteral', 'visitBinary', 'visitAssignment', 'visitIndexedGet', 'visitIndexedSet', 'visitDottedGet', 'visitArrayLiteral']) {
  const plain = proto[visit]
  proto[visit] = function (node) {
    counts.steps++
    const result = plain.call(this, node)
    if (visit === 'visitBinary' && result instanceof brs.Int64) counts.long++
    if (visit === 'visitArrayLiteral') counts.steps += result.elements.length
    return result
  }
}
const visitCall = proto.visitCall
proto.visitCall = function (node) {
  counts.calls++
  return visitCall.call(this, node)
}

const channel = new Channel()
// How many products there are says more about a change than any time.
const { callRaw } = brs.Callable.prototype
brs.Callable.prototype.callRaw = function (interpreter, ...args) {
  if (this.name === 'feMul' || this.name === 'feSquare') counts.products += this.name === 'feSquare' ? (args[1]?.getValue() ?? 1) : 1
  return callRaw.call(this, interpreter, ...args)
}

const k = (n) => Buffer.alloc(32, n)
const ch = Buffer.alloc(16, 7)
const seedKey = channel.callRaw('ed25519Key', k(1))
const other = channel.callRaw('ed25519Key', k(2))
const xpk = channel.call('x25519Public', k(3))
const signature = channel.call('ed25519Sign', seedKey, Buffer.from('m'))
const idk = channel.call('ed25519Key', k(1)).public
const share = channel.call('cpaceShare', Buffer.from('4M9X'), Buffer.alloc(64), ch, k(5).fill(1, 31))
channel.callRaw('ed25519Key', k(1))

const operations = {
  'X25519, one key exchange': () => channel.call('x25519', k(4), xpk),
  'Ed25519, a signature': () => channel.call('ed25519Sign', other, Buffer.alloc(100)),
  'Ed25519, a check': () => channel.call('ed25519Verify', idk, Buffer.from('m'), signature),
  'CPace, before pake.b': () => {
    channel.callRaw('cpacePeer', share)
    channel.call('cpaceShare', Buffer.from('4M9X'), Buffer.alloc(64), ch, k(6).fill(1, 31))
  },
  'CPace, after pake.b': () => channel.call('cpaceKey', k(6).fill(1, 31), channel.callRaw('cpacePeer', share), ch, share, share, Buffer.alloc(0), Buffer.alloc(0)),
  'ChaCha20-Poly1305, 300 bytes': () => channel.call('chachaPolySeal', k(1), Buffer.alloc(12), Buffer.alloc(0), Buffer.alloc(300)),
}

const table = {}
const costs = {}
for (const [name, run] of Object.entries(operations)) {
  Object.assign(counts, { steps: 0, long: 0, calls: 0, products: 0 })
  run()
  const [least, most] = LONG.map((extra) => (counts.steps * STEP + counts.calls * CALL + counts.long * extra) / 1000)
  costs[name] = [least, most]
  table[name] = {
    'field products': counts.products,
    steps: counts.steps,
    calls: counts.calls,
    ...Object.fromEntries(Object.entries(DEVICES).map(([device, factor]) => [device, `${Math.round(least * factor)} to ${Math.round(most * factor)} ms`])),
  }
}
console.table(table)

// What someone new waits for. The key pair of the handshake is made beforehand.
const scanned = ['X25519, one key exchange', 'X25519, one key exchange', 'X25519, one key exchange', 'Ed25519, a check']
const sums = {}
for (const [name, parts] of [['Someone new who scans', scanned], ['Someone new who types the code', [...scanned, 'CPace, before pake.b', 'CPace, after pake.b']]]) {
  const [least, most] = [0, 1].map((end) => parts.reduce((sum, part) => sum + costs[part][end], 0) / 1000)
  sums[name] = Object.fromEntries(Object.entries(DEVICES).map(([device, factor]) => [device, `${(least * factor).toFixed(1)} to ${(most * factor).toFixed(1)} s`]))
}
console.table(sums)
