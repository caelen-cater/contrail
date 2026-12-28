// Serves dist/ the way the hosted service does: the headers of relay/core, addresses of pages without ".html", the
// page for an address with nothing at it, and stand-ins for the two addresses the page asks of the service.
// For looking at the page and for its tests, not for hosting it.
//
//   bun tools/serve.ts [port]
import { join, normalize } from 'node:path'
import { webHeaders } from '@contrail/relay-core'

const DIST = join(import.meta.dir, '../dist')
const SEND = '<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Send to Contrail</title><p>The web sender opens here, with the code after the #.</p></html>'

export interface Served { port: number; stop(): void }

export function serve(port = 0, codeLength: number | null = 6, dist = DIST): Served {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port,
    async fetch(request) {
      const { pathname } = new URL(request.url)
      const answer = (body: BodyInit, type: string, status = 200, as = '/any.html'): Response =>
        new Response(body, { status, headers: { ...webHeaders(as, 'http'), 'Content-Type': type } })
      if (pathname === '/.well-known/contrail') return Response.json(codeLength === null ? { protocol: [1] } : { protocol: [1], codeLength })
      if (pathname === '/send' || /^\/c\/[a-z2-7]{20}$/.test(pathname)) return answer(SEND, 'text/html; charset=utf-8')
      const path = normalize(pathname)
      if (path.includes('..')) return answer('', 'text/plain', 400)
      for (const name of path === '/' ? ['/index.html'] : [path, `${path}.html`]) {
        const file = Bun.file(join(dist, name))
        if (name !== '/404.html' && (await file.exists())) return answer(file, file.type, 200, name)
      }
      return answer(Bun.file(join(dist, '404.html')), 'text/html; charset=utf-8', 404)
    },
  })
  return { port: server.port ?? port, stop: () => { void server.stop(true) } }
}

if (import.meta.main) console.log(`http://127.0.0.1:${serve(Number(process.argv[2] ?? process.env.PORT ?? 0)).port}`)
