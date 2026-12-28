// Makes dist/: one page, its stylesheet and scripts, the pictures and the type, all with hashed names under /assets/,
// and the scene of the display's home screen as it is in apps/receiver-linux, made smaller.
//
//   bun run build
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { qrTrailsPath } from '../apps/receiver-linux/ui/lib/qr.js'
import sampleQr from '../apps/receiver-linux/ui/lib/sample-qr.json'
import data from './src/platforms.json'
import { problems, render, type Platforms } from './src/platforms.ts'

/** Where the site lives. Only what other sites read needs the whole address: the picture for links, and the sitemap. */
const ORIGIN = 'https://contrail.sh'
const platforms = data as Platforms
const SOURCE = platforms.repository
/** Where each link leads. The pages of the site that are not written yet are places on this page or in the repository. */
const LINKS: Record<string, string> = {
  apps: '#where',
  own: '#own',
  developers: '#build',
  source: SOURCE,
  privacy: `${SOURCE}/blob/main/spec/PROTOCOL.md#17-security-notes`,
  docker: `${SOURCE}/tree/main/relay/bun`,
  cloudflare: `${SOURCE}/tree/main/relay/cloudflare`,
  sdk: `${SOURCE}/tree/main/sdk/js`,
  spec: `${SOURCE}/blob/main/spec/PROTOCOL.md`,
  licence: `${SOURCE}/blob/main/LICENSE`,
}

const here = import.meta.dir
const dist = join(here, 'dist')
const scenes = join(here, '../apps/receiver-linux/ui/screens/sky/scene')
const hashOf = (...parts: (string | Uint8Array)[]): string => {
  const hash = createHash('sha256')
  for (const part of parts) hash.update(part)
  return hash.digest('hex').slice(0, 10)
}

await rm(dist, { recursive: true, force: true })
await mkdir(join(dist, 'assets'), { recursive: true })

// Pictures and type, under names that change when they do.
const named = new Map<string, string>()
for (const name of (await readdir(join(here, 'assets'))).sort()) {
  const bytes = new Uint8Array(await Bun.file(join(here, 'assets', name)).arrayBuffer())
  const dot = name.lastIndexOf('.')
  named.set(name, `/assets/${name.slice(0, dot)}.${hashOf(bytes)}${name.slice(dot)}`)
  await Bun.write(join(dist, named.get(name)!), bytes)
}
const asset = (name: string): string => {
  const path = named.get(name)
  if (!path) throw new Error(`assets/ has no ${name}`)
  return path
}

// The stylesheet, with the tokens it stands on and the pictures under their new names, and the two scripts.
const sheet = join(dist, 'site.css')
const styles = (await Bun.file(join(here, 'src/site.css')).text())
  .replace('@import "../../design/tokens.css";', await Bun.file(join(here, '../design/tokens.css')).text())
  .replace(/url\("\.\.\/assets\/([^"]+)"\)/g, (_, name: string) => `url("${asset(name)}")`)
await Bun.write(sheet, styles)
const built = await Bun.build({
  entrypoints: [sheet, join(here, 'src/first.ts'), join(here, 'src/main.ts')],
  outdir: dist,
  naming: { entry: 'assets/[name].[hash].[ext]', chunk: 'assets/[name].[hash].[ext]' },
  external: ['/assets/*'],
  minify: true,
  target: 'browser',
})
if (!built.success) throw new AggregateError(built.logs, 'the page did not build')
await rm(sheet)
const made = (name: string): string => {
  const output = built.outputs.find(file => file.path.split('/').pop()!.startsWith(`${name}.`))
  if (!output) throw new Error(`nothing was made for ${name}`)
  return `/${output.path.slice(dist.length + 1)}`
}

// The scene, file by file: it fetches some of its parts only on a display that needs them, by name.
const sources = (await readdir(scenes)).filter(name => name.endsWith('.js')).sort()
const transpiler = new Bun.Transpiler({ loader: 'js', minifyWhitespace: true, target: 'browser' })
const small = new Map<string, string>()
for (const name of sources) small.set(name, transpiler.transformSync(await Bun.file(join(scenes, name)).text()))
const sceneFolder = `assets/sky.${hashOf(...[...small].flat())}`
await mkdir(join(dist, sceneFolder), { recursive: true })
for (const [name, code] of small) await Bun.write(join(dist, sceneFolder, name), code)

