/** What Playwright cannot see: the popup and the hidden document of an extension, and the button in the toolbar. */

interface Answer { id?: number; result?: unknown; error?: { message: string } }
export interface Target { targetId: string; type: string; url: string }

export class Inspector {
  readonly #socket: WebSocket
  readonly #waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
  #count = 0

  private constructor(socket: WebSocket) {
    this.#socket = socket
    socket.onmessage = ({ data }) => {
      const { id, result, error } = JSON.parse(String(data)) as Answer
      const waiting = id === undefined ? undefined : this.#waiting.get(id)
      if (error) waiting?.reject(new Error(error.message))
      else waiting?.resolve(result)
      this.#waiting.delete(id!)
    }
  }

  static async open(port: number): Promise<Inspector> {
    const { webSocketDebuggerUrl } = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as { webSocketDebuggerUrl: string }
    const socket = new WebSocket(webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      socket.onopen = resolve
      socket.onerror = reject
    })
    return new Inspector(socket)
  }

  send<T>(method: string, params: object = {}, sessionId?: string): Promise<T> {
    const id = ++this.#count
    this.#socket.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }))
    return new Promise((resolve, reject) => this.#waiting.set(id, { resolve: resolve as (value: unknown) => void, reject }))
  }

  async targets(filter?: object[]): Promise<Target[]> {
    return (await this.send<{ targetInfos: Target[] }>('Target.getTargets', filter && { filter })).targetInfos
  }

  /** Runs something in the first document whose address ends like this. */
  async evaluate<T>(address: string, expression: string): Promise<T> {
    const target = (await this.targets()).find(({ url }) => url.endsWith(address))
    if (!target) throw new Error(`there is no ${address}`)
    const { sessionId } = await this.send<{ sessionId: string }>('Target.attachToTarget', { targetId: target.targetId, flatten: true })
    try {
      const { result, exceptionDetails } = await this.send<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>(
        'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
      return result.value
    } finally {
      await this.send('Target.detachFromTarget', { sessionId }).catch(() => {})
    }
  }

  close(): void {
    this.#socket.close()
  }
}
