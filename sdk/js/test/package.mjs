// Installs the package as the README says, in an empty project, and tries it: `node test/package.mjs`.
// Types with two ways to resolve modules, Vite's build and its server, esbuild, webpack, and a page without any of them.
// It needs the network, for the tools.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const dist = fileURLToPath(new URL('../dist/', import.meta.url))
if (!existsSync(join(dist, 'button.js'))) throw new Error('Run node scripts/build.mjs first.')
const app = mkdtempSync(join(tmpdir(), 'contrail-package-'))
const run = (command, ...args) => execFileSync(command, args, { cwd: app, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })

const TAG = '<contrail-button src="https://example.org/film.mp4" title="Film"></contrail-button>'
const html = scripts => `<!doctype html><title>Film</title>${TAG}${scripts}`
const FILES = {
  'package.json': '{ "name": "empty", "private": true, "type": "module" }',
  'main.ts': `import { Contrail, ContrailError, type Session } from '@contrail/sdk'
import '@contrail/sdk/button'
import { createMock } from '@contrail/sdk/mock'

const contrail = new Contrail({ relay: 'contrail.sh' })
export async function cast(code: string): Promise<Session> {
  const session = await contrail.connect(await contrail.pairCode(code))
  session.on('status', status => console.log(status.state))
  await session.cast({ url: 'https://example.org/film.mp4' })
  return session
}
const button = document.querySelector('contrail-button')!
button.addEventListener('failure', ({ detail }) => console.log(detail.reason))
button.contrail = contrail
Object.assign(window, { createMock, engine: contrail.load().then(() => contrail.id, (error: ContrailError) => \`\${error.reason}: \${error.details.cause}\`) })
`,
  'index.html': html('<script type="module" src="/main.ts"></script>'),
  'esbuild.html': html('<script type="module" src="/esbuild/main.js"></script>'),
  'webpack.html': html('<script type="module" src="/webpack/main.mjs"></script>'),
  'plain.html': html(`<script type="module" src="/node_modules/@contrail/sdk/button.js"></script>
<script type="module">window.engine = customElements.whenDefined('contrail-button').then(() => { const { contrail } = document.querySelector('contrail-button'); return contrail.load().then(() => contrail.id, error => String(error)) })</script>`),
  'webpack.config.mjs': `export default { mode: 'production', performance: { hints: false }, entry: './built/main.js', experiments: { outputModule: true }, output: { path: import.meta.dirname + '/webpack', filename: 'main.mjs', module: true } }`,
}
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' }
const serve = root => new Promise(resolve => {
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, 'http://x')
    const file = join(root, pathname === '/' ? 'index.html' : pathname)
    if (!existsSync(file)) return response.writeHead(pathname === '/favicon.ico' ? 204 : 404).end()
    response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'text/plain' }).end(readFileSync(file))
  }).listen(0, '127.0.0.1', () => resolve(server))
})
const address = server => `http://127.0.0.1:${server.address().port}`

const servers = []
let vite
let browser
try {
  const [{ files }] = JSON.parse(execFileSync('npm', ['pack', '--json', '--dry-run'], { cwd: dist, encoding: 'utf8' }))
  const names = files.map(({ path }) => path)
  for (const name of ['README.md', 'LICENSE', 'NOTICES.txt', 'index.js', 'button.js', 'mock.js', 'contrail_wasm_bg.wasm', 'types/index.d.ts', 'types/button/index.d.ts', 'types/mock.d.ts']) assert.ok(names.includes(name), `${name} is not in the package`)
  assert.deepEqual(names.filter(name => /(^|\/)(src|test|node_modules|examples)\//.test(name)), [])
  console.log(`ok    the package has ${names.length} files`)

  for (const [name, text] of Object.entries(FILES)) writeFileSync(join(app, name), text)
  // The command that the README gives. Without that flag npm makes a link, and Vite's server hands out nothing from outside the project.
  run('npm', 'install', '--no-audit', '--no-fund', '--loglevel', 'error', '--install-links', dist, 'vite@8.4.5', 'esbuild@0', 'webpack@5', 'webpack-cli@7', 'typescript@7')
  const own = JSON.parse(readFileSync(join(app, 'node_modules/@contrail/sdk/package.json'), 'utf8'))
  assert.deepEqual([own.private, own.dependencies, own.license], [undefined, undefined, 'Apache-2.0'])

  for (const [module, resolution] of [['esnext', 'bundler'], ['nodenext', 'nodenext']]) {
    run('npx', 'tsc', '--strict', '--skipLibCheck', 'false', '--target', 'es2022', '--lib', 'es2022,dom,dom.iterable', '--types', '', '--module', module, '--moduleResolution', resolution, '--outDir', 'built', 'main.ts')
    console.log(`ok    the types, for ${resolution}`)
  }
  run('npx', 'vite', 'build', '--logLevel', 'warn')
  run('npx', 'esbuild', 'main.ts', '--bundle', '--splitting', '--format=esm', '--outdir=esbuild', '--log-level=warning')
  // It does not follow the address of the file by itself, as the README says.
  copyFileSync(join(app, 'node_modules/@contrail/sdk/contrail_wasm_bg.wasm'), join(app, 'esbuild/contrail_wasm_bg.wasm'))
  mkdirSync(join(app, 'webpack'), { recursive: true })
  run('npx', 'webpack')

  servers.push(await serve(app), await serve(join(app, 'dist')))
  const [plain, built] = servers.map(address)
  const port = 20_000 + Math.floor(Math.random() * 20_000)
  vite = spawn('npx', ['vite', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { cwd: app, detached: true })
  await new Promise((resolve, reject) => {
    vite.stdout.on('data', text => String(text).includes('Local') && resolve())
    vite.on('exit', () => reject(new Error('Vite has ended')))
  })
  browser = await chromium.launch({ args: ['--no-proxy-server'] })
  for (const [name, url] of [['a page without a bundler', `${plain}/plain.html`], ['Vite, built', `${built}/`], ['Vite, while developing', `http://127.0.0.1:${port}/`], ['esbuild', `${plain}/esbuild.html`], ['webpack', `${plain}/webpack.html`]]) {
    const page = await browser.newPage()
    const missing = []
    page.on('response', response => response.status() > 399 && missing.push(response.url()))
    await page.goto(url)
    await page.waitForFunction(() => window.engine, null, { timeout: 20_000 })
    assert.match(await page.evaluate(() => window.engine), /^[a-z2-7]{20}$/, `${name}: the engine did not load`)
    assert.equal(await page.evaluate(() => document.querySelector('contrail-button').state), 'idle', name)
    assert.deepEqual(missing, [], name)
    await page.close()
    console.log(`ok    ${name}`)
  }
} finally {
  await browser?.close()
  if (vite) process.kill(-vite.pid)
  for (const server of servers) server.close()
  rmSync(app, { recursive: true, force: true })
}