const logo = (await Bun.file(join(here, '../design/icons/contrail-logo.svg')).text())
  .replace(/\s*role="img" aria-label="Contrail"/, ' aria-hidden="true" focusable="false"')
  .replace(/>\s+</g, '><')
  .trim()

const wrong = problems(platforms, folder => existsSync(join(here, '..', folder)))
if (wrong.length) throw new Error(`src/platforms.json:\n  ${wrong.join('\n  ')}`)

// The QR code on the display's card, drawn as the display draws it, and the weather beside its clock.
const qr = `<svg class="unseen" aria-hidden="true"><symbol id="qr" viewBox="0 0 ${sampleQr.size} ${sampleQr.size}"><path fill="currentColor" d="${qrTrailsPath(sampleQr)}"/></symbol></svg>`
const weather = '<svg class="face-weather" viewBox="0 0 24 24" aria-hidden="true"><path d="M16.32 13.25H7.59A3.42 3.42 0 0 1 7.17 6.44A4.41 4.41 0 0 1 15.73 5.55A3.87 3.87 0 1 1 16.32 13.25ZM5.2 18.4h13.6M8 22h8" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"/></svg>'

const fill: Record<string, string> = {
  css: made('site'), first: made('first'), main: made('main'),
  font: asset('contrail-sans.woff2'),
  scene: `/${sceneFolder}/scene.js`,
  logo, qr, weather, platforms: render(platforms),
  origin: ORIGIN, og: '/contrail-sky.jpg',
  ...LINKS,
}
for (const name of ['index.html', '404.html']) {
  const page = (await Bun.file(join(here, 'src', name)).text()).replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    if (!(key in fill)) throw new Error(`${name} asks for {{${key}}}`)
    return fill[key]!
  })
  await Bun.write(join(dist, name), page)
}
if (existsSync(join(here, 'public'))) await cp(join(here, 'public'), dist, { recursive: true })
// The web sender is served beside this page, and a file that both have has to be the same file.
for (const name of ['icon.svg', 'icon-180.png']) await cp(join(here, '../apps/web/public', name), join(dist, name))
await Bun.write(join(dist, 'robots.txt'), `User-agent: *\nDisallow: /c/\nDisallow: /v1/\n\nSitemap: ${ORIGIN}/sitemap.xml\n`)
await Bun.write(join(dist, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${ORIGIN}/</loc></url>\n</urlset>\n`)

// What a first visit costs, as a server that compresses would send it.
const sent = async (path: string): Promise<[number, number]> => {
  const bytes = new Uint8Array(await Bun.file(join(dist, path)).arrayBuffer())
  // Type and pictures are compressed already.
  if (/\.(woff2|webp)$/.test(path)) return [bytes.length, bytes.length]
  return [gzipSync(bytes).length, brotliCompressSync(bytes).length]
}
const total = async (paths: string[]): Promise<[number, number]> => {
  let gzip = 0, brotli = 0
  for (const path of paths) { const [g, b] = await sent(path); gzip += g; brotli += b }
  return [gzip, brotli]
}
const kb = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KB`
const assets = await readdir(join(dist, 'assets'))
const poster = Math.max(...await Promise.all(assets.filter(name => /^sky-(dawn|day|gold|dusk|night)-/.test(name)).map(async name => (await sent(`assets/${name}`))[0])))
const first = await total(['index.html', fill.css!.slice(1), fill.first!.slice(1), fill.main!.slice(1), fill.font!.slice(1)])
const scene = await total(['scene.js', 'almanac.js', 'camera.js', 'noise.js', 'painted.js', 'palette.js', 'ribbons.js', 'shaders.js', 'stage.js', 'traffic.js'].map(name => `${sceneFolder}/${name}`))
console.log(`before the scene: ${kb(first[0] + poster)} gzip, ${kb(first[1] + poster)} brotli (page, stylesheet, scripts, type and the largest first sky)`)
console.log(`the scene:        ${kb(scene[0])} gzip, ${kb(scene[1])} brotli`)
// The box for the code has to be there within a second on a slow phone.
const LIMIT = 150 * 1024
if (first[0] + poster > LIMIT) throw new Error(`The page weighs ${kb(first[0] + poster)} before the scene, and may weigh ${kb(LIMIT)}.`)
