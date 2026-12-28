import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLogger, type Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

const CORE = fileURLToPath(new URL('../../core/contrail-wasm/pkg/contrail_wasm.js', import.meta.url))
const coreBuilt = existsSync(CORE)
const { version } = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8')) as { version: string }

/** Lets the page be built and worked on before `core/build-wasm.sh` has run. Such a page cannot connect, and says so. */
const withoutCore: Plugin = {
  name: 'without-core',
  enforce: 'pre',
  resolveId: id => (!coreBuilt && id.includes('contrail-wasm/pkg/') ? `\0missing:${id}` : null),
  load: id => {
    if (!id.startsWith('\0missing:')) return null
    return id.includes('.wasm') ? 'export default ""' : 'export default () => Promise.reject(new Error("Run core/build-wasm.sh, then build this page again"))'
  },
}

/** The texts that have to go with copies of the core and the fonts, for whoever serves this page. */
const licences: Plugin = {
  name: 'licences',
  apply: 'build',
  generateBundle() {
    const texts = {
      contrail: '../../LICENSE',
      core: '../../core/contrail-wasm/pkg/NOTICES.txt',
      'mona-sans': '../../design/fonts/LICENSE-Mona-Sans.txt',
    }
    for (const [name, path] of Object.entries(texts)) {
      const url = new URL(path, import.meta.url)
      if (existsSync(url)) this.emitFile({ type: 'asset', fileName: `licences/${name}.txt`, source: readFileSync(url) })
    }
  },
}

interface Shared { font: string; first: string; scene: string; skies: Record<string, string> }

/**
 * The sky, the type and the script that picks the sky of this hour are the landing page's (site/shared.ts makes them),
 * under the very names they have there: a browser that comes from that page has them at hand, and the service's
 * bundle holds each of them once. Stylesheets name them as `/shared/<name>`, scripts ask `virtual:shared`.
 */
function sharedWithSite(): Plugin {
  let made: { folder: string; names: Shared } | null = null
  let forPeople = true
  const make = (): { folder: string; names: Shared } => {
    if (made) return made
    const folder = mkdtempSync(join(tmpdir(), 'contrail-shared-'))
    const bun = process.versions['bun'] ? process.execPath : 'bun'
    const said = execFileSync(bun, [fileURLToPath(new URL('../../site/shared.ts', import.meta.url)), folder], { encoding: 'utf8' })
    return (made = { folder, names: JSON.parse(said.trim().split('\n').at(-1)!) as Shared })
  }
  const clear = (): void => {
    if (made) rmSync(made.folder, { recursive: true, force: true })
    made = null
  }
  const TYPES: Record<string, string> = { js: 'text/javascript', webp: 'image/webp', woff2: 'font/woff2' }
  /** `/shared/sky-day-tall.webp` and `/shared/contrail-sans.woff2`, as the built page names them. */
  const named = (text: string): string => text.replace(/\/shared\/(?:sky-([a-z]+-[a-z]+)\.webp|contrail-sans\.woff2)/g, (whole, sky?: string) => {
    const path = sky ? make().names.skies[sky] : make().names.font
    if (!path) throw new Error(`site/shared.ts makes no ${whole}`)
    return path
  })
  return {
    name: 'shared-with-site',
    configResolved(config) {
      forPeople = config.mode !== 'mock'
    },
    resolveId: id => (id === 'virtual:shared' ? '\0shared' : null),
    load: id => (id === '\0shared' ? `export const SCENE = ${JSON.stringify(make().names.scene)}` : null),
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = named((request.url ?? '').split('?')[0]!)
        const file = join(make().folder, path)
        if (!path.startsWith('/assets/') || path.includes('..') || !existsSync(file)) return next()
        response.setHeader('Content-Type', TYPES[path.split('.').pop()!] ?? 'application/octet-stream')
        response.end(readFileSync(file))
      })
      server.httpServer?.once('close', clear)
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, { bundle }) {
        const tags = [{ tag: 'script', attrs: { src: make().names.first }, injectTo: 'head' as const }]
        // The part that reaches the display, asked for with the page and not after the page's own script has run.
        const hints = Object.values((forPeople && bundle) || {}).flatMap(file => {
          if (file.type === 'chunk' && file.name === 'client') return [{ tag: 'link', attrs: { rel: 'modulepreload', href: `/${file.fileName}`, crossorigin: true }, injectTo: 'head' as const }]
          if (file.fileName.endsWith('.wasm')) return [{ tag: 'link', attrs: { rel: 'preload', as: 'fetch', type: 'application/wasm', href: `/${file.fileName}`, crossorigin: true, fetchpriority: 'low' }, injectTo: 'head' as const }]
          return []
        })
        return { html, tags: [...tags, ...hints] }
      },
    },
    generateBundle(_, bundle) {
      const { folder } = make()
      for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue
        const file = join(entry.parentPath, entry.name)
        this.emitFile({ type: 'asset', fileName: relative(folder, file), source: readFileSync(file) })
      }
      for (const file of Object.values(bundle)) if (file.type === 'asset' && file.fileName.endsWith('.css')) file.source = named(String(file.source))
    },
    closeBundle: clear,
  }
}

// Vite looks for every file that a stylesheet names, and says so of the ones that only the finished page has.
const logger = createLogger()
const NOT_YET = /\/shared\/\S+ didn't resolve at build time/
for (const kind of ['warn', 'warnOnce'] as const) {
  const say = logger[kind].bind(logger)
  logger[kind] = (message, options) => {
    if (!NOT_YET.test(message)) say(message, options)
  }
}

export default defineConfig({
  customLogger: logger,
  base: '/',
  plugins: [withoutCore, licences, sharedWithSite()],
  define: { __APP_VERSION__: JSON.stringify(version), __CORE_BUILT__: String(coreBuilt) },
  build: {
    target: ['chrome111', 'edge111', 'firefox115', 'safari16.4'],
    // Everything as a file of its own: `data:` addresses would need holes in the content security policy.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
  server: { port: 5273, strictPort: true, host: '127.0.0.1' },
  test: { include: ['test/**/*.test.ts'] },
})
