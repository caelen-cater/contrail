/**
 * How much memory the part of the app takes that sends the screen of an iPhone before iOS 27: the system ends it at about
 * 50 MB. The same code runs here in a program of its own.
 *
 *   bun apps/apple/scripts/memory.ts <contrail-probe> [<port of a display>]
 *
 * With the port of a running app that is a display, on a Mac, it sends a screen as large as an iPhone's for half a minute.
 * Without one it only shows what the core and a connection to a display take, which works on Linux too.
 */
import { spawn } from 'bun'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onPort, overPipe, until } from './puppet.ts'

const [probe, port] = process.argv.slice(2)
const ROOT = new URL('../../../', import.meta.url).pathname, folder = mkdtempSync(join(tmpdir(), 'contrail-memory-'))
const site = 'http://localhost:8399'
const relay = port ? undefined : spawn(['bun', 'relay/bun/src/main.ts'], { cwd: ROOT, stdout: 'ignore', stderr: 'inherit', env: { ...process.env, HTTP_PORT: '8399', HTTPS_PORT: 'off', PUBLIC_HOST: site, DATA_DIR: folder } as Record<string, string> })
if (relay) await until('the site to start', async () => (await fetch(`${site}/.well-known/contrail`)).ok)
const display = port ? await onPort(Number(port)) : overPipe([probe!, 'receiver', site])
const sender = overPipe([probe!, port ? 'extension' : 'sender'])
const memory = async () => ((await sender.tell('memory')).counts as Record<string, number>)['memory in MB']!
const say = (what: string, megabytes: number) => console.log(`${megabytes.toFixed(1).padStart(7)} MB  ${what}`)

await Bun.sleep(1000)
const alone = await memory()
say('the program by itself', alone)
const link = await until('a code', async () => (await display.tell('state')).link)
void sender.tell(`open ${link}`).catch(() => {})
await until('the question', async () => (await display.tell('state')).question)
await display.tell('allow')
await until('the answer', async () => /accepted/.test((await sender.tell('state')).approval ?? ''))
await Bun.sleep(2000)
const connected = await memory()
say(`with the core and a connection to a display, so they take ${(connected - alone).toFixed(1)} MB`, connected)
if (port) {
  await sender.tell('pictures')
  await Bun.sleep(3000)
  const drawing = await memory()
  say('with the pictures that the system would make, which are not the extension’s', drawing)
  const shown = sender.tell('mirror')
  await Bun.sleep(6000)
  const waiting = await memory()
  say('with a media connection over which nothing has gone yet', waiting)
  const most = async (seconds: number) => { let most = 0; for (let i = 0; i < seconds; i += 2) { await Bun.sleep(2000); most = Math.max(most, await memory()) } return most }
  await sender.tell('pictures silent')
  await shown
  say('at most while pictures go out, without a sound', await most(14))
  await sender.tell('pictures go')
  const all = await most(20)
  say(`at most with both. Without the pictures themselves ${(all - (drawing - connected)).toFixed(1)} MB`, all)
  say('the most that it was at any moment since it began, all in all', ((await sender.tell('memory')).counts as Record<string, number>)['most memory in MB']!)
  // What it is, for whoever wants to make it less.
  for (const command of [['footprint', String(sender.id)], ['vmmap', '-summary', String(sender.id)], ['heap', '-s', String(sender.id)]]) {
    const run = spawn(command, { stdout: 'pipe', stderr: 'ignore', timeout: 40_000 }), text = await new Response(run.stdout).text()
    console.log(`== ${command[0]}\n${text.split('\n').slice(0, 60).join('\n')}`)
  }
  await sender.tell('leave')
}
sender.close()
if (!port) display.close()
relay?.kill()
rmSync(folder, { recursive: true, force: true })
process.exit(0)
