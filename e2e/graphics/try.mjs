// Opens the page that tries the sky by itself (try/) in a browser of this machine and writes down what it sends home.
//
//   node try.mjs <browser> <out> ["steps=good,low&views=bay,beside&do=start,cost"] [minutes]
//
// browser: chromium, webkit, firefox, chrome, msedge (from Playwright; ANGLE=d3d11 and the like picks what draws in Chromium),
// safari (the real one, on a Mac), ios (a simulator that is booted), android (an emulator that is running, with its Chrome),
// or none, which prints the address and waits for somebody to open it. More than one query with a space between them: one
// page after the other. <out>/said.json has all that the page said, <out>/<view>-<step>.jpg its pictures.
import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const [kind = 'chromium', out = 'tried', queries = '', minutes = '25'] = process.argv.slice(2), run = promisify(execFile), PATIENCE = 6 // minutes of silence
const root = resolve(fileURLToPath(new URL('../..', import.meta.url))), TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' }
await mkdir(out, { recursive: true })
const said = [], open = ['/sky/', '/e2e/graphics/try/']; let heard = Date.now(), over = () => {}
const bodyOf = async ask => { const all = []; for await (const piece of ask) all.push(piece); return Buffer.concat(all) }
const server = createServer(async (ask, answer) => {
  const url = new URL(ask.url, 'http://x'), path = resolve(join(root, decodeURIComponent(url.pathname)))
  try {
    if (ask.method === 'POST') {
      heard = Date.now(); const body = await bodyOf(ask)
      if (url.pathname === '/picture') { if (body.length) await writeFile(join(out, `${url.searchParams.get('name').replace(/[^\w.-]/g, '_')}.${body.subarray(0, 2).toString() === 'BM' ? 'bmp' : 'jpg'}`), body) }
      else { const one = JSON.parse(body); said.push(one); console.log(`${String(Math.round(one.at / 1000)).padStart(4)} s  ${JSON.stringify({ ...one, at: undefined }).slice(0, 1500)}`); await writeFile(join(out, 'said.json'), JSON.stringify(said, null, 1)); if (one.what === 'done') over(true) }
      return answer.writeHead(204).end()
    }
    if (!open.some(folder => path.startsWith(join(root, folder.replaceAll('/', sep))))) throw new Error('outside')
    answer.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(await readFile(path))
  } catch { answer.writeHead(404).end() }
})
await new Promise(done => server.listen(0, done))
const { port } = server.address(), address = (query, host = '127.0.0.1') => `http://${host}:${port}/e2e/graphics/try/index.html?${query}`

/** How each browser is told to open an address, how it is closed, and how its screen is seen. */
async function opener() {
  if (kind === 'none') return { show: async query => console.log(address(query, process.env.HOST)), close: async () => {}, see: async () => {} }
  if (kind === 'safari') return { show: query => run('open', ['-a', 'Safari', address(query)]), close: () => run('killall', ['Safari']).catch(() => {}), see: file => run('screencapture', ['-x', file]) }
  if (kind === 'ios') return { show: async query => { for (let i = 0; ; i++) try { return await run('xcrun', ['simctl', 'openurl', 'booted', address(query)], { timeout: 90_000 }) } catch (error) { if (i > 5) throw error; await new Promise(done => setTimeout(done, 15_000)) } } /* right after its start it does not answer */, close: async () => {}, see: file => run('xcrun', ['simctl', 'io', 'booted', 'screenshot', file]) }
  if (kind === 'android') {
    const adb = (...words) => run('adb', words, { encoding: 'buffer', maxBuffer: 1 << 26 })
    await adb('reverse', `tcp:${port}`, `tcp:${port}`)
    await writeFile(join(out, 'chrome-command-line'), `_ --disable-fre --no-default-browser-check --no-first-run --ignore-gpu-blocklist ${process.env.FLAGS ?? ''}\n`)
    await adb('push', join(out, 'chrome-command-line'), '/data/local/tmp/chrome-command-line'); await adb('shell', 'am', 'set-debug-app', '--persistent', 'com.android.chrome')
    return { show: query => adb('shell', `am start -n com.android.chrome/com.google.android.apps.chrome.Main -a android.intent.action.VIEW -d '${address(query)}'`), close: () => adb('shell', 'am', 'force-stop', 'com.android.chrome'), see: async file => writeFile(file, (await adb('exec-out', 'screencap', '-p')).stdout) }
  }
  const all = await import('playwright').catch(() => createRequire(import.meta.url)('playwright')), engine = { chrome: 'chromium', msedge: 'chromium' }[kind] ?? kind
  const angle = process.env.ANGLE ?? { darwin: 'metal', linux: 'swiftshader', win32: 'd3d11' }[process.platform]
  const args = engine === 'chromium' ? ['--ignore-gpu-blocklist', '--enable-gpu', '--enable-unsafe-swiftshader', '--enable-webgl-draft-extensions', ...(angle ? [`--use-angle=${angle}`] : []), ...(process.env.FLAGS ?? '').split(' ').filter(Boolean)] : []
  const browser = await all[engine].launch({ args, headless: process.env.HEADED ? false : true, ...(engine !== kind && { channel: kind }), ...(engine === 'firefox' && { firefoxUserPrefs: { 'webgl.force-enabled': true, 'webgl.disable-fail-if-major-performance-caveat': true } }) }); let page
  return {
    async show(query) { page = await browser.newPage({ viewport: { width: 1280, height: 720 } }); page.on('pageerror', e => console.log(`page: ${e}`)); page.on('crash', () => { console.log('the page has crashed'); said.push({ what: 'crash' }); over(false) }); await page.goto(address(query)) },
    close: async last => { await page?.close().catch(() => {}); if (last) await browser.close() }, see: file => page.screenshot({ path: file, timeout: 20_000 }),
  }
}
const browser = await opener(), all = queries.split(' ').filter(Boolean), until = Date.now() + minutes * 60_000; let well = true
if (!all.length) all.push('')
for (const [i, query] of all.entries()) {
  said.push({ what: 'query', query }); heard = Date.now()
  const ended = new Promise(done => { over = done }), watch = setInterval(() => { if (Date.now() - heard > PATIENCE * 60_000 || Date.now() > until) { console.log(`nothing more was heard of ${query}`); said.push({ what: 'silent', query }); over(false) } }, 2000)
  await browser.show(query); const good = await ended; clearInterval(watch); well &&= good
  await Promise.race([browser.see(join(out, `screen-${i}.png`)), new Promise(done => setTimeout(done, 25_000))]).catch(error => console.log(String(error).split('\n')[0]))
  await browser.close(i === all.length - 1).catch(() => {})
  if (Date.now() > until) break
}
await writeFile(join(out, 'said.json'), JSON.stringify(said, null, 1))
const troubles = said.filter(it => ['trouble', 'failed', 'crash'].includes(it.what))
console.log(`${said.filter(it => it.what === 'picture').length} pictures, ${troubles.length} troubles`)
server.close(); server.closeAllConnections?.()
process.exit(well && !said.some(it => ['failed', 'crash'].includes(it.what)) ? 0 : 1)
