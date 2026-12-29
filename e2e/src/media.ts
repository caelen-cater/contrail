/** Test media, made once with ffmpeg, and a small web server that serves it with ranges. */
import { $ } from 'bun'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

export interface MediaServer {
  origin: string
  folder: string
  close(): void
}

/** `address` is one of this computer, for a display that is not on it. */
export async function serveMedia(folder: string, address = '127.0.0.1'): Promise<MediaServer> {
  mkdirSync(join(folder, 'hls'), { recursive: true })
  const film = join(folder, 'film.mp4')
  if (!existsSync(film)) {
    await $`ffmpeg -loglevel error -y -f lavfi -i testsrc2=size=1280x720:rate=30 -f lavfi -i sine=440:sample_rate=48000 -t 60 -c:v libx264 -preset ultrafast -g 30 -pix_fmt yuv420p -c:a aac -movflags +faststart ${film}`
    await $`ffmpeg -loglevel error -y -i ${film} -c copy -hls_time 4 -hls_list_size 0 -hls_segment_filename ${join(folder, 'hls/s%03d.ts')} ${join(folder, 'hls/index.m3u8')}`
  }
  // So much of it that no player reads it all ahead.
  const long = join(folder, 'long.mp4')
  if (!existsSync(long)) await $`ffmpeg -loglevel error -y -stream_loop 4 -i ${film} -c copy -movflags +faststart ${long}`
  const plan = join(folder, 'plan.png')
  if (!existsSync(plan)) await $`ffmpeg -loglevel error -y -f lavfi -i testsrc2=size=1600x900 -frames:v 1 ${plan}`
  const wave = join(folder, 'wave.gif')
  if (!existsSync(wave)) await $`ffmpeg -loglevel error -y -f lavfi -i testsrc2=size=320x200:rate=10 -t 2 ${wave}`
  const server = Bun.serve({
    port: 0,
    hostname: address,
    async fetch(request) {
      const file = Bun.file(join(folder, new URL(request.url).pathname))
      if (!(await file.exists())) return new Response('Not here', { status: 404 })
      const range = /bytes=(\d+)-(\d*)/.exec(request.headers.get('range') ?? '')
      const headers = { 'accept-ranges': 'bytes', 'access-control-allow-origin': '*' }
      if (!range) return new Response(file, { headers })
      const start = Number(range[1])
      const end = range[2] ? Number(range[2]) : file.size - 1
      return new Response(file.slice(start, end + 1), { status: 206, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${file.size}` } })
    },
  })
  return { origin: `http://${address}:${server.port}`, folder, close: () => server.stop(true) }
}
