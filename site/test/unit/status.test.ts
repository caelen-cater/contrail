import { expect, test } from 'bun:test'
import { WHERE, ask, words } from '../../src/status.ts'

const clock = (...times: number[]) => () => times.shift() ?? 0
const answering = (body: unknown, status = 200) => async (address: string) => {
  expect(address).toBe(WHERE)
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
}

test('a service that answers is said to answer, with how long it took and what it said', async () => {
  const asked = await ask(answering({ software: 'contrail-relay/0.1.0', protocol: [1], features: ['pair-code', 'turn', 'web'], codeLength: 6 }), clock(100, 184.4))
  expect(asked).toMatchObject({ kind: 'answers', ms: 84 })
  const told = words(asked)
  expect(told.good).toBe(true)
  expect(told.said).toBe('The service answers.')
  expect(told.facts[0]![1]).toStartWith('84 ms')
  expect(told.facts.map(([name]) => name)).toEqual(['It answered in', 'It speaks', 'Its codes have', 'Video that finds no direct way', 'It runs'])
  expect(told.facts[3]![1]).toContain('still encrypted')
  // The service only says so. Whether the server is really there, this page cannot find out.
  expect(told.facts[3]![1]).toContain('cannot try it')
})

test('a service without a server for video says so, and a slow one is called slow', async () => {
  const told = words(await ask(answering({ protocol: [1], features: ['pair-code'] }), clock(0, 2600)))
  expect(told.facts[0]![1]).toStartWith('2.6 seconds')
  expect(told.more).toContain('took its time')
  const video = told.facts.find(([name]) => name.startsWith('Video'))![1]
  expect(video).toContain('no server here')
  // Displays on Linux are the ones that need it most (relay/cloudflare/README.md, "TURN").
  expect(video).toContain('From another network')
  expect(told.facts.some(([name]) => name === 'Its codes have')).toBe(false)
})

test('something else at that address is not taken for the service', async () => {
  expect(words(await ask(answering('<html>Sign in to the Wi-Fi</html>'), clock(0, 5))).good).toBe(false)
  expect((await ask(answering({ hello: 1 }), clock(0, 5))).kind).toBe('strange')
})

test('each way of not answering has its own words, and none of them promises anything', async () => {
  const off = words(await ask(answering('', 503), clock(0, 5)))
  expect(off.said).toContain('switched off')
  const busy = words(await ask(answering('', 429), clock(0, 5)))
  expect(busy.said).toContain('turning questions away')
  expect(words(await ask(answering('', 500), clock(0, 5))).facts).toEqual([['It said', '500']])
  const failing = async (): Promise<Response> => { throw new TypeError('Failed to fetch') }
  expect(words(await ask(failing, clock(0, 5))).said).toBe('No answer from here.')
  expect(words(await ask(failing, clock(0, 5), false)).said).toBe('This device is not connected.')
  for (const told of [off, busy]) expect(told.good).toBe(false)
})

test('nothing it says uses a word that is not for people', async () => {
  const failing = async (): Promise<Response> => { throw new TypeError('x') }
  const all = [
    await ask(answering({ protocol: [1], features: ['turn'], codeLength: 6 }), clock(0, 9)), await ask(answering({ protocol: [1] }), clock(0, 9)),
    await ask(answering('x'), clock(0, 9)), await ask(answering('', 429), clock(0, 9)), await ask(answering('', 503), clock(0, 9)),
    await ask(answering('', 500), clock(0, 9)), await ask(failing, clock(0, 9)), await ask(failing, clock(0, 9), false),
  ]
  for (const asked of all) expect(JSON.stringify(words(asked))).not.toMatch(/\brelay|\bpeer|pairing|\bsession|\u2014/i)
})
