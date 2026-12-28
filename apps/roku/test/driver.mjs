// The driver for spec/conformance (see DRIVER.md there): lines of JSON in, lines of JSON out.
import { createInterface } from 'node:readline'
import { Worker, isMainThread, parentPort } from 'node:worker_threads'
import { answer } from './functions.mjs'
import { Channel, fromBrs } from './host.mjs'
import { Receiver } from './receiver.mjs'
import { fastChannel } from './standins.mjs'

// With --fast, the receivers use the stand-ins for the arithmetic. The functions for the vectors never do.
const fast = process.argv.includes('--fast')

const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)

if (!isMainThread) {
  const channel = new Channel()
  parentPort.on('message', ({ id, ...request }) => parentPort.postMessage({ id, ...answer(channel, request) }))
} else {
  const receivers = new Map()
  let next = 1
  let channel
  const brs = () => (channel ??= fast ? fastChannel() : new Channel())

  // The interpreter is a few hundred times slower than a processor, so the functions run side by side.
  const workers = []
  let turn = 0
  const compute = (request) => {
    if (workers.length < 4) {
      const worker = new Worker(new URL(import.meta.url))
      worker.on('message', say)
      worker.on('error', (e) => {
        throw e
      })
      workers.push(worker)
    }
    workers[turn++ % workers.length].postMessage(request)
  }

  const policyOf = (p = {}) => ({ approval: p.approval ?? 'onscreen', rotateCode: p.rotateCode ?? true, remember: p.remember ?? true })

  const requests = {
    async 'receiver.start'(r) {
      const handle = next++
      const seed = (text) => Uint8Array.from(Buffer.from(text, 'hex'))
      const identity = brs().callRaw('identityFrom', r.identity ? seed(r.identity.idSeed) : crypto.getRandomValues(new Uint8Array(32)), r.identity ? seed(r.identity.staticKey) : crypto.getRandomValues(new Uint8Array(32)))
      const early = []
      let ready = false
      const emit = (x) => {
        const event = eventOf(x)
        if (!event) return
        if (ready) say({ ...event, handle })
        else early.push(event)
      }
      const options = {
        identity,
        name: r.name ?? 'Roku',
        app: 'contrail-roku/0.1.0',
        // Whatever the suite would like it to have, this receiver plays links.
        caps: { mime: r.caps?.mime ?? [], volume: r.caps?.volume ?? false, screen: { width: 1920, height: 1080 }, modes: ['url'] },
        policy: policyOf(r.policy),
        relay: r.relay === null ? null : brs().call('addressParse', r.relay),
        addresses: [],
        volume: { level: 100, muted: false },
        typedCodes: true,
      }
      const receiver = new Receiver(brs(), options, r.state, emit)
      const port = r.direct ? await receiver.takeDirect() : undefined
      if (port) receiver.do('rxSetAddresses', [`127.0.0.1:${port}`])
      receivers.set(handle, receiver)
      // Events carry the handle, so they come after the answer that names it.
      setImmediate(() => {
        ready = true
        for (const event of early) say({ ...event, handle })
      })
      return { handle, deviceId: fromBrs(identity).id, port }
    },
    'receiver.approve': (r, x) => void x.do('rxAnswer', r.approval, r.allow ? (r.remember === false ? 'once' : 'always') : 'no'),
    'receiver.policy': (r, x) => void x.do('rxSetPolicy', policyOf(r.policy)),
    'receiver.rotate': (r, x) => void x.do('rxRotate'),
    'receiver.end': (r, x) => void x.do('rxEndSession'),
    'receiver.player': (r, x) => void x.do('rxPlayer', Object.fromEntries(['state', 'position', 'duration', 'live', 'seekable', 'error'].filter((k) => r[k] !== undefined).map((k) => [k, r[k]]))),
    'receiver.stop': (r, x) => ({ state: x.stop() }),
  }

  function eventOf(x) {
    if (x.what === 'offer') return { event: 'offer', code: x.code?.join(' ') ?? null, url: x.url }
    if (x.what === 'prompt') return { event: 'approval', approval: x.id, name: x.name, method: 'screen' }
    if (x.what === 'promptClosed') return { event: 'approval.closed', approval: x.id }
    if (x.what === 'relay') return { event: 'online', online: x.state === 'online' }
    if (x.what === 'player') {
      const { what, ...order } = x
      return { event: 'player', ...order }
    }
    return null
  }

  for await (const line of createInterface({ input: process.stdin })) {
    const request = JSON.parse(line)
    const { id } = request
    if (request.do === 'hello') {
      say({ id, ok: true, name: 'contrail-roku', version: '0.1.0', roles: ['receiver'], vectors: true })
    } else if (requests[request.do]) {
      const receiver = receivers.get(request.handle)
      if (!receiver && request.do !== 'receiver.start') say({ id, ok: false, error: 'bad_request' })
      else say({ id, ok: true, ...(await requests[request.do](request, receiver)) })
    } else if (request.do.includes('receiver.') || request.do.includes('sender.')) {
      say({ id, ok: false, error: 'unknown' })
    } else {
      compute(request)
    }
  }
  for (const receiver of receivers.values()) receiver.stop()
  for (const worker of workers) await worker.terminate()
}
