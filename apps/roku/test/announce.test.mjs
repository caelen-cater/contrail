// What the channel says over multicast DNS, read and asked with another implementation (dns-packet). The socket is
// not tested here or in the simulator, which has no multicast.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import packet from 'dns-packet'
import { Channel } from './host.mjs'

const channel = new Channel()
const about = {
  name: 'Kitchen TV', id: 'mfrggzdfmztwq2lknnwg', host: '192.168.178.120', port: 27272,
  texts: ['v=1', 'id=mfrggzdfmztwq2lknnwg', 'n=Kitchen TV', 'fp=47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU', 'c=url', 'r=contrail.sh', 'pc=K7'],
}
const instance = 'Kitchen TV._contrail._tcp.local'
const host = 'contrail-mfrggzdf.local'
const read = (bytes) => channel.call('dnsRead', new Uint8Array(bytes))
const ask = (questions, { more = {}, direct = false } = {}) => {
  const answer = channel.call('dnsAnswer', read(packet.encode({ type: 'query', questions, ...more })), about, 'Kitchen TV', direct)
  return answer && packet.decode(Buffer.from(answer))
}
const kinds = (message) => message.answers.map(({ type }) => type)

test('the announcement says where the display is, and what section 7 wants', () => {
  const message = packet.decode(Buffer.from(channel.call('dnsMessage', [], channel.call('dnsRecords', about, 'Kitchen TV', 120))))
  assert.equal(message.type, 'response')
  assert.equal(message.flag_aa, true)
  const [ptr, srv, txt, a, services] = message.answers
  assert.deepEqual([ptr.name, ptr.type, ptr.data, ptr.ttl, ptr.flush], ['_contrail._tcp.local', 'PTR', instance, 120, false])
  assert.deepEqual([srv.name, srv.type, srv.data.target, srv.data.port, srv.flush], [instance, 'SRV', host, 27272, true])
  assert.deepEqual([txt.name, txt.type, txt.data.map(String)], [instance, 'TXT', about.texts])
  assert.deepEqual([a.name, a.type, a.data], [host, 'A', '192.168.178.120'])
  assert.deepEqual([services.name, services.data], ['_services._dns-sd._udp.local', '_contrail._tcp.local'])
})

test('the relay is named as section 5.1 has it, so that a sender finds the right door', () => {
  const said = (relay) => {
    const rx = { id: about.id, name: about.name, relay: relay && channel.call('addressParse', relay), code: { public: 'K7' }, budget: { left: 10 } }
    return channel.call('announceTexts', rx, 'fp')
  }
  assert.deepEqual(said('contrail.sh'), ['v=1', `id=${about.id}`, 'n=Kitchen TV', 'fp=fp', 'c=url', 'r=contrail.sh', 'pc=K7'])
  assert.ok(said('http://192.168.1.5:8080').includes('r=http://192.168.1.5:8080'))
  assert.ok(said('https://192.168.1.5:8443').includes('r=192.168.1.5:8443'))
  assert.ok(said('localhost:8080').includes('r=localhost:8080'))
  assert.ok(!said(null).some((text) => text.startsWith('r=')))
})

test('questions are answered when they are about this display', () => {
  assert.deepEqual(kinds(ask([{ name: '_contrail._tcp.local', type: 'PTR' }])), ['PTR', 'SRV', 'TXT', 'A'])
  assert.deepEqual(kinds(ask([{ name: '_CONTRAIL._tcp.LOCAL', type: 'ANY' }])), ['PTR', 'SRV', 'TXT', 'A'])
  assert.deepEqual(kinds(ask([{ name: instance, type: 'SRV' }])), ['SRV', 'A'])
  assert.deepEqual(kinds(ask([{ name: host, type: 'A' }])), ['A'])
  assert.deepEqual(kinds(ask([{ name: '_services._dns-sd._udp.local', type: 'PTR' }])), ['PTR'])
  assert.equal(ask([{ name: '_airplay._tcp.local', type: 'PTR' }]), null)
  assert.equal(ask([{ name: host, type: 'AAAA' }]), null)
})

