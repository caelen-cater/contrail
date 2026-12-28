// A week on the home screen in a minute. The clock is the test's, the engine is the BrightScript that ships,
// and the relay is a few lines in here that end the connection a few times a day and are sometimes not there.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fastChannel } from './standins.mjs'
import { fromBrs } from './host.mjs'

const SECOND = 1000
const HOUR = 3600 * SECOND
const STEP = 5 * SECOND
const DAYS = 7
const TTL = 600

let seed = 20261228
const chance = (one) => (seed = (seed * 48271) % 2147483647) % one === 0

test('after a week it is still there, with a code that works, and no bigger', { timeout: 300_000 }, () => {
  const brs = fastChannel()
  const identity = brs.callRaw('identityFrom', new Uint8Array(32).fill(1), new Uint8Array(32).fill(2))
  const rx = brs.callRaw('rxNew', {
    identity, name: 'Kitchen TV', app: 'test/1', caps: { modes: ['url'], mime: ['video/mp4'], screen: { width: 1920, height: 1080 }, volume: false },
    policy: { approval: 'onscreen', rotateCode: true, remember: true }, relay: brs.callRaw('addressParse', 'contrail.sh'), addresses: [],
    volume: { level: 100, muted: false }, typedCodes: true,
  }, null, 0n, BigInt(Date.UTC(2026, 11, 28)))

  let now = 0
  let up = true
  let socket = 0
  let seq = 0
  let connections = 0
  let shown = null
  let granted = null
  let served = 0
  const codes = new Set()
  const wall = () => Date.UTC(2026, 11, 28) + now
  const call = (name, ...args) => brs.callRaw(name, rx, BigInt(now), ...args)
  const say = (type, body, to = '') => {
    const envelope = { v: 1, from: 'relay', to, type, seq: BigInt(++seq), ch: null, body: brs.call('cborEncode', body) }
    call('rxBinary', socket, brs.call('envelopeEncode', envelope))
  }
  const id = fromBrs(identity).id

  function answer(x) {
    if (x.what === 'open') {
      socket = x.socket
      connections++
      if (!up) return call('rxClosed', x.socket, 0)
      call('rxOpened', x.socket)
      say('relay.challenge', { nonce: new Uint8Array(32).fill(seq % 256), time: BigInt(wall()), host: 'contrail.sh', proto: [1] })
    } else if (x.what === 'send' && x.text === 'ping') call('rxText', x.socket, 'pong')
    else if (x.what === 'send') {
      const { type } = brs.call('envelopeDecode', x.bytes)
      const token = { token: `t${seq}`, expires: BigInt(wall() + HOUR) }
      if (type === 'relay.auth') say('relay.ready', { ...token, ping: 30, peers: [] }, id)
      else if (type === 'relay.token') say('relay.token', token, id)
    } else if (x.what === 'post') {
      const { renew } = JSON.parse(x.body)
      // Now and then it has forgotten the code, as after a restart of the relay.
      const code = renew && !chance(40) ? renew : `${'ACDEFGHJKM'[served % 10]}${'2345679'[served % 7]}`
      served++
      granted = { code, until: now + TTL * SECOND }
      call('rxPosted', x.id, 200, 0, JSON.stringify({ code, ttl: TTL }))
    } else if (x.what === 'offer') {
      shown = x
      if (x.code) codes.add(x.code.join(''))
    }
  }

  const weight = () => JSON.stringify(fromBrs(rx), (_, value) => (typeof value === 'bigint' ? String(value) : value)).length
  let early = 0
  let offline = 0
  for (; now < DAYS * 24 * HOUR; now += STEP) {
    if (up ? chance(5000) : chance(120)) {
      up = !up
      if (!up) call('rxClosed', socket, 0)
    } else if (up && chance(4000)) call('rxClosed', socket, 1001)
    call('rxTick')
    for (let round = 0; round < 20; round++) {
      const out = fromBrs(brs.callRaw('rxTakeOut', rx))
      if (!out.length) break
      out.forEach(answer)
    }
    if (shown?.problem === 'offline') offline += STEP
    else if (shown?.code && up) assert.ok(granted.until > now, `The code on the screen had run out after ${now / HOUR} hours`)
    if (now === 24 * HOUR) early = weight()
  }
  up = true
  for (let i = 0; i < 40; i++, now += STEP) {
    call('rxTick')
    for (let round = 0; round < 20; round++) fromBrs(brs.callRaw('rxTakeOut', rx)).forEach(answer)
  }
  console.log(`${connections} connections, ${served} requests for a code, ${codes.size} codes, ${(offline / HOUR).toFixed(1)} hours without a relay, state of ${early} bytes after a day and ${weight()} after ${DAYS}`)
  assert.equal(shown.problem, null)
  assert.equal(shown.code[0], granted.code)
  assert.ok(connections > 20 && codes.size > 5)
  assert.ok(weight() < early * 1.1 + 500, `The state grew from ${early} to ${weight()} bytes`)
})
