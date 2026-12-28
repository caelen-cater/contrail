/** Runs one engine link: gives it sockets, HTTP and a clock, and passes on what it says. */
import { core, type Body, type IceServers, type LinkEvent, type Output, type Target } from './core.ts'
import { Emitter } from './emitter.ts'
import { ContrailError, type FailureReason } from './error.ts'
import { seconds } from './network.ts'

const HTTP_LIMIT = 15_000

type Named<E extends LinkEvent['event']> = Extract<LinkEvent, { event: E }>

export type LinkEvents = { [E in LinkEvent['event']]: Named<E> } & {
  save: Extract<Output, { do: 'save' }>
  forget: { receiver: string }
  /** The relay has not let a socket in, and there is no other way to the display at the moment. The engine goes on trying. */
  refused: { relay: string }
}

interface Waiting {
  resolve(answer: { type: string; body: Body }): void
  reject(error: ContrailError): void
}

export class LinkDriver extends Emitter<LinkEvents> {
  readonly #link: core.Link
  readonly #sockets = new Map<number, WebSocket>()
  readonly #waiting = new Map<number, Waiting>()
  /** The relay that this link goes over, once it has been tried. */
  relay: string | null = null
  /** What the relay said when it last ended a socket. */
  goodbye: number | undefined
  #timer: ReturnType<typeof setTimeout> | undefined
  #pumping = false
  #ending = false
  #over = false
  readonly #wake = () => document.visibilityState === 'visible' && this.#do(now => this.#link.hurry(now))

