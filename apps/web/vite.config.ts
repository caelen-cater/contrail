import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Plugin, Rolldown } from 'vite'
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

/** Asks for the text font together with the script, not after the style has been read. */
const preloadFont: Plugin = {
  name: 'preload-font',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler(_html, { bundle }) {
      const font = Object.values(bundle ?? {}).find((file): file is Rolldown.OutputAsset => file.type === 'asset' && /archivo-latin-(?!ext)[^/]*\.woff2$/.test(file.fileName))
      if (!font) throw new Error('The text font is not in the build')
      return [{ tag: 'link', attrs: { rel: 'preload', as: 'font', type: 'font/woff2', href: `/${font.fileName}`, crossorigin: true }, injectTo: 'head' }]
    },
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
      archivo: '../../design/fonts/LICENSE-Archivo.txt',
      'b612-mono': '../../design/fonts/LICENSE-B612-Mono.txt',
    }
    for (const [name, path] of Object.entries(texts)) {
      const url = new URL(path, import.meta.url)
      if (existsSync(url)) this.emitFile({ type: 'asset', fileName: `licences/${name}.txt`, source: readFileSync(url) })
    }
  },
}

export default defineConfig({
  base: '/',
  plugins: [withoutCore, preloadFont, licences],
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
