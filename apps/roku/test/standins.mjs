// Fast stand-ins, on @noble's libraries, for the functions that take nearly all the time. They are for tests of
// everything above them: with the interpreter's own arithmetic a handshake takes seconds, and the suite waits
// for five. The vectors and test/arithmetic.mjs run the BrightScript that ships, never these.
import { ed25519, ristretto255, ristretto255_hasher, x25519 } from '@noble/curves/ed25519.js'
import { sha512 } from '@noble/hashes/sha2.js'
import { chacha20 } from '@noble/ciphers/chacha.js'
import { poly1305 } from '@noble/ciphers/_poly1305.js'
import { Channel, brs, forbidOverflow, fromBrs, toBrs } from './host.mjs'

const L = 2n ** 252n + 27742317777372353535851937790883648493n
const scalar = (b) => BigInt(`0x${Buffer.from(b).reverse().toString('hex')}`) % L
const bytes = (x) => new Uint8Array(x)
const guarded = (f) => (...args) => {
  try {
    return f(...args)
  } catch {
    return null
  }
}

/** Length-prefixed parts one after the other. All of them are shorter than 128 bytes, or the channel input. */
const put = (parts) => Buffer.concat(parts.flatMap((b) => [Buffer.from(b.length < 128 ? [b.length] : [(b.length & 127) | 128, b.length >> 7]), b]))

function generator(prs, ci, sid) {
  const dsi = Buffer.from('CPaceRistretto255')
  const pad = Buffer.alloc(Math.max(0, 127 - (prs.length + 1) - (dsi.length + 1)))
  return ristretto255_hasher.deriveToCurve(sha512(put([dsi, prs, pad, ci, sid])))
}

const standins = {
  x25519: (secret, point) => guarded(() => x25519.scalarMult(bytes(secret), bytes(point)))() ?? new Uint8Array(32),
  ed25519Key: (seed) => ({ seed, public: ed25519.getPublicKey(bytes(seed)) }),
  ed25519Sign: (key, message) => ed25519.sign(bytes(message), bytes(key.seed)),
  ed25519Verify: (key, message, signature) => guarded(() => ed25519.verify(bytes(signature), bytes(message), bytes(key), { zip215: false }))() ?? false,
  cpaceShare: (prs, ci, sid, y) => generator(prs, ci, sid).multiply(scalar(y)).toBytes(),
  cpacePeer: guarded((share) => (ristretto255.Point.fromBytes(bytes(share)).is0() ? null : bytes(share))),
  cpaceKey: (y, peer, sid, a, b, ada, adb) => {
    const k = ristretto255.Point.fromBytes(bytes(peer)).multiply(scalar(y)).toBytes()
    return sha512(put([Buffer.from('CPaceRistretto255_ISK'), sid, k, a, ada, b, adb]))
  },
  chacha20Stream: (key, nonce, counter, count) => chacha20(bytes(key), bytes(nonce), new Uint8Array(64 * count), undefined, counter),
  poly1305: (key, parts) => poly1305(Buffer.concat(parts.map((p) => Buffer.concat([p, Buffer.alloc((16 - (p.length % 16)) % 16)]))), bytes(key).subarray(0, 32)),
}

/** The channel with its slowest functions replaced. The rest of it may not leave 32 bits. */
export function fastChannel() {
  forbidOverflow()
  const channel = new Channel()
  for (const [name, f] of Object.entries(standins)) {
    const signature = {
      args: Array.from({ length: f.length || 1 }, (_, i) => new brs.StdlibArgument(`a${i}`, brs.ValueKind.Dynamic)),
      returns: brs.ValueKind.Dynamic,
    }
    const impl = (_, ...values) => toBrs(f(...values.map(fromBrs)))
    channel.interpreter.environment.define(brs.Scope.Module, name, new brs.Callable(name, { signature, impl }))
  }
  return channel
}