test('nobody is told what they say they know', () => {
  const known = (ttl) => ({ more: { answers: [{ name: '_contrail._tcp.local', type: 'PTR', ttl, data: instance }] } })
  assert.equal(ask([{ name: '_contrail._tcp.local', type: 'PTR' }], known(100)), null)
  assert.ok(ask([{ name: '_contrail._tcp.local', type: 'PTR' }], known(20)))
})

test('an ordinary resolver gets its question and its number back, for ten seconds', () => {
  const answer = ask([{ name: '_contrail._tcp.local', type: 'PTR' }], { more: { id: 48879 }, direct: true })
  assert.equal(answer.id, 48879)
  assert.equal(answer.questions[0].name, '_contrail._tcp.local')
  assert.ok(answer.answers.every(({ ttl, flush }) => ttl === 10 && !flush))
})

test('a name that is taken is noticed, in shortened messages too', () => {
  const srv = (name, target, ttl = 120) => packet.encode({ type: 'response', answers: [{ name, type: 'SRV', ttl, data: { port: 1, target } }] })
  const taken = (bytes) => channel.call('dnsTakesName', read(bytes), about, 'Kitchen TV')
  assert.equal(taken(srv(instance, 'someone-else.local')), true)
  assert.equal(taken(srv('kitchen tv._contrail._tcp.local', 'someone-else.local')), true)
  assert.equal(taken(srv(instance, host)), false)
  assert.equal(taken(srv(instance, 'someone-else.local', 0)), false)
  assert.equal(taken(srv('Den._contrail._tcp.local', 'someone-else.local')), false)
  // PTR _contrail._tcp.local -> "Kitchen TV" + the name before, and an SRV whose name is that.
  const b = Buffer.concat([
    Buffer.from('000084000000000200000000', 'hex'),
    Buffer.from('\x09_contrail\x04_tcp\x05local\0'), Buffer.from('000c00010000119400', 'hex'), Buffer.from([13]), Buffer.from('\x0aKitchen TV\xc0\x0c', 'latin1'),
    Buffer.from([0xc0, 12 + 22 + 10]), Buffer.from('00210001000000780008000000000001c016', 'hex'),
  ])
  const message = read(b)
  assert.deepEqual(message.records[0].target, ['Kitchen TV', '_contrail', '_tcp', 'local'])
  assert.deepEqual(message.records[1].name, ['Kitchen TV', '_contrail', '_tcp', 'local'])
  assert.deepEqual(message.records[1].target, ['_tcp', 'local'])
  assert.equal(channel.call('announceLabel', 'Kitchen TV', 1), 'Kitchen TV (2)')
})

test('a long name is cut between two characters', () => {
  const label = channel.call('announceLabel', 'ö'.repeat(40), 0)
  assert.equal(label, 'ö'.repeat(31))
  assert.equal(Buffer.byteLength(channel.call('announceLabel', 'ö'.repeat(40), 11)), 63)
})

test('garbage does no harm', () => {
  const good = packet.encode({ type: 'query', questions: [{ name: '_contrail._tcp.local', type: 'PTR' }], answers: [{ name: '_contrail._tcp.local', type: 'PTR', ttl: 9, data: instance }] })
  for (let cut = 0; cut < good.length; cut++) assert.equal(read(good.subarray(0, cut)), null, `cut at ${cut}`)
  // A name that points to itself.
  assert.equal(read(Buffer.from('000000000001000000000000c00c00010001', 'hex')), null)
  let seed = 7
  const random = () => (seed = (seed * 48271) % 2147483647)
  for (let i = 0; i < 600; i++) {
    const bad = Buffer.from(good)
    for (let n = 0; n < 3; n++) bad[random() % bad.length] = random() % 256
    const message = read(bad)
    if (message) channel.call('dnsAnswer', message, about, 'Kitchen TV', true)
  }
})