  constructor(identity: Uint8Array, name: string, app: string, target: Target) {
    super()
    this.#link = new core.Link(identity, name, app, target, performance.now())
    document.addEventListener('visibilitychange', this.#wake)
    addEventListener('online', this.#wake)
    // Whoever made this has to be able to listen before the first event.
    queueMicrotask(() => this.#pump())
  }

  /** Sends a request. Rejects with a reason when the display refuses or stays silent. */
  request(type: string, body: Body = {}): Promise<{ type: string; body: Body }> {
    if (this.#over) return Promise.reject(new ContrailError('unexpected', { message: 'the link has ended' }))
    return new Promise((resolve, reject) => {
      const id = this.#link.send(performance.now(), type, body)
      this.#waiting.set(id, { resolve, reject })
      this.#pump()
    })
  }

  /** Sends something that has no answer. */
  tell(type: string, body: Body): void {
    if (!this.#over) this.#do(now => this.#link.send(now, type, body))
  }

  iceServers(): Promise<IceServers> {
    return new Promise(resolve => {
      const stop = this.on('ice-servers', ({ servers, ttl }) => {
        stop()
        resolve({ servers, ttl, at: performance.now() })
      })
      this.#do(now => this.#link.fetchIceServers(now))
    })
  }

  /** From now on. A display that has let us in hears it at once, and any other when it is asked. */
  rename(name: string): void {
    this.#do(now => this.#link.rename(now, name))
  }

  proceed(): void {
    this.#do(now => this.#link.proceed(now))
  }

  forget(): void {
    this.#do(now => this.#link.forget(now))
  }

  close(): void {
    this.#do(now => this.#link.close(now))
  }

  #do(act: (now: number) => void): void {
    if (this.#over) return
    act(performance.now())
    this.#pump()
  }

  #pump(): void {
    // An event handler may well call back in here. One pump at a time keeps the order.
    if (this.#pumping || this.#over) return
    this.#pumping = true
    try {
      for (let output = this.#next(); output; output = this.#next()) this.#carryOut(output)
    } finally {
      this.#pumping = false
    }
    if (this.#ending) return this.#finish()
    clearTimeout(this.#timer)
    const deadline = this.#link.deadline()
    if (deadline !== undefined) this.#timer = setTimeout(() => this.#do(now => this.#link.tick(now)), Math.max(0, deadline - performance.now()) + 1)
  }

  #next(): Output | undefined {
    return this.#over ? undefined : (this.#link.poll() as Output | undefined)
  }

  #carryOut(output: Output): void {
    switch (output.do) {
      case 'open':
        return this.#open(output.socket, output.url)
      case 'send':
        return this.#sockets.get(output.socket)?.send(output.data)
      case 'close':
        return this.#drop(output.socket, output.code)
      case 'http':
        return void this.#fetch(output)
      case 'save':
        return this.emit('save', output)
      case 'forget':
        return this.emit('forget', output)
      case 'event':
        if (output.event === 'answer') this.#answer(output)
        this.emit(output.event, output as never)
        // What comes after this, such as a goodbye, still has to go out.
        if (output.event === 'ended' || (output.event === 'phase' && output.phase === 'ended')) this.#ending = true
    }
  }

  #open(id: number, url: string): void {
    let socket: WebSocket
    try {
      socket = new WebSocket(url)
    } catch {
      // A page over HTTPS may not open a plain socket.
      queueMicrotask(() => this.#do(now => this.#link.closed(now, id, undefined)))
      return
    }
    socket.binaryType = 'arraybuffer'
    this.#sockets.set(id, socket)
    // A display on the same network is reached without naming a room.
    const { origin, search } = new URL(url)
    const relay = search ? core.relayHost(origin.replace('ws', 'http')) : null
    if (relay) this.relay = relay
    let isIn = false
    socket.onopen = () => {
      isIn = true
      this.#do(now => this.#link.opened(now, id))
    }
    socket.onmessage = ({ data }) =>
      this.#do(now => (typeof data === 'string' ? this.#link.text(now, id, data) : this.#link.binary(now, id, new Uint8Array(data))))
    socket.onclose = ({ code }) => {
      this.#sockets.delete(id)
      if (relay) this.goodbye = code
      this.#do(now => this.#link.closed(now, id, code))
      if (relay && !isIn && !this.#sockets.size) this.emit('refused', { relay })
    }
  }

  #drop(id: number, code: number): void {
    const socket = this.#sockets.get(id)
    if (!socket) return
    this.#sockets.delete(id)
    socket.onopen = socket.onmessage = socket.onclose = null
    socket.close(code === 1000 || (code >= 3000 && code < 5000) ? code : 1000)
  }

  async #fetch({ id, method, url, bearer, body }: Extract<Output, { do: 'http' }>): Promise<void> {
    const headers: Record<string, string> = {}
    if (bearer) headers['authorization'] = `Bearer ${bearer}`
    if (body) headers['content-type'] = 'application/json'
    try {
      const answer = await fetch(url, { method, headers, body: body ?? null, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(HTTP_LIMIT) })
      const bytes = new Uint8Array(await answer.arrayBuffer())
      this.#do(now => this.#link.httpDone(now, id, answer.status, seconds(answer.headers.get('retry-after')), bytes))
    } catch {
      this.#do(now => this.#link.httpDone(now, id, undefined, undefined, undefined))
    }
  }

  #answer({ id, type, body, error }: Named<'answer'>): void {
    const waiting = this.#waiting.get(id)
    this.#waiting.delete(id)
    if (!waiting) return
    if (!error) waiting.resolve({ type: type!, body: body! })
    else if (error === 'refused') waiting.reject(refusal(body!))
    else waiting.reject(new ContrailError(error === 'no-answer' ? 'timeout' : 'unexpected', { message: `request: ${error}` }))
  }

  #finish(): void {
    this.#over = true
    clearTimeout(this.#timer)
    document.removeEventListener('visibilitychange', this.#wake)
    removeEventListener('online', this.#wake)
    for (const id of [...this.#sockets.keys()]) this.#drop(id, 1000)
    for (const waiting of this.#waiting.values()) waiting.reject(new ContrailError('unexpected', { message: 'the link has ended' }))
    this.#waiting.clear()
    // Not while the engine is still being called.
    queueMicrotask(() => this.#link.free())
  }
}

const REFUSALS: Readonly<Record<string, FailureReason>> = {
  busy: 'busy', not_supported: 'not_supported', unsupported: 'out_of_date', no_session: 'nothing_on', wrong_number: 'wrong_number',
  bad_request: 'unexpected', load_failed: 'load_failed', format: 'format', drm: 'protected', rtc_failed: 'no_path',
}

/** An `error` message, or the `error` in a `status`, as a reason. */
export function refusal(body: Body): ContrailError {
  const { code, message, owner } = body as { code?: string; message?: string; owner?: string }
  return new ContrailError(REFUSALS[code ?? ''] ?? 'unexpected', { message: `${code}: ${message}`, ...(owner && { owner }) })
}
