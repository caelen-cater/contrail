/** Pulls the strings that debug builds of the apps have (ContrailKit/Sources/ContrailKit/Puppet.swift). */
import { spawn } from 'bun'

export interface State { link?: string; question?: { name: string; number: string }; status?: string; approval?: string; failure?: string; [key: string]: unknown }

interface Answer { to: number; ok: boolean; error?: string; state: State }
/** Something that obeys commands: one numbered line there, one line back. */
export interface Puppet { tell(command: string): Promise<State>; close(): void }

let count = 0
/** Sends lines and finds the answer to each, in whatever order they come. */
function talk(send: (line: string) => void) {
  const waiting = new Map<number, { command: string; resolve(state: State): void; reject(error: Error): void }>()
  let text = ''
  return {
    tell: (command: string) => new Promise<State>((resolve, reject) => {
      waiting.set(++count, { command, resolve, reject })
      send(`${count} ${command}\n`)
    }),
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
    let read: (chunk: string) => void = () => {}
    const socket = await Bun.connect({ hostname: '127.0.0.1', port, socket: { data: (_, data) => read(data.toString()) } })
    const talking = talk(line => void socket.write(line))
    read = talking.read
    await Promise.race([talking.tell('state'), Bun.sleep(5000).then(() => { socket.end(); throw new Error('no answer') })])
    return { tell: talking.tell, close: () => socket.end() }
  }, 90)
}

export function overPipe(command: string[]): Puppet {
  const run = spawn(command, { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' })
  const { tell, read } = talk(line => { run.stdin.write(line); run.stdin.flush() })
  void (async () => { for await (const chunk of run.stdout.pipeThrough(new TextDecoderStream())) read(chunk) })()
  return { tell, close: () => run.kill() }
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
