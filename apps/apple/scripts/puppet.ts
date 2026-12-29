/** Pulls the strings that debug builds of the apps have (ContrailKit/Sources/ContrailKit/Puppet.swift). */
import { spawn } from 'bun'

export interface State { link?: string | undefined; question?: { name: string; number: string } | undefined; status?: string; approval?: string; failure?: string; [key: string]: unknown }

interface Answer { to: number; ok: boolean; error?: string; state: State }
/** Something that obeys commands: one numbered line there, one line back. */
export interface Puppet { tell(command: string): Promise<State>; close(): void; id?: number }

let count = 0
/** Sends lines and finds the answer to each, in whatever order they come. */
function talk(send: (line: string) => void) {
  const waiting = new Map<number, { command: string; resolve(state: State): void; reject(error: Error): void }>()
  let text = ''
  return {
    tell: (command: string) => new Promise<State>((resolve, reject) => {
      const number = ++count, limit = setTimeout(() => { waiting.delete(number); reject(new Error(`${command}: no answer in 40 seconds`)) }, 40_000)
      waiting.set(number, {
        command,
        resolve: state => { clearTimeout(limit); resolve(state) },
        reject: error => { clearTimeout(limit); reject(error) },
      })
      send(`${number} ${command}\n`)
    }),
    /** The app is gone, and will answer nothing any more. */
    end() {
      for (const { command, reject } of waiting.values()) reject(new Error(`${command}: the app is gone`))
      waiting.clear()
    },
    read(chunk: string) {
      const lines = (text + chunk).split('\n')
      text = lines.pop()!
      for (const line of lines) {
        if (!line.startsWith('{')) continue
        const { to, ok, error, state } = JSON.parse(line) as Answer, found = waiting.get(to)
        waiting.delete(to)
        if (ok) found?.resolve(state)
        else found?.reject(new Error(`${found.command}: ${error}`))
      }
    },
  }
}

export async function onPort(port: number): Promise<Puppet> {
  return until('the app to answer', async () => {
    let read: (chunk: string) => void = () => {}, end = () => {}, isGone = false
    const socket = await Bun.connect({
      hostname: '127.0.0.1', port,
      socket: { data: (_, data) => read(data.toString()), close: () => { isGone = true; end() }, error: () => { isGone = true; end() } },
    })
    const talking = talk(line => { if (isGone) setTimeout(end); else socket.write(line) })
    read = talking.read
    end = talking.end
    const limit = setTimeout(() => socket.end(), 5000)
    await talking.tell('state').finally(() => clearTimeout(limit))
    return { tell: talking.tell, close: () => socket.end() }
  }, 90)
}

/**
 * The receiver for Linux in the place of an app that is a display: the same commands, over the interface that it has for the
 * computer that it runs on. `where` is its address and its key, as in `http://127.0.0.1:27272#<key>`.
 */
function linux(where: string): Puppet {
  const [address, key] = where.split('#')
  interface Status {
    showing: string
    pairing: { code: string | null; url: string | null }
    cast: { state: string; session?: { owner: { name: string } }; media?: { position: number; mime?: string }; volume: { level: number }; error?: { message: string } }
    approval: { id: string; name: string; number?: string } | null
  }
  const call = async (path: string, body?: unknown): Promise<Status> => {
    const answer = await fetch(`${address}/v1/${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${key}` }, ...(body !== undefined && { body: JSON.stringify(body) }) })
    if (!answer.ok) throw new Error(`${path}: ${answer.status} ${await answer.text()}`)
    return answer.json() as Promise<Status>
  }
  const tell = async (command: string): Promise<State> => {
    let status = await call('status')
    if (command === 'allow' && status.approval) status = await call('approval', { id: status.approval.id, allow: true })
    else if (command === 'end') status = await call('session/end', {})
    const { cast, approval, pairing } = status, isOn = status.showing === 'cast'
    return {
      link: pairing.url ?? undefined, code: pairing.code ?? undefined, phase: isOn ? 'live' : 'home', video: isOn, notice: cast.error?.message,
      cast: cast.session && { state: cast.state, position: cast.media?.position ?? 0, picture: !!cast.media?.mime?.startsWith('image/'), by: cast.session.owner.name }, volume: cast.volume.level,
      question: approval ? { name: approval.name, number: approval.number ?? '' } : undefined,
    }
  }
  return { tell, close() {} }
}

/** An app by the port that it listens on, or a display on Linux by its address and key. */
export const reach = (where: string): Promise<Puppet> => where.startsWith('http') ? until('the display on Linux', async () => { const there = linux(where); await there.tell('state'); return there }, 60) : onPort(Number(where))

export function overPipe(command: string[]): Puppet {
  const run = spawn(command, { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' })
  const { tell, read } = talk(line => { run.stdin.write(line); run.stdin.flush() })
  void (async () => { for await (const chunk of run.stdout.pipeThrough(new TextDecoderStream())) read(chunk) })()
  return { tell, close: () => run.kill(), id: run.pid }
}

export async function until<T>(what: string, look: () => Promise<T | undefined>, seconds = 30): Promise<T> {
  const end = Date.now() + seconds * 1000
  let last: unknown
  while (Date.now() < end) {
    try { const found = await look(); if (found) return found } catch (error) { last = error }
    await Bun.sleep(300)
  }
  throw new Error(`waited in vain for ${what}${last ? `: ${last}` : ''}`)
}
