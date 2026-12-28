/**
 * Films, a stream and a picture to cast in tests, and a server for them.
 *
 *   bun apps/apple/scripts/media.ts make <folder>           with ffmpeg
 *   bun apps/apple/scripts/media.ts serve <folder> <port>   with ranges, as AVFoundation wants them
 */
import { serveMedia } from '../../../e2e/src/media.ts'

const [what, folder, port] = process.argv.slice(2)
const media = await serveMedia(folder!)
if (what === 'serve') {
  Bun.serve({ hostname: '127.0.0.1', port: Number(port), fetch: request => fetch(media.origin + new URL(request.url).pathname, { headers: request.headers, method: request.method }) })
  console.log(`http://127.0.0.1:${port}`)
} else media.close()
