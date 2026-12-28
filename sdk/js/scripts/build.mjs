// Makes the package that is published, in dist/: `node scripts/build.mjs`. The source folder itself is private,
// and the rest of this repository uses the TypeScript in it as it is.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { rolldown } from 'rolldown'

const here = fileURLToPath(new URL('..', import.meta.url))
const root = join(here, '../..')
const core = join(root, 'core/contrail-wasm/pkg')
const out = join(here, 'dist')
const WASM = 'contrail_wasm_bg.wasm'
/** The names people import, and where they are. */
const ENTRIES = { index: 'src/index.ts', button: 'src/button/index.ts', mock: 'src/mock.ts' }
/** What the button may weigh before anyone has clicked it, compressed. */
const BUTTON_LIMIT = 15 * 1024

if (!existsSync(join(core, WASM))) {
  console.error('Run core/build-wasm.sh first.')
  process.exit(1)
}
rmSync(out, { recursive: true, force: true })
mkdirSync(out)

const bundle = await rolldown({
  input: Object.fromEntries(Object.entries(ENTRIES).map(([name, path]) => [name, join(here, path)])),
  platform: 'browser',
  transform: { target: ['chrome111', 'edge111', 'firefox115', 'safari16.4'] },
})
const { output } = await bundle.write({
  dir: out, format: 'esm', entryFileNames: '[name].js', chunkFileNames: '[name].js', minify: true, sourcemap: true,
  // One file for what the button and `index.js` share. Several small ones compress badly.
  codeSplitting: { groups: [{ name: 'contrail', test: /src\/(contrail|emitter|error|storage|wait|position)\.ts$/ }] },
})
// The engine's own script looks for this next to itself.
copyFileSync(join(core, WASM), join(out, WASM))

// ------------------------------------------------------------------ types

const types = join(out, '.types')
execFileSync(process.execPath, [join(here, 'node_modules/typescript/bin/tsc'), '-p', here, '--noEmit', 'false', '--declaration', '--emitDeclarationOnly', '--outDir', types, '--rootDir', root], { stdio: 'inherit' })
const from = join(types, relative(root, here), 'src')
/** Copies a file of types and all that it mentions, and none of what is inside only. */
function copyTypes(path, seen) {
  if (seen.has(path)) return
  seen.add(path)
  const text = readFileSync(join(from, path), 'utf8').replace(/(from\s+|import\()(['"])(\.[^'"]*)\.ts\2/g, (_, start, quote, name) => {
    copyTypes(relative(from, resolve(from, dirname(path), `${name}.d.ts`)), seen)
    return `${start}${quote}${name}.js${quote}`
  })
  mkdirSync(dirname(join(out, 'types', path)), { recursive: true })
  writeFileSync(join(out, 'types', path), text)
}
const seen = new Set()
for (const path of Object.values(ENTRIES)) copyTypes(path.replace(/^src\//, '').replace(/\.ts$/, '.d.ts'), seen)
rmSync(types, { recursive: true })

// ------------------------------------------------------------------ the package around it

const { name, version, description, license } = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'))
const entry = (js, dts) => ({ types: `./types/${dts}`, default: `./${js}` })
writeFileSync(join(out, 'package.json'), `${JSON.stringify({
  name, version, description, license,
  repository: { type: 'git', url: 'git+https://github.com/caelen-cater/contrail.git', directory: 'sdk/js' },
  homepage: 'https://github.com/caelen-cater/contrail/tree/main/sdk/js',
  keywords: ['cast', 'casting', 'screen', 'mirroring', 'tv', 'webrtc', 'web-component'],
  type: 'module',
  sideEffects: ['./button.js'],
  exports: {
    '.': entry('index.js', 'index.d.ts'),
    './button': entry('button.js', 'button/index.d.ts'),
    './mock': entry('mock.js', 'mock.d.ts'),
    [`./${WASM}`]: `./${WASM}`,
    './package.json': './package.json',
  },
  types: './types/index.d.ts',
}, null, 2)}\n`)
copyFileSync(join(root, 'LICENSE'), join(out, 'LICENSE'))
copyFileSync(join(core, 'NOTICES.txt'), join(out, 'NOTICES.txt'))
if (existsSync(join(here, 'README.md'))) copyFileSync(join(here, 'README.md'), join(out, 'README.md'))

// ------------------------------------------------------------------ what it weighs

const chunk = Object.fromEntries(output.filter(({ type }) => type === 'chunk').map(file => [file.fileName, file]))
/** A file and everything that comes with it before anything is asked for. */
const together = (file, found = new Set()) => {
  found.add(file)
  for (const next of chunk[file].imports) if (chunk[next] && !found.has(next)) together(next, found)
  return [...found]
}
const weigh = files => files.reduce((sum, file) => sum + gzipSync(readFileSync(join(out, file)), { level: 9 }).length, 0)
for (const file of readdirSync(out).filter(file => /\.(js|wasm)$/.test(file))) {
  const bytes = readFileSync(join(out, file))
  console.log(`${file.padEnd(24)} ${String(bytes.length).padStart(7)} bytes ${String(gzipSync(bytes, { level: 9 }).length).padStart(7)} gzip ${String(brotliCompressSync(bytes).length).padStart(7)} brotli`)
}
const atOnce = weigh(together('button.js'))
const later = weigh([...new Set(Object.keys(chunk).filter(file => file.startsWith('client')).flatMap(file => together(file)))].filter(file => !together('button.js').includes(file)))
console.log(`The button, before anyone has clicked it: ${atOnce} bytes compressed (${together('button.js').join(', ')}). On the first click ${later} more, and the WebAssembly.`)
if (atOnce > BUTTON_LIMIT) {
  console.error(`That is more than ${BUTTON_LIMIT}.`)
  process.exit(1)
}
