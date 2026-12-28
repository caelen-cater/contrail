import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const { version } = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8')) as { version: string }
const page = (name: string) => fileURLToPath(new URL(`ui/${name}.html`, import.meta.url))

export default defineConfig({
  root: 'ui',
  base: '/',
  define: { __APP_VERSION__: JSON.stringify(version) },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // The web views of the systems we run on: WebKitGTK 2.44 and Edge.
    target: ['safari17', 'edge120'],
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    rolldownOptions: { input: { index: page('index'), region: page('region') } },
  },
  server: { port: 5274, strictPort: true, host: '127.0.0.1' },
  test: { include: ['test/**/*.test.ts'] },
})
