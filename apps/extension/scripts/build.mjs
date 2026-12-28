// Makes dist/chrome and dist/firefox: `node scripts/build.mjs`, with `--zip` also the two files for the shops.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'
import { manifestFor } from '../src/manifest.mjs'
import { zip } from './zip.mjs'

const here = fileURLToPath(new URL('..', import.meta.url))
const root = join(here, '../..')
const core = join(root, 'core/contrail-wasm/pkg')
const WASM = 'contrail_wasm_bg.wasm'
const PAGES = {
  popup: { title: 'Contrail', body: '' },
  settings: { title: 'Contrail settings', body: 'data-open="settings"', script: 'popup.js' },
  share: { title: 'Send to Contrail', body: 'data-open="share"', only: 'firefox' },
  offscreen: { title: 'Contrail', body: '', only: 'chrome' },
}
const SCRIPTS = { chrome: ['popup', 'offscreen', 'background'], firefox: ['popup', 'share', 'background', 'holder'] }

const about = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'))
const read = path => readFileSync(join(root, path), 'utf8')
const drawing = name => read(`design/icons/${name}.svg`).replace(/>\s+</g, '><').trim()

export async function build(browser, out = join(here, 'dist', browser)) {
  if (!existsSync(join(core, WASM))) throw new Error('Run core/build-wasm.sh first.')
  rmSync(out, { recursive: true, force: true })
  mkdirSync(join(out, 'icons'), { recursive: true })
  mkdirSync(join(out, 'licences'))

  const bundle = await rolldown({
    input: Object.fromEntries(SCRIPTS[browser].map(name => [name, join(here, `src/${name}.ts`)])),
    platform: 'browser',
    transform: { target: browser === 'chrome' ? 'chrome127' : 'firefox142', define: { __BROWSER__: JSON.stringify(browser) } },
    // The words of the button come at once here.
    checks: { ineffectiveDynamicImport: false },
  })
  // Not minified: people who review extensions read this, and it is loaded from the disk.
  await bundle.write({ dir: out, format: 'esm', entryFileNames: '[name].js', chunkFileNames: '[name].js', minify: false })
  // The engine's own script looks for this next to itself.
  copyFileSync(join(core, WASM), join(out, WASM))

  const page = readFileSync(join(here, 'src/page.html'), 'utf8')
  for (const [name, { only, script = `${name}.js`, title, body }] of Object.entries(PAGES)) {
    if (only && only !== browser) continue
    const values = { title, body, script, logo: drawing('contrail-logo'), mark: drawing('contrail-mark') }
    const plain = name === 'offscreen' ? '<!doctype html>\n<html lang="en">\n<meta charset="utf-8">\n<title>{{title}}</title>\n<script type="module" src="{{script}}"></script>\n' : page
    writeFileSync(join(out, `${name}.html`), plain.replace(/\{\{(\w+)\}\}/g, (_, key) => values[key]).replace('<body >', '<body>'))
  }
  // Only the text family: nothing here is set in the other one.
  const [fontFace] = read('design/fonts/fonts.css').match(/@font-face \{[^}]*\}/)
  writeFileSync(join(out, 'view.css'), [read('design/tokens.css'), fontFace, readFileSync(join(here, 'src/ui/view.css'), 'utf8')].join('\n'))
  copyFileSync(join(root, 'design/fonts/mona-sans.woff2'), join(out, 'mona-sans.woff2'))
  for (const icon of readdirSync(join(here, 'icons'))) copyFileSync(join(here, 'icons', icon), join(out, 'icons', icon))
  copyFileSync(join(root, 'LICENSE'), join(out, 'licences/contrail.txt'))
  copyFileSync(join(core, 'NOTICES.txt'), join(out, 'licences/engine.txt'))
  copyFileSync(join(root, 'design/fonts/LICENSE-Mona-Sans.txt'), join(out, 'licences/mona-sans.txt'))
  writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(manifestFor(browser, about), null, 2)}\n`)
  return out
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const browser of ['chrome', 'firefox']) {
    const out = await build(browser)
    if (!process.argv.includes('--zip')) continue
    const file = join(here, 'dist', `contrail-${browser}-${about.version}.zip`)
    writeFileSync(file, zip(out))
    console.log(`${file}  ${Math.round(readFileSync(file).length / 1024)} KB`)
  }
}
