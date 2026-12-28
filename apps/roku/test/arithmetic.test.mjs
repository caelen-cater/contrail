// The arithmetic under the cryptography, against BigInt and @noble's libraries, and the interpreter against
// what Roku documents: a wrong interpreter would hide mistakes.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { ed25519, ristretto255_hasher, x25519 } from '@noble/curves/ed25519.js'
import { sha512 } from '@noble/hashes/sha2.js'
import { Channel, brs, files, fromBrs, root } from './host.mjs'

const channel = new Channel()
let probes = 0
const evaluate = (expression) => {
  // Another name each time, because the interpreter keeps the first function of a name.
  const name = `probe${++probes}`
  channel.load(`function ${name}() as dynamic\n    return ${expression}\nend function`, name)
  let x = channel.callRaw(name)
  if (brs.isUnboxable(x)) x = x.unbox()
  return x instanceof brs.Int64 ? BigInt(x.getValue().toString()) : fromBrs(x)
}

test('integers behave as Roku documents them', () => {
  // docs/references/brightscript/language/expressions-variables-types: LongInteger is 64 bits, signed.
  assert.equal(evaluate('9223372036854775807&'), 2n ** 63n - 1n)
  assert.equal(evaluate('&hFEDCBA9876543210&'), BigInt.asIntN(64, 0xfedcba9876543210n))
  // "The result will have the same degree of precision as the most precise operand."
  assert.equal(evaluate('&h7FFFFFFF * 4294967297&'), 2147483647n * 4294967297n)
  assert.equal(evaluate('2147483647& * 4294967298& + 1&'), 2n ** 63n - 1n)
  assert.equal(evaluate('4611686018427387905& \\ 67108864&'), 4611686018427387905n / 67108864n)
  assert.equal(evaluate('9223372036854775807& \\ 3&'), (2n ** 63n - 1n) / 3n)
  assert.equal(evaluate('4611686018427387905& and 67108863&'), 1n)
  assert.equal(evaluate('9223372036854775807& and 4611686018427387904&'), 2n ** 62n)
  // "Right shifting treats the value as an unsigned integer, e.g. &hFFFFFFFF >> 1 is equal to &h7FFFFFFF."
  assert.equal(evaluate('&hFFFFFFFF >> 1'), 0x7fffffff)
  assert.equal(evaluate('1 << 31'), -(2 ** 31))
  assert.equal(evaluate('&hFFFFFFFF'), -1)
  // Not documented for +, and measured on a device for ^ (brs-engine, pow-type-probe). ChaCha20 counts on it,
  // and the channel tests it at every start.
  assert.equal(evaluate('&h7FFFFFFF + 1'), -(2 ** 31))
  assert.throws(() => evaluate('1& << 3'), /LongInteger was shifted/)
})

