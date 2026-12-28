// What the channel is tested against: a real relay, a film to fetch, and the QR code as a camera sees it.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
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

/** The conformance suite as a sender: `receiver` mode, which scans the link, asks to be let in and casts the film. */
export function startSuite(link, film, heard) {
  const child = spawn('bun', [join(repository, 'spec/conformance/src/main.ts'), 'receiver', link, '--media', film.url, '--wait', '60'], { stdio: ['pipe', 'pipe', 'inherit'] })
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (process.env.VERBOSE) console.error(line)
    heard(line)
  })
  return child
}

/** Whether a line of the suite says that someone has to answer the question on the screen. */
export const asks = (line) => line.includes('Allow it on its screen')

/** Where a QR code can be: at the foot of the home screen, or at the top while something is cast. */
const places = { home: [0.7, 0.4, 1, 1], corner: [0.6, 0, 1, 0.4] }

/** What the QR code on the screen says, or null. */
export function scan({ frame }, place = 'home') {
  if (!frame) return null
  // A part of the picture is quicker to look through than all of it.
  const [left, top, right, foot] = places[place].map((share, i) => Math.round(share * (i % 2 ? frame.height : frame.width)))
  const [w, h] = [right - left, foot - top]
  const part = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    const from = ((top + y) * frame.width + left) * 4
    part.set(frame.data.subarray(from, from + w * 4), y * w * 4)
  }
  return jsQR(part, w, h)?.data ?? null
}

/** How much of a part of the screen is about one colour. The part is in the pixels of 1920 by 1080. */
export function share({ frame }, [x, y, width, height], [r, g, b]) {
  if (!frame) return 0
  let found = 0
  let all = 0
  for (let row = y; row < y + height; row += 3) {
    for (let column = x; column < x + width; column += 3) {
      const at = (Math.round((row * frame.height) / 1080) * frame.width + Math.round((column * frame.width) / 1920)) * 4
      all++
      if (Math.abs(frame.data[at] - r) + Math.abs(frame.data[at + 1] - g) + Math.abs(frame.data[at + 2] - b) < 24) found++
    }
  }
  return found / all
}

/** The keys of Roku's keyboard, which lies over everything while it is there. */
export const keyboardIsSeen = (channel) => share(channel, [490, 405, 636, 330], [47, 54, 65]) > 0.4
