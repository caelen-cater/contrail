/**
 * The conformance suite against ContrailKit or against a running app. The suite asks a person to do things, and this does
 * them, through the puppet strings that debug builds have (ContrailKit/Sources/ContrailKit/Puppet.swift).
 *
 *   bun apps/apple/scripts/conformance.ts receiver|sender -- <contrail-probe>        a program that reads commands from its input
 *   bun apps/apple/scripts/conformance.ts receiver|sender --port 9100 [--site <...>] an app that listens on a port of this machine
 *
 * With --file <address>, an app that sends fetches the film from there and sends it as a file of its own.
 */
import { spawn, type Subprocess } from 'bun'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onPort, overPipe, type Puppet, until } from './puppet.ts'

const ROOT = new URL('../../../', import.meta.url).pathname
const [role, ...rest] = process.argv.slice(2)
const split = rest.indexOf('--'), program = split < 0 ? [] : rest.slice(split + 1), options = split < 0 ? rest : rest.slice(0, split)
const option = (name: string) => { const at = options.indexOf(`--${name}`); return at < 0 ? undefined : options[at + 1] }
const FILM = option('media'), FILE = option('file')

async function suite(words: string[], heard: (line: string) => void): Promise<number> {
  const run = spawn(['bun', 'spec/conformance/src/main.ts', ...words], { cwd: ROOT, stdout: 'pipe', stderr: 'inherit', stdin: 'pipe' })
  let text = ''
  for await (const chunk of run.stdout.pipeThrough(new TextDecoderStream())) {
    process.stdout.write(chunk)
    const lines = (text + chunk).split('\n')
    text = lines.pop()!
    lines.forEach(heard)
  }
  return run.exited
}

const freePort = () => new Promise<number>(done => { const server = createServer().listen(0, '127.0.0.1', () => { const { port } = server.address() as { port: number }; server.close(() => done(port)) }) })

const folder = mkdtempSync(join(tmpdir(), 'contrail-apple-'))
const helpers: Subprocess[] = []
let failed = 1
let puppet: Puppet | undefined
try {
  const port = Number(option('port') ?? 0)
  if (role === 'receiver') {
    let relay = option('site')
    if (!relay) {
      const free = await freePort()
      relay = `http://localhost:${free}`
      helpers.push(spawn(['bun', 'relay/bun/src/main.ts'], { cwd: ROOT, stdout: 'ignore', stderr: 'inherit', env: { ...process.env, HTTP_PORT: String(free), HTTPS_PORT: 'off', PUBLIC_HOST: relay, DATA_DIR: folder } as Record<string, string> }))
      await until('the relay to start', async () => (await fetch(`${relay}/.well-known/contrail`)).ok)
    }
    puppet = port ? await onPort(port) : overPipe([...program, 'receiver', relay])
    const link = await until('the display to have a code', async () => (await puppet!.tell('state')).link)
    failed = await suite(['receiver', link, '--wait', '60', ...(FILM ? ['--media', FILM] : [])], line => {
      if (/should ask about|shows a two-digit number/.test(line)) {
        void until('the question', async () => (await puppet!.tell('state')).question).then(() => puppet!.tell('allow')).catch(error => console.log(`  (${error.message})`))
      }
    })
  } else if (role === 'sender') {
    puppet = port ? await onPort(port) : overPipe([...program, 'sender'])
    const act = (work: () => Promise<unknown>) => void work().catch(error => console.log(`  (${error.message})`))
    const film = 'https://example.org/film.mp4', tell = puppet.tell
    const doing: [RegExp, (...found: string[]) => Promise<unknown>][] = [
      [/(http\S+\/c\/\S+#k=\S+)/, link => tell(`open ${link}`)],
      [/ask for a number. Type (\d+)/, async number => { await until('the display to ask', async () => /number: true/.test((await tell('state')).approval ?? '')); await tell(`number ${number}`) }],
      [/Cast the address/, () => tell(`play ${film}`)],
      [/Press pause/, async () => { await until('it to play', async () => (await tell('state')).status === 'playing'); await tell('pause') }],
      [/Seek to/, () => tell('seek 300000')],
      [/Press play/, () => tell('resume')],
      [/Change the volume/, () => tell('volume 40')],
      [/Stop the cast/, () => tell('stop')],
      // It fails, because there is nobody at the other end who could show it.
      [/mirror a screen/, () => tell('mirror').catch(() => {})],
      [/Send a photo or a video/, () => tell(`file ${FILE}`)],
    ]
    failed = await suite(['sender', '--port', '0', '--wait', '30', '--host', '127.0.0.1', ...(FILE ? ['--file'] : [])], line => {
      for (const [asked, run] of doing) { const found = asked.exec(line); if (found) act(() => run(...found.slice(1))) }
    })
  } else throw new Error('receiver or sender?')
} finally {
  puppet?.close()
  for (const helper of helpers) helper.kill()
  rmSync(folder, { recursive: true, force: true })
}
process.exit(failed)