test('no whole number in the channel is a Double by accident', () => {
  // A decimal constant of ten digits or more is one, unless it ends in "&".
  for (const file of files(join(root, 'channel'))) {
    assert.doesNotMatch(readFileSync(file, 'utf8').replace(/"[^"]*"|'.*/g, ''), /(?<![\w.&])\d{10,}(?!&|\d)/, file)
  }
})

const P = 2n ** 255n - 19n
const SHIFTS = [0, 26, 51, 77, 102, 128, 153, 179, 204, 230].map(BigInt)
const value = (limbs) => limbs.reduce((sum, limb, i) => sum + (limb << SHIFTS[i]), 0n)
const read = (x) => value(x.elements.map((v) => BigInt(v.getValue().toString())))
const mod = (x) => ((x % P) + P) % P
const limbsOf = (x) => SHIFTS.map((shift, i) => BigInt.asUintN(i % 2 ? 25 : 26, x >> shift))
/** Every limb as large as field.brs lets a tight element have, times n. */
const largest = (n) => SHIFTS.map((_, i) => BigInt(n) * ((1n << (i % 2 ? 25n : 26n)) + (i === 1 ? 1n << 18n : 0n)))
const random = () => limbsOf(BigInt(`0x${randomBytes(32).toString('hex')}`) % P)

test('field elements, with the largest limbs there can be', () => {
  const pairs = [[largest(5), largest(3)], [largest(3), largest(5)], [largest(7), largest(2)], [largest(1), largest(1)]]
  for (let i = 0; i < 12; i++) pairs.push([random(), random()])
  pairs.push([limbsOf(0n), random()], [limbsOf(P - 1n), limbsOf(P - 1n)])
  for (const [f, g] of pairs) {
    const [x, y] = [value(f), value(g)]
    assert.equal(mod(read(channel.callRaw('feMul', f, g))), mod(x * y))
  }
  for (const f of [largest(3), largest(1), random(), random(), limbsOf(P - 1n), limbsOf(0n)]) {
    assert.equal(mod(read(channel.callRaw('feSquare', f))), mod(value(f) ** 2n))
    assert.equal(mod(read(channel.callRaw('feSquare', f, 3))), mod(value(f) ** 8n))
    assert.equal(mod(read(channel.callRaw('feSmall', f, 121665n))), mod(value(f) * 121665n))
  }
  for (let i = 0; i < 4; i++) {
    const [f, g] = [random(), random()]
    assert.equal(mod(read(channel.callRaw('feAdd', f, g))), mod(value(f) + value(g)))
    assert.equal(mod(read(channel.callRaw('feSub', f, g))), mod(value(f) - value(g)))
    assert.equal(mod(read(channel.callRaw('feNeg', f))), mod(-value(f)))
  }
})

test('a product of tight limbs stays tight', () => {
  for (const [f, g] of [[largest(5), largest(3)], [random(), random()]]) {
    const limbs = channel.callRaw('feMul', f, g).elements.map((v) => BigInt(v.getValue().toString()))
    limbs.forEach((limb, i) => assert.ok(limb >= 0n && limb <= largest(1)[i], `limb ${i} is ${limb}`))
  }
})

test('one encoding for each element', () => {
  const little = (x) => Buffer.from(x.toString(16).padStart(64, '0'), 'hex').reverse()
  for (const x of [0n, 1n, 18n, 19n, P - 1n, P, P + 1n, P + 18n, 2n ** 255n - 1n, 2n ** 254n]) {
    const b = little(x)
    assert.equal(channel.call('feIsCanonical', b), x < P, `${x}`)
    assert.deepEqual(channel.call('feToBytes', channel.callRaw('feFromBytes', b)), little(mod(x)))
  }
  assert.deepEqual(channel.call('feToBytes', largest(7)), little(mod(value(largest(7)))))
})

test('numbers modulo the order of the group', () => {
  const L = ed25519.Point.Fn.ORDER
  const big = (b) => BigInt(`0x${Buffer.from(b).reverse().toString('hex') || '0'}`)
  const ones = Buffer.alloc(64, 255)
  for (const a of [randomBytes(64), randomBytes(32), ones, Buffer.alloc(64)]) {
    assert.equal(big(channel.call('scalarReduce', a)), big(a) % L)
    for (const [b, c] of [[randomBytes(32), randomBytes(32)], [ones.subarray(32), ones.subarray(32)]]) {
      assert.equal(big(channel.call('scalarMulAdd', a, b, c)), (big(a) * big(b) + big(c)) % L)
    }
  }
  for (const [x, valid] of [[L - 1n, true], [L, false], [L + 1n, false], [0n, true]]) {
    assert.equal(channel.call('scalarIsCanonical', Buffer.from(x.toString(16).padStart(64, '0'), 'hex').reverse()), valid)
  }
})

test('X25519, Ed25519 and ristretto255 agree with another implementation', () => {
  const [a, b] = [randomBytes(32), randomBytes(32)]
  assert.deepEqual(channel.call('x25519', a, x25519.getPublicKey(b)), Buffer.from(x25519.getSharedSecret(a, x25519.getPublicKey(b))))
  // u = 0 and other points of small order give zero, which whoever calls refuses.
  assert.ok(channel.call('x25519', a, Buffer.alloc(32)).every((x) => x === 0))

  const message = randomBytes(77)
  const key = channel.callRaw('ed25519Key', a)
  const signature = channel.call('ed25519Sign', key, message)
  assert.deepEqual(signature, Buffer.from(ed25519.sign(message, a)))
  assert.equal(channel.call('ed25519Verify', ed25519.getPublicKey(b), message, ed25519.sign(message, b)), true)
  assert.equal(channel.call('ed25519Verify', ed25519.getPublicKey(a), message, ed25519.sign(message, b)), false)

  const hash = sha512(message)
  const point = channel.callRaw('ristrettoFromHash', hash)
  assert.deepEqual(channel.call('ristrettoEncode', point), Buffer.from(ristretto255_hasher.deriveToCurve(hash).toBytes()))
  const encoded = channel.call('ristrettoEncode', point)
  assert.deepEqual(channel.call('ristrettoEncode', channel.callRaw('ristrettoDecode', encoded)), encoded)
})
