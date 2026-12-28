// Runs the channel's receiver engine in Node. The engine is the BrightScript that ships. What is a stand-in
// here is everything around it: Node's WebSockets and fetch for roWebSocket, roStreamSocket and roUrlTransfer,
// a timer for the loop of ReceiverTask, and the suite for the player and for the person with the remote.
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { fromBrs } from './host.mjs'

const { WebSocket, WebSocketServer } = createRequire(import.meta.url)('ws')

export class Receiver {
  /** options are those of rxNew. With direct, it also takes connections from the network, on this.port. */
  static async start(brs, { direct, ...options }, kept, emit) {
    const http = direct ? createServer() : null
    if (http) {
      await new Promise((resolve) => http.listen(0, resolve))
      options.addresses = [`127.0.0.1:${http.address().port}`]
    }
    return new Receiver(brs, options, kept, emit, http)
  }

  constructor(brs, options, kept, emit, http) {
    if (http) this.takeDirect(http)
    this.brs = brs
    this.emit = emit
    this.sockets = new Map()
    this.start = performance.now()
    this.rx = brs.callRaw('rxNew', options, kept ?? null, 0n, BigInt(Date.now()))
    this.drain()
    this.timer = setInterval(() => this.tick(), 100)
  }

  now() {
    return BigInt(Math.trunc(performance.now() - this.start))
  }

  do(name, ...args) {
    if (this.stopped) return
    const result = this.brs.call(name, this.rx, this.now(), ...args)
    this.drain()
    return result
  }

  tick() {
    this.do('rxTick')
    // As in ReceiverTask: one piece of work for later, while nobody waits.
    if (!this.stopped) this.brs.call('rxIdle', this.rx)
  }

  drain() {
    const out = fromBrs(this.brs.callRaw('rxTakeOut', this.rx))
    for (const x of out) this.perform(x)
  }

  perform(x) {
    if (x.what === 'open') this.open(x.socket, x.url)
    else if (x.what === 'send') this.sockets.get(x.socket)?.send(x.bytes ?? x.text)
    else if (x.what === 'close') {
      const ws = this.sockets.get(x.socket)
      this.sockets.delete(x.socket)
      ws?.close(x.code)
    } else if (x.what === 'post') this.post(x)
    else if (x.what === 'store') this.kept = x.text
    else this.emit(x)
  }

  open(id, url) {
    const ws = new WebSocket(url)
    this.sockets.set(id, ws)
    ws.on('open', () => this.sockets.get(id) === ws && this.do('rxOpened', id))
    this.listen(id, ws)
  }

  listen(id, ws) {
    const mine = () => this.sockets.get(id) === ws
    ws.on('message', (data, binary) => mine() && (binary ? this.do('rxBinary', id, data) : this.do('rxText', id, data.toString())))
    ws.on('close', (code) => {
      if (!mine()) return
      this.sockets.delete(id)
      this.do('rxClosed', id, code === 1006 || code === 1005 ? 0 : code)
    })
    ws.on('error', () => {})
  }

  async post(x) {
    const answer = await fetch(x.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${x.token}` },
      body: x.body,
    }).then(
      async (r) => [r.status, Number(r.headers.get('retry-after') ?? 0), await r.text()],
      () => [0, 0, ''],
    )
    this.do('rxPosted', x.id, ...answer)
  }

  takeDirect(http) {
    this.http = http
    this.port = http.address().port
    new WebSocketServer({ server: http, path: '/v1/ws' }).on('connection', (ws) => {
      const id = this.do('rxAcceptDirect')
      if (!id) return ws.close(4008)
      this.sockets.set(id, ws)
      this.listen(id, ws)
    })
  }

  stop() {
    if (this.stopped) return this.kept
    clearInterval(this.timer)
    this.do('rxShutDown')
    this.stopped = true
    this.http?.close()
    for (const ws of this.sockets.values()) ws.close()
    return this.kept
  }
}
