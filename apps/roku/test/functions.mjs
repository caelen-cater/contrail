// The stateless functions of spec/conformance/DRIVER.md, on the channel's own BrightScript.
// A receiver never reads a link or a typed code, so the channel has nothing for link.parse and code.parse.

import { fromBrs } from './host.mjs'

const hex = (text) => Uint8Array.from(Buffer.from(text, 'hex'))

/** JSON with { "$bytes": hex } to values for the interpreter, and back. */
export function fromWire(x) {
  if (Array.isArray(x)) return x.map(fromWire)
  if (x && typeof x === 'object') {
    if (typeof x.$bytes === 'string') return hex(x.$bytes)
    return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, fromWire(v)]))
  }
  return x
}
export function toWire(x) {
  if (Buffer.isBuffer(x)) return { $bytes: x.toString('hex') }
  if (Array.isArray(x)) return x.map(toWire)
  if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, toWire(v)]))
  return x
}

const present = (map) => Object.fromEntries(Object.entries(map).filter(([, v]) => v !== null))

class Refused extends Error {}
const need = (x) => {
  if (x === null) throw new Refused('bad_request')
  return x
}

export const functions = {
  identity(brs, r) {
    const id = need(brs.call('identityFrom', hex(r.idSeed), hex(r.staticKey)))
    return {
      idk: id.idk.toString('hex'),
      xpk: id.xpk.toString('hex'),
      deviceId: id.id,
      fingerprint: brs.call('keyFingerprint', id.idk),
      proof: id.proof.toString('hex'),
    }
  },
  verify_proof: (brs, r) => ({ valid: brs.call('proofIsValid', hex(r.idk), hex(r.xpk), hex(r.proof)) }),
  relay_auth: (brs, r) => ({
    sig: brs.call('relayAuthSign', brs.call('ed25519Key', hex(r.idSeed)), r.host, r.room, r.role, hex(r.nonce)).toString('hex'),
  }),
  'envelope.encode': (brs, r) => ({ bytes: brs.call('envelopeEncode', fromWire(r.envelope)).toString('hex') }),
  'envelope.decode': (brs, r) => ({ envelope: toWire(present(need(brs.call('envelopeDecode', hex(r.bytes))))) }),
  'message.encode': (brs, r) => ({ bytes: brs.call('messageEncode', fromWire(r.message)).toString('hex') }),
  'message.decode': (brs, r) => ({ message: toWire(present(need(brs.call('messageDecode', hex(r.bytes))))) }),
  'link.build': (brs, r) => ({
    url: brs.call('linkBuild', r.deviceId, r.relay === null ? null : need(brs.call('addressParse', r.relay)), r.direct, hex(r.secret)),
  }),
  'relay.host_value': (brs, r) => ({ host: brs.call('addressHostValue', need(brs.call('addressParse', r.relay))) }),
  psk: (brs, r) => ({ psk: need(brs.call('pskFrom', r.kind, hex(r.ikm))).toString('hex') }),
  'cpace.ci': (brs, r) => ({ ci: brs.call('cpaceChannel', r.sender, r.receiver, r.public).toString('hex') }),
  cpace(brs, r) {
    const [scalar, sid] = [hex(r.scalar), hex(r.sid)]
    const peer = need(brs.call('cpacePeer', hex(r.peer)) && brs.callRaw('cpacePeer', hex(r.peer)))
    const share = brs.call('cpaceShare', hex(r.prs), hex(r.ci), sid, scalar)
    const [a, b] = r.role === 'a' ? [share, hex(r.peer)] : [hex(r.peer), share]
    const isk = brs.call('cpaceKey', scalar, peer, sid, a, b, hex(r.ada ?? ''), hex(r.adb ?? ''))
    return { share: share.toString('hex'), isk: isk.toString('hex') }
  },
  noise(brs, r) {
    const pair = (secret) => ({ secret: hex(secret), public: brs.call('x25519Public', hex(secret)) })
    const prologue = brs.call('noisePrologue', r.p, r.sender, r.receiver, hex(r.ch))
    const sides = [r.initiator, r.responder].map((side, i) => {
      const remote = r.p === 'ik' && i === 0 ? pair(r.responder.static).public : null
      return brs.callRaw('noiseStart', r.p, i === 0, prologue, pair(side.static), pair(side.ephemeral), remote, r.psk ? hex(r.psk) : null)
    })
    need(fromBrs(sides[0]))
    const payloads = [[...r.initiator.payloads], [...r.responder.payloads]]
    const messages = []
    for (let turn = 0; !brs.call('noiseIsDone', sides[0]) || !brs.call('noiseIsDone', sides[1]); turn ^= 1) {
      const payload = hex(payloads[turn].shift())
      const message = brs.call('noiseWrite', sides[turn], payload)
      messages.push(message.toString('hex'))
      const read = brs.call('noiseRead', sides[turn ^ 1], message)
      if (!read?.equals(payload)) throw new Error('The other side did not read the payload')
    }
    const hash = (side) => fromBrs(side).h.toString('hex')
    if (hash(sides[0]) !== hash(sides[1])) throw new Error('The two sides have different hashes')
    const transports = sides.map((side) => brs.callRaw('noiseTransport', side))
    const transport = [0, 1].map((i) => {
      const sealed = brs.call('transportSeal', transports[i], Buffer.from('hello')).body
      if (brs.call('transportOpen', transports[i ^ 1], 0, sealed)?.toString() !== 'hello') throw new Error('hello did not arrive')
      return sealed.toString('hex')
    })
    return { messages, hash: hash(sides[0]), transport }
  },
}

/** Runs a request. Answers as DRIVER.md has it. */
export function answer(brs, request) {
  const fn = functions[request.do]
  if (!fn) return { ok: false, error: 'unknown' }
  try {
    return { ok: true, ...fn(brs, request) }
  } catch (e) {
    if (e instanceof Refused) return { ok: false, error: e.message }
    throw e
  }
}
