/**
 * Films, a stream and a picture to cast in tests, and a server for them.
 *
 *   bun apps/apple/scripts/media.ts make <folder>           with ffmpeg
 *   bun apps/apple/scripts/media.ts serve <folder> <port>   with ranges, as AVFoundation wants them
 */
import { join } from 'node:path'
import { serveMedia } from '../../../e2e/src/media.ts'

const [what, folder, port] = process.argv.slice(2)
const media = await serveMedia(folder!)
if (what === 'serve') {
  Bun.serve({
    hostname: '127.0.0.1', port: Number(port),
    async fetch(request) {
      const file = Bun.file(join(folder!, new URL(request.url).pathname)), headers = { 'accept-ranges': 'bytes', 'access-control-allow-origin': '*' }
      if (!(await file.exists())) return new Response('Not here', { status: 404 })
      const range = /bytes=(\d+)-(\d*)/.exec(request.headers.get('range') ?? '')
      if (!range) return new Response(file, { headers })
      const start = Number(range[1]), end = Math.min(file.size - 1, range[2] ? Number(range[2]) : Infinity)
      return new Response(file.slice(start, end + 1), { status: 206, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${file.size}` } })
    },
  })
  console.log(`http://127.0.0.1:${port}`)
} else media.close()
