// What the channel is tested against: a real relay, a film to fetch, and the QR code as a camera sees it.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import jsQR from 'jsqr'
import { channelFolder, root } from './host.mjs'

export const repository = join(root, '../..')
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function freePort() {
  const server = createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

/** relay/bun, on a port of its own. web: the folder with the web sender, if it is needed. */
export async function startRelay({ web } = {}) {
  const port = await freePort()
  const data = mkdtempSync(join(tmpdir(), 'contrail-relay-'))
  const env = { ...process.env, HTTP_PORT: String(port), HTTPS_PORT: 'off', PUBLIC_HOST: `http://localhost:${port}`, DATA_DIR: data, LOG_LEVEL: 'warn', ...(web ? { WEB_DIR: web } : {}) }
  const child = spawn('bun', [join(repository, 'relay/bun/src/main.ts')], { env, stdio: ['ignore', 'ignore', 'inherit'] })
  const host = `localhost:${port}`
  for (let tries = 0; ; tries++) {
    const up = await fetch(`http://${host}/.well-known/contrail`).then((r) => r.ok, () => false)
    if (up) break
    if (tries > 200) throw new Error('The relay does not answer')
    await wait(100)
  }
  return { host, origin: `http://${host}`, stop: () => { child.kill(); rmSync(data, { recursive: true, force: true }) } }
}

/** A copy of the channel to change a little for a test. change(file, from, to) insists that `from` is there. */
export function copyOfTheChannel() {
  const folder = mkdtempSync(join(tmpdir(), 'contrail-channel-'))
  cpSync(channelFolder, folder, { recursive: true })
  return {
    folder,
    change(file, from, to) {
      const path = join(folder, file)
      const before = readFileSync(path, 'utf8')
      const after = before.replace(from, () => to)
      if (after === before) throw new Error(`${file} has changed: ${from} is not in it any more`)
      writeFileSync(path, after)
    },
    add: (file, text) => writeFileSync(join(folder, file), text),
    remove: () => rmSync(folder, { recursive: true, force: true }),
  }
}

/** Something at an address that says it is a film. Nobody decodes it: the player in the tests is a stand-in. */
export async function startFilm() {
  const server = createServer((_, response) => response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': 4 }).end('film'))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${server.address().port}/film.mp4`, stop: () => server.close() }
}

/** What the QR code on the screen says, or null. */
export function scan({ frame }) {
  if (!frame) return null
  // The right third of the picture is where it is, and a third is quicker to look through.
  const [left, top] = [Math.round(frame.width * 0.7), Math.round(frame.height * 0.4)]
  const [w, h] = [frame.width - left, frame.height - top]
  const part = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    const from = ((top + y) * frame.width + left) * 4
    part.set(frame.data.subarray(from, from + w * 4), y * w * 4)
  }
  return jsQR(part, w, h)?.data ?? null
}
